import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeGit } from '../command.js';
import { WorktreeStatus } from '../worktreeStatus.js';
import { isolateGit, makeRepo, removeRepos } from '../../changes/test/gitFixture.js';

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
});
