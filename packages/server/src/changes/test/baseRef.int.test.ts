import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validBaseName } from '@volant/domain/git/baseName';
import { nodeGit } from '../../git/command.js';
import { readRefs, refStamp, resolveBase, resolveUpstream } from '../baseRef.js';
import type { Bases } from '../baseRef.js';
import { addOrigin, isolateGit, makeRepo, removeRepos } from './gitFixture.js';
import type { Repo } from './gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: process.platform === 'win32' ? 30_000 : 10_000 };

/** A branch `work` two commits past `origin/main`, with `origin` named as its remote; nothing was pushed. */
function branchRepo(): Repo & { sha(ref: string): string } {
  const repo = makeRepo({ 'a.txt': 'a\n' });

  addOrigin(repo);
  repo.git('commit', '-q', '--allow-empty', '-m', 'one');
  repo.git('commit', '-q', '--allow-empty', '-m', 'two');

  return { ...repo, sha: (ref) => repo.git('rev-parse', ref).trim() };
}

async function read(repo: Repo, bases: Bases = { view: null, repository: null }) {
  const table = (await readRefs(repo.root, nodeGit, bases))!;
  const base = await resolveBase(repo.root, table, bases, nodeGit);

  return { table, base, upstream: resolveUpstream(table, base) };
}

describe('the base', gitTimeout, () => {
  it('is the remote default branch, origin/HEAD named by its target, when neither the view nor the repository names one', async () => {
    const repo = branchRepo();

    expect((await read(repo)).base).toEqual({ ref: 'origin/main', full: 'refs/remotes/origin/main', mergeBase: repo.sha('origin/main'), source: 'default', repository: 'origin/main' });

    repo.git('update-ref', 'refs/remotes/origin/trunk', 'origin/main');
    repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    expect((await read(repo)).base).toMatchObject({ ref: 'origin/trunk', source: 'default' });
  });

  it("is the repository's base, then the view's in its place, each by short or full name, with the base the view would have without it", async () => {
    const repo = branchRepo();

    repo.git('update-ref', 'refs/remotes/origin/develop', 'HEAD~1');
    repo.git('branch', '-q', 'release/2.4', 'HEAD~2');

    expect((await read(repo, { view: null, repository: 'origin/develop' })).base).toEqual({ ref: 'origin/develop', full: 'refs/remotes/origin/develop', mergeBase: repo.sha('HEAD~1'), source: 'repository', repository: 'origin/develop' });
    expect((await read(repo, { view: 'refs/heads/release/2.4', repository: 'origin/develop' })).base).toEqual({ ref: 'release/2.4', full: 'refs/heads/release/2.4', mergeBase: repo.sha('HEAD~2'), source: 'view', repository: 'origin/develop' });
    expect((await read(repo, { view: 'release/2.4', repository: null })).base).toMatchObject({ ref: 'release/2.4', source: 'view', repository: 'origin/main' });
  });

  it('falls back to the remote default branch for a named base this clone lacks or that shares no history, and says which', async () => {
    const repo = branchRepo();
    // A commit of the empty tree with no parent: history of its own.
    const unrelated = repo.git('commit-tree', '-m', 'orphan', '4b825dc642cb6eb9a060e54bf8d69288fbee4904').trim();

    repo.git('update-ref', 'refs/remotes/origin/develop', 'HEAD~1');
    repo.git('update-ref', 'refs/remotes/upstream/orphan', unrelated);

    // A missing view's base falls back to the default, not the repository's, as the design says; clearing the view returns to the repository's.
    expect((await read(repo, { view: 'upstream/release', repository: 'origin/develop' })).base).toEqual({ ref: 'origin/main', full: 'refs/remotes/origin/main', mergeBase: repo.sha('origin/main'), source: 'default', missing: 'upstream/release', repository: 'origin/develop' });
    expect((await read(repo, { view: null, repository: 'upstream/orphan' })).base).toMatchObject({ ref: 'origin/main', source: 'default', missing: 'upstream/orphan', repository: 'origin/main' });

    // With no default branch either, there is no base.
    repo.git('update-ref', '-d', 'refs/remotes/origin/main');
    expect((await read(repo, { view: null, repository: 'upstream/nope' })).base).toEqual({ ref: null, full: null, mergeBase: null, source: 'default', missing: 'upstream/nope', repository: null });
  });

  it('takes only a branch name as git spells one, never an option or revision syntax', () => {
    for (const good of ['origin/develop', 'upstream/main', 'release/2.4', 'refs/remotes/origin/main', 'feature-x']) {
      expect(validBaseName(good)).toBe(true);
    }

    for (const bad of ['', '-c', '--upload-pack=x', 'main..x', 'main^', 'main~1', 'HEAD@{1}', 'a b', 'a:b', 'a*', 'a\\b', '/abs', 'x/', 'x.lock', 'topic.lock/next', '.hidden', 'a/.b', 'a//b', '@', 'x'.repeat(201)]) {
      expect(validBaseName(bad), bad).toBe(false);
    }
  });
});

describe('the upstream', gitTimeout, () => {
  it('is none for a branch never pushed, untracked for one pushed without -u, and tracking once set', async () => {
    const repo = branchRepo();

    expect((await read(repo)).upstream).toEqual({ ref: 'origin/work', full: 'refs/remotes/origin/work', state: 'none' });

    // `git push origin work` without -u: the remote branch, no upstream set.
    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD~1');
    expect((await read(repo)).upstream).toEqual({ ref: 'origin/work', full: 'refs/remotes/origin/work', state: 'untracked' });

    repo.git('branch', '-q', '--set-upstream-to=origin/work');
    expect((await read(repo)).upstream).toEqual({ ref: 'origin/work', full: 'refs/remotes/origin/work', state: 'tracking' });
  });

  it('is base for a branch that tracks the base, gone once its remote branch was pruned, and none for a detached HEAD', async () => {
    const repo = branchRepo();

    repo.git('branch', '-q', '--set-upstream-to=origin/main');
    expect((await read(repo)).upstream).toEqual({ ref: 'origin/main', full: 'refs/remotes/origin/main', state: 'base' });

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    repo.git('branch', '-q', '--set-upstream-to=origin/work');
    repo.git('update-ref', '-d', 'refs/remotes/origin/work');
    expect((await read(repo)).upstream).toEqual({ ref: 'origin/work', full: 'refs/remotes/origin/work', state: 'gone' });

    // main in the main checkout, never set to track: origin/main is not tracked, even as the base.
    repo.git('checkout', '-q', '--no-track', '-B', 'main', 'origin/main');
    expect((await read(repo)).upstream).toEqual({ ref: 'origin/main', full: 'refs/remotes/origin/main', state: 'untracked' });

    repo.git('checkout', '-q', '--detach');
    expect((await read(repo)).upstream).toBeNull();
  });

  it("stamps the base's and the upstream's refs, so a push or a moved base reads again and a fetch of another branch does not", async () => {
    const repo = branchRepo();

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD~1');
    repo.git('branch', '-q', '--set-upstream-to=origin/work');

    const stamp = async () => refStamp((await readRefs(repo.root, nodeGit, { view: null, repository: null }))!, { view: null, repository: null }).stamp;
    const before = await stamp();

    repo.git('update-ref', 'refs/remotes/origin/other', 'HEAD');
    expect(await stamp()).toBe(before);

    repo.git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    const pushed = await stamp();

    expect(pushed).not.toBe(before);

    repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD~1');
    expect(await stamp()).not.toBe(pushed);
  });
});
