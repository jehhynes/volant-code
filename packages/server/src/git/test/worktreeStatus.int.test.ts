import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeGit } from '../command.js';
import { WorktreeStatus } from '../worktreeStatus.js';
import { addOrigin, isolateGit, makeRepo, removeRepos } from '../../changes/test/gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: process.platform === 'win32' ? 30_000 : 10_000 };

describe('WorktreeStatus in a repository', () => {
  it('counts a modified, a renamed and an untracked file once each, with the branch and HEAD, and moves the stamp only with a change', gitTimeout, async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', 'old name.txt': 'b\n' });
    const head = repo.git('rev-parse', 'HEAD').trim();
    const reads = new WorktreeStatus({ git: nodeGit, now: () => 0 });

    expect(await reads.read(repo.root, 0)).toMatchObject({ changed: 0, branch: 'work', head });

    const clean = reads.cached(repo.root)!.stamp;

    repo.write('a.txt', 'changed\n');
    repo.git('mv', 'old name.txt', 'new name.txt');
    repo.write('untracked.md', 'u\n');

    const changed = await reads.read(repo.root, 0);

    expect(changed).toMatchObject({ changed: 3, branch: 'work', head });
    expect(changed.stamp).not.toBe(clean);
    expect((await reads.read(repo.root, 0)).stamp).toBe(changed.stamp);

    // A commit moves HEAD, and so the stamp, even with the same paths changed.
    repo.git('commit', '-qm', 'rename');
    repo.write('untracked.md', 'u\n');
    expect((await reads.read(repo.root, 0)).stamp).not.toBe(changed.stamp);
  });

  it('reads the upstream with the commits HEAD has that it lacks and the ones it has that HEAD lacks, and none for a branch never pushed', gitTimeout, async () => {
    const repo = makeRepo({ 'a.txt': 'a\n' });
    const reads = new WorktreeStatus({ git: nodeGit, now: () => 0 });

    expect(await reads.read(repo.root, 0)).toMatchObject({ branch: 'work', upstream: null, ahead: null, behind: null });

    // origin/main is the one commit; two here and one there make the branch diverged.
    addOrigin(repo);
    repo.git('branch', '-q', '--set-upstream-to=origin/main');
    repo.git('commit', '-q', '--allow-empty', '-m', 'one');
    repo.git('commit', '-q', '--allow-empty', '-m', 'two');
    repo.git('update-ref', 'refs/remotes/origin/main', repo.git('commit-tree', '-m', 'theirs', '-p', 'origin/main', 'origin/main^{tree}').trim());

    const stamp = (await reads.read(repo.root, 0)).stamp;

    expect(reads.cached(repo.root)).toMatchObject({ upstream: 'origin/main', ahead: 2, behind: 1 });

    // A fetch that moves the upstream changes the counts and not the stamp, so it lights no dot.
    repo.git('update-ref', 'refs/remotes/origin/main', repo.git('rev-parse', 'origin/main~1').trim());
    expect(await reads.read(repo.root, 0)).toMatchObject({ upstream: 'origin/main', ahead: 2, behind: 0, stamp });
  });
});
