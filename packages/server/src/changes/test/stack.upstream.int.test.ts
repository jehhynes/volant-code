import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STACK } from '@volant/shared/routes/changeRoutes';
import { ciTimeouts } from '../../../../../tools/vitest-timeouts.js';
import { declared } from '../../routes/test/declared.js';
import type { StackView } from '../stack.js';
import { keyedStack } from './keyed.js';
import type { TestScope } from './keyed.js';
import { addOrigin, isolateGit, makeRepo, removeRepos } from './gitFixture.js';
import type { Repo } from './gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: ciTimeouts.testTimeout ?? (process.platform === 'win32' ? 30_000 : 10_000) };

/** A branch `work` three commits past `origin/main`, `origin` its remote, nothing pushed. */
function workRepo(): Repo & { sha(ref: string): string } {
  const repo = makeRepo({ 'a.txt': 'a\n' });

  addOrigin(repo);

  for (const name of ['one', 'two', 'three']) {
    repo.git('commit', '-q', '--allow-empty', '-m', name);
  }

  return { ...repo, sha: (ref) => repo.git('rev-parse', ref).trim() };
}

const scope = (cwd: string): TestScope => ({ kind: 'page', key: 'p', folder: cwd, title: '', scopeGen: 1, workItemId: 7, cwd, sessionId: null });

/** The stack as the route answers it, for a page whose work item keeps `stored` as its view's base and whose repository names `repository`. */
async function stackOf(repo: Repo, { stored = new Map<string, string>(), repository = null as string | null } = {}): Promise<StackView> {
  const reply = declared(STACK, await keyedStack({ isPage: (key) => key === 'p', scope: () => scope(repo.root), sources: { stored: () => stored, repository: async () => repository } }).stack('p'));

  expect(reply.status).toBe(200);
  return reply.body as StackView;
}

describe("the stack's upstream", gitTimeout, () => {
  it('counts a tracking branch ahead and behind, and lists its own commits not pushed, newest first', async () => {
    const repo = workRepo();

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD~2');
    repo.git('branch', '-q', '--set-upstream-to=origin/work');

    expect((await stackOf(repo)).upstream).toMatchObject({ ref: 'origin/work', state: 'tracking', ahead: 2, behind: 0, unpushed: [repo.sha('HEAD'), repo.sha('HEAD~1')] });

    // A force-push elsewhere: the upstream has a commit this branch lacks; only the count says so.
    repo.git('update-ref', 'refs/remotes/origin/work', repo.git('commit-tree', '-m', 'theirs', '-p', 'HEAD~2', 'HEAD~2^{tree}').trim());
    expect((await stackOf(repo)).upstream).toMatchObject({ state: 'tracking', ahead: 2, behind: 1, unpushed: [repo.sha('HEAD'), repo.sha('HEAD~1')] });

    // Pushed: nothing unpushed, and it is up to date.
    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    expect((await stackOf(repo)).upstream).toMatchObject({ ahead: 0, behind: 0, unpushed: [] });
  });

  it('marks every own commit unpushed for a branch never pushed or one tracking the base, and counts one pushed without -u', async () => {
    const repo = workRepo();
    const own = [repo.sha('HEAD'), repo.sha('HEAD~1'), repo.sha('HEAD~2')];

    expect((await stackOf(repo)).upstream).toMatchObject({ ref: 'origin/work', state: 'none', ahead: 3, behind: null, unpushed: own });

    repo.git('branch', '-q', '--set-upstream-to=origin/main');
    expect((await stackOf(repo)).upstream).toMatchObject({ ref: 'origin/main', state: 'base', unpushed: own });

    repo.git('branch', '-q', '--unset-upstream');
    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD~1');
    expect((await stackOf(repo)).upstream).toMatchObject({ ref: 'origin/work', state: 'untracked', ahead: 1, behind: 0, unpushed: [own[0]] });
  });

  it('measures nothing for a gone upstream, and has none for a detached HEAD', async () => {
    const repo = workRepo();

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    repo.git('branch', '-q', '--set-upstream-to=origin/work');
    repo.git('update-ref', '-d', 'refs/remotes/origin/work');
    expect((await stackOf(repo)).upstream).toMatchObject({ ref: 'origin/work', state: 'gone', ahead: null, behind: null, unpushed: [] });

    repo.git('checkout', '-q', '--detach');
    expect((await stackOf(repo)).upstream).toBeNull();
  });

  it('stops the stack at a local base with a slash, not at a branch named as its last part', async () => {
    const repo = workRepo();

    repo.git('branch', '-q', 'release/2.4', 'HEAD~3');
    repo.git('checkout', '-q', '-b', '2.4', 'HEAD~3');
    repo.git('commit', '-q', '--allow-empty', '-m', 'on 2.4');
    repo.git('checkout', '-q', '-b', 'fix', '2.4');
    repo.git('commit', '-q', '--allow-empty', '-m', 'fix');

    const stack = await stackOf(repo, { stored: new Map([[repo.root, 'refs/heads/release/2.4']]) });

    expect(stack.links.map((one) => [one.name, one.relation])).toContainEqual(['2.4', 'below']);
  });

  it("reads the view's stored base, else the repository's, and names one this clone lacks, listing the branches to choose from", async () => {
    const repo = workRepo();

    repo.git('update-ref', 'refs/remotes/origin/develop', 'HEAD~1');
    repo.git('branch', '-q', 'release/2.4', 'HEAD~2');

    const repositoryBase = await stackOf(repo, { repository: 'origin/develop' });

    expect([repositoryBase.main, repositoryBase.commitIds]).toEqual([{ ref: 'origin/develop', source: 'repository', repository: 'origin/develop', behind: 0, fetchedAt: null }, [repo.sha('HEAD')]]);
    expect((await stackOf(repo, { stored: new Map([[repo.root, 'refs/heads/release/2.4']]), repository: 'origin/develop' })).main).toMatchObject({ ref: 'release/2.4', source: 'view', repository: 'origin/develop' });
    expect((await stackOf(repo, { repository: 'upstream/release' })).main).toMatchObject({ ref: 'origin/main', source: 'default', missing: 'upstream/release' });
    expect((await stackOf(repo)).refs).toEqual({ remote: ['origin/develop', 'origin/main'], local: ['release/2.4', 'work'] });

    // One page's kept stack is the base's it was read with: another base reads again though git did not move.
    const stored = new Map<string, string>();
    const page = keyedStack({ isPage: (key) => key === 'p', scope: () => scope(repo.root), sources: { stored: () => stored, repository: async () => null } });
    const main = async () => (declared(STACK, await page.stack('p')).body as StackView).main.ref;

    expect(await main()).toBe('origin/main');
    stored.set(repo.root, 'origin/develop');
    expect(await main()).toBe('origin/develop');
    // A tag named as the base moves: the kept stack is read again.
    const behind = async () => (declared(STACK, await page.stack('p')).body as StackView).main.behind;

    repo.git('tag', 'cut', 'HEAD~2');
    stored.set(repo.root, 'cut');
    expect([await main(), await behind()]).toEqual(['cut', 0]);
    repo.git('tag', '-f', 'cut', repo.git('commit-tree', '-m', 'later', '-p', 'HEAD~2', 'HEAD~2^{tree}').trim());
    expect(await behind()).toBe(1);
  });
});
