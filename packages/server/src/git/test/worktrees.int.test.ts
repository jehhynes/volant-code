import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeGit } from '../command.js';
import { listWorktrees } from '../worktrees.js';
import { isolateGit, makeRepo, removeRepos } from '../../changes/test/gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: process.platform === 'win32' ? 30_000 : 10_000 };

describe('listWorktrees', () => {
  it('lists the repository the folder is in through the git runner, each worktree with its HEAD and whether it is locked', gitTimeout, async () => {
    const repo = makeRepo({ 'a.txt': 'a\n' });
    const head = repo.git('rev-parse', 'HEAD').trim();
    const root = realpathSync(repo.root).replaceAll('\\', '/');
    const kept = `${root}-kept`;

    expect(await listWorktrees(repo.root, nodeGit)).toEqual([{ path: root, branch: 'work', head, locked: false }]);

    repo.git('worktree', 'add', '-q', '--detach', kept);
    repo.git('worktree', 'lock', '--reason', 'on a removable drive', kept);

    try {
      expect(await listWorktrees(repo.root, nodeGit)).toEqual([
        { path: root, branch: 'work', head, locked: false },
        { path: kept, branch: null, head, locked: true },
      ]);
    } finally {
      repo.git('worktree', 'unlock', kept);
      repo.git('worktree', 'remove', '--force', kept);
    }
  });

  it('answers null for a folder outside any repository', gitTimeout, async () => {
    expect(await listWorktrees(tmpdir(), nodeGit)).toBeNull();
  });
});
