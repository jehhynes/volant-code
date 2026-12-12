import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ciTimeouts } from '../../../../../tools/vitest-timeouts.js';
import { NO_UPSTREAM, parseRange, readChanges } from '../changes.js';
import { NO_BASES } from '../baseRef.js';
import type { Bases } from '../baseRef.js';
import type { ChangesView, WorktreeChanges } from '../changes.js';
import { nodeGit } from '../../git/command.js';
import { keyedChanges } from './keyed.js';
import type { TestScope } from './keyed.js';
import { addOrigin, isolateGit, makeRepo, removeRepos } from './gitFixture.js';
import type { Repo } from './gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: ciTimeouts.testTimeout ?? (process.platform === 'win32' ? 20_000 : 8_000) };

/**
 * A branch `work` off `origin/main` with `origin` as its remote: `pushed.ts` in its first commit, `local.ts` in its second, and `edit.ts`
 * changed on disk. Nothing is pushed until a test says so, with `update-ref` standing in for the push.
 */
function workRepo(): Repo & { sha(ref: string): string } {
  const repo = makeRepo({ 'edit.ts': 'one\n' });

  addOrigin(repo);
  repo.write('pushed.ts', 'pushed\n');
  repo.git('add', '-A');
  repo.git('commit', '-qm', 'pushed');
  repo.write('local.ts', 'local\n');
  repo.git('add', '-A');
  repo.git('commit', '-qm', 'local');
  repo.write('edit.ts', 'two\n');

  return { ...repo, sha: (ref) => repo.git('rev-parse', ref).trim() };
}

const read = async (repo: Repo, from: string, bases: Bases = NO_BASES) => readChanges(repo.root, nodeGit, false, { from, to: 'worktree' }, false, bases);
const view = async (repo: Repo, from: string): Promise<ChangesView> => ((await read(repo, from)) as WorktreeChanges).view;
const paths = (one: ChangesView) => one.rows.map((row) => row.path);

describe('Outgoing: the changes not on the upstream', gitTimeout, () => {
  it('reads a tracking branch from its upstream, and auto picks it only while a commit is not pushed', async () => {
    const repo = workRepo();

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD~1');
    repo.git('branch', '-q', '--set-upstream-to=origin/work');

    const outgoing = await view(repo, 'upstream');

    expect([outgoing.from, outgoing.start, paths(outgoing), outgoing.upstream]).toEqual(['upstream', repo.sha('HEAD~1'), ['edit.ts', 'local.ts'], { ref: 'origin/work', state: 'tracking' }]);
    expect(paths(await view(repo, 'base'))).toEqual(['edit.ts', 'local.ts', 'pushed.ts']);
    expect((await view(repo, 'auto')).from).toBe('upstream');

    // Pushed: Outgoing is the working tree alone, and auto is every change since the base again.
    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    expect(paths(await view(repo, 'upstream'))).toEqual(['edit.ts']);
    expect(await view(repo, 'auto')).toMatchObject({ from: 'base', start: repo.sha('origin/main') });
  });

  it('reads every change with auto in a clone where no base resolves, keeping Outgoing for an explicit choice', async () => {
    const repo = workRepo();

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD~1');
    repo.git('branch', '-q', '--set-upstream-to=origin/work');
    repo.git('update-ref', '-d', 'refs/remotes/origin/main');

    expect((await view(repo, 'auto')).from).toBe('base');
    expect(paths(await view(repo, 'upstream'))).toEqual(['edit.ts', 'local.ts']);
  });

  it("reads a diverged branch from where it parted from its upstream, leaving out the upstream's own commits", async () => {
    const repo = workRepo();
    const theirs = repo.git('commit-tree', '-m', 'theirs', '-p', 'HEAD~1', 'HEAD~1^{tree}').trim();

    repo.git('update-ref', 'refs/remotes/origin/work', theirs);
    repo.git('branch', '-q', '--set-upstream-to=origin/work');

    const outgoing = await view(repo, 'upstream');

    expect([outgoing.start, paths(outgoing)]).toEqual([repo.sha('HEAD~1'), ['edit.ts', 'local.ts']]);
  });

  it('reads a branch pushed without -u from origin/<branch>, as not tracked', async () => {
    const repo = workRepo();

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD~1');

    expect(await view(repo, 'auto')).toMatchObject({ from: 'upstream', start: repo.sha('HEAD~1'), upstream: { ref: 'origin/work', state: 'untracked' } });
  });

  it('reads a branch never pushed, or one tracking the base, from the base: every commit is outgoing', async () => {
    const repo = workRepo();
    const all = await view(repo, 'base');
    const never = await view(repo, 'upstream');

    expect([never.start, paths(never), never.upstream]).toEqual([all.start, paths(all), { ref: 'origin/work', state: 'none' }]);
    expect((await view(repo, 'auto')).from).toBe('upstream');

    repo.git('branch', '-q', '--set-upstream-to=origin/main');
    expect(await view(repo, 'upstream')).toMatchObject({ start: all.start, upstream: { ref: 'origin/main', state: 'base' } });

    // With no commit since the base there is nothing outgoing to choose.
    repo.git('reset', '-q', '--hard', 'origin/main');
    expect((await view(repo, 'auto')).from).toBe('base');
  });

  it('refuses Outgoing as stale for a gone upstream or a detached HEAD, where auto reads every change since the base', async () => {
    const repo = workRepo();

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD~1');
    repo.git('branch', '-q', '--set-upstream-to=origin/work');
    repo.git('update-ref', '-d', 'refs/remotes/origin/work');

    expect(await read(repo, 'upstream')).toEqual({ error: NO_UPSTREAM, stale: true });
    expect(await view(repo, 'auto')).toMatchObject({ from: 'base', upstream: { ref: 'origin/work', state: 'gone' } });

    repo.git('checkout', '-q', '--detach');
    expect(await read(repo, 'upstream')).toEqual({ error: NO_UPSTREAM, stale: true });
    expect(await view(repo, 'auto')).toMatchObject({ from: 'base', upstream: null });
  });

  it("reads every change since the view's or the repository's base, and says a missing one fell back", async () => {
    const repo = workRepo();

    repo.git('update-ref', 'refs/remotes/origin/develop', 'HEAD~1');

    const viewBase = ((await read(repo, 'base', { view: 'origin/develop', repository: null })) as WorktreeChanges).view;
    const missing = ((await read(repo, 'base', { view: null, repository: 'upstream/release' })) as WorktreeChanges).view;

    expect([viewBase.base, paths(viewBase), viewBase.baseRef]).toEqual([repo.sha('HEAD~1'), ['edit.ts', 'local.ts'], { ref: 'origin/develop', source: 'view', repository: 'origin/main' }]);
    expect([missing.base, missing.baseRef]).toEqual([repo.sha('origin/main'), { ref: 'origin/main', source: 'default', missing: 'upstream/release', repository: 'origin/main' }]);
  });

  it('takes upstream and auto to disk only', () => {
    expect(parseRange('upstream', null)).toEqual({ from: 'upstream', to: 'worktree' });
    expect(parseRange('auto', 'worktree')).toEqual({ from: 'auto', to: 'worktree' });
    expect(parseRange('upstream', 'HEAD')).toBeNull();
    expect(parseRange('auto', 'a'.repeat(40))).toBeNull();
    expect(parseRange(null, null)).toEqual({ from: 'base', to: 'worktree' });
  });
});

describe('PageChanges with Outgoing', gitTimeout, () => {
  const scope = (cwd: string): TestScope => ({ kind: 'page', key: 'p1', folder: cwd, title: 'T', scopeGen: 1, workItemId: 7, cwd, sessionId: 's1' });

  it("answers a diff from the auto list's resolved range, and reads again once a push moves the upstream", async () => {
    const repo = workRepo();

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD~1');
    repo.git('branch', '-q', '--set-upstream-to=origin/work');

    const changes = keyedChanges({ isPage: () => true, scope: () => scope(repo.root) });

    expect(await changes.changes('p1', 'auto')).toMatchObject({ status: 200, body: { from: 'upstream', start: repo.sha('HEAD~1') } });
    expect(await changes.diff('p1', 'local.ts', '0', 'upstream')).toMatchObject({ status: 200, body: { path: 'local.ts' } });
    expect(await changes.diff('p1', 'pushed.ts', '0', 'upstream')).toMatchObject({ status: 404 });

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    expect(await changes.diff('p1', 'local.ts', '0', 'upstream')).toMatchObject({ status: 404 });
    expect(await changes.diff('p1', 'edit.ts', '0', 'upstream')).toMatchObject({ status: 200 });
  });

  it("keeps a file's viewed tick in Outgoing with every range to disk, and reads the work item's stored base", async () => {
    const repo = workRepo();
    const ticks = new Map<string, string>();

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD~1');
    repo.git('update-ref', 'refs/remotes/origin/develop', 'HEAD~1');
    repo.git('branch', '-q', '--set-upstream-to=origin/work');

    const stored = new Map<string, string>();
    const changes = keyedChanges({
      isPage: () => true,
      scope: () => scope(repo.root),
      viewed: { list: (_id, _worktree, at) => new Map([...ticks].filter(([key]) => key.startsWith(`${at} `)).map(([key, hash]) => [key.slice(at.length + 1), hash])), set: (_id, _worktree, at, path, hash) => void (hash === null ? ticks.delete(`${at} ${path}`) : ticks.set(`${at} ${path}`, hash)) },
      sources: { stored: () => stored, repository: async () => null },
    });
    const outgoing = (await changes.changes('p1', 'upstream')).body as ChangesView;
    const local = outgoing.rows.find((row) => row.path === 'local.ts')!;

    expect(await changes.viewedCommand({ pageKey: 'p1', scopeGen: 1, opId: 'o1', path: 'local.ts', hash: local.hash, viewed: true, from: 'upstream', to: 'worktree' })).toMatchObject({ status: 200 });
    expect(((await changes.changes('p1')).body as ChangesView).rows.find((row) => row.path === 'local.ts')!.viewed).toBe(true);

    // The view's stored base: the work item's own, read at each request.
    stored.set(repo.root, 'origin/develop');
    expect(await changes.changes('p1')).toMatchObject({ status: 200, body: { base: repo.sha('HEAD~1'), baseRef: { ref: 'origin/develop', source: 'view' } } });
  });
});
