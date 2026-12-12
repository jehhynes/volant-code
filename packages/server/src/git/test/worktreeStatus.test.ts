import { describe, expect, it } from 'vitest';
import type { Git, GitResult } from '../command.js';
import { parseStatus, within, WorktreeStatus } from '../worktreeStatus.js';

/** `git status --porcelain=v2 --branch -z` output, its fields joined by NUL as git writes them. */
const status = (...fields: string[]): Buffer => Buffer.from(`${fields.join('\0')}\0`);

const HEAD = '# branch.oid 4be19d2a1f0e6c8d9b7a5c3e1f2d4b6a8c0e2f41';
// git's porcelain v2 records of a modified, a renamed, a conflicted and an untracked file, as git-status(1) gives them; worktreeStatus.int.test.ts reads a real repository.
const CHANGED = [
  HEAD,
  '# branch.head billing-export',
  '# branch.upstream origin/billing-export',
  '# branch.ab +1 -0',
  '1 .M N... 100644 100644 100644 3b18e512dba79e4c8300dd08aeb37f8e728b8dad 3b18e512dba79e4c8300dd08aeb37f8e728b8dad src/billing/export.ts',
  '2 R. N... 100644 100644 100644 9daeafb9864cf43055ae93beb0afd6c7d144bfa4 9daeafb9864cf43055ae93beb0afd6c7d144bfa4 R100 src/billing/csv.ts',
  'src/billing/old csv.ts',
  'u UU N... 100644 100644 100644 100644 1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 3333333333333333333333333333333333333333 package.json',
  '? notes/todo.md',
];

describe('parseStatus', () => {
  it("counts each changed path once, a rename with its original path as one, and reads the branch and HEAD", () => {
    expect(parseStatus(status(...CHANGED))).toMatchObject({ changed: 4, branch: 'billing-export', head: '4be19d2a1f0e6c8d9b7a5c3e1f2d4b6a8c0e2f41' });
    expect(parseStatus(status('# branch.oid (initial)', '# branch.head (detached)'))).toMatchObject({ changed: 0, branch: null, head: null });
  });

  it('reads the upstream and how far HEAD is ahead of and behind it, and none for a branch without one', () => {
    const upstream = CHANGED.find((field) => field.startsWith('# branch.upstream '))!.slice('# branch.upstream '.length);
    const [, ahead, behind] = /^# branch\.ab \+(\d+) -(\d+)$/.exec(CHANGED.find((field) => field.startsWith('# branch.ab '))!)!;

    expect(parseStatus(status(...CHANGED))).toMatchObject({ upstream, ahead: Number(ahead), behind: Number(behind) });
    expect(parseStatus(status(HEAD, '# branch.head never-pushed'))).toMatchObject({ branch: 'never-pushed', upstream: null, ahead: null, behind: null });
    // A gone upstream: git names it and gives no counts.
    expect(parseStatus(status(HEAD, '# branch.head pruned', '# branch.upstream origin/pruned'))).toMatchObject({ upstream: 'origin/pruned', ahead: null, behind: null });
  });

  it("stamps HEAD and the change records only, so the upstream's counts after a fetch leave it, and any change of either moves it", () => {
    const stamp = parseStatus(status(...CHANGED)).stamp;

    expect(parseStatus(status(...CHANGED.map((field) => (field.startsWith('# branch.ab') ? '# branch.ab +1 -7' : field)))).stamp).toBe(stamp);
    expect(parseStatus(status(...CHANGED.slice(0, -1))).stamp).not.toBe(stamp);
    expect(parseStatus(status(...CHANGED.map((field) => (field === HEAD ? '# branch.oid 0000000000000000000000000000000000000000' : field)))).stamp).not.toBe(stamp);
  });
});

/** A git that answers each `status` when the test releases it, recording the folders it ran in and how many ran at once. */
function heldGit() {
  const waiting: Array<{ cwd: string; answer: (result: GitResult) => void }> = [];
  const runs = { folders: [] as string[], args: [] as string[][], most: 0, now: 0 };
  const git: Git = (args, cwd) =>
    new Promise((resolve) => {
      runs.folders.push(cwd);
      runs.args.push(args);
      runs.now++;
      runs.most = Math.max(runs.most, runs.now);
      waiting.push({ cwd, answer: (result) => (runs.now--, resolve(result)) });
    });
  const release = async (output: Buffer | null = status(HEAD, '# branch.head main', '? a.txt')) => {
    // A read queued behind a slot starts once the slot frees, a turn later.
    await Promise.resolve();
    waiting.shift()!.answer({ code: output === null ? null : 0, stdout: output ?? Buffer.alloc(0), stderr: '', tooLarge: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  return { git, runs, waiting, release };
}

describe('WorktreeStatus', () => {
  it('shares one read of a worktree, keeps it while it is newer than the asker allows, and reads again once it is older', async () => {
    const { git, runs, release } = heldGit();
    let now = 1000;
    const reads = new WorktreeStatus({ git, now: () => now, platform: 'win32' });
    const both = [reads.read('D:/wt/a', 5000), reads.read('d:\\WT\\a', 5000)];

    await release();
    expect(await Promise.all(both)).toEqual([expect.objectContaining({ changed: 1, branch: 'main' }), expect.objectContaining({ changed: 1 })]);
    expect(runs.folders).toEqual(['D:/wt/a']);
    expect(runs.args[0]).toEqual(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal']);

    now += 4000;
    expect(await reads.read('D:/wt/a', 5000)).toMatchObject({ changed: 1 });
    expect(runs.folders).toHaveLength(1);

    now += 2000;
    const again = reads.read('D:/wt/a', 5000);

    await release(status(HEAD, '# branch.head main'));
    expect(await again).toMatchObject({ changed: 0 });
    expect(runs.folders).toHaveLength(2);
  });

  it('runs at most the allowed reads at once, the rest waiting their turn', async () => {
    const { git, runs, waiting, release } = heldGit();
    const reads = new WorktreeStatus({ git, now: () => 0, running: 2 });
    const all = ['D:/a', 'D:/b', 'D:/c', 'D:/d'].map((path) => reads.read(path, 0));

    await Promise.resolve();
    expect(waiting.map((one) => one.cwd)).toEqual(['D:/a', 'D:/b']);

    for (let index = 0; index < 4; index++) {
      await release();
    }

    await Promise.all(all);
    expect(runs.most).toBe(2);
    expect(runs.folders).toEqual(['D:/a', 'D:/b', 'D:/c', 'D:/d']);
  });

  it('answers no count for a read that fails or times out, keeping the stamp it had, and reads again on the next ask', async () => {
    const { git, release } = heldGit();
    const reads = new WorktreeStatus({ git, now: () => 0 });
    const first = reads.read('D:/a', 60_000);

    await release();
    const stamp = (await first).stamp;
    const failed = reads.read('D:/a', 0);

    await release(null);
    expect(await failed).toMatchObject({ changed: null, stamp, branch: 'main' });
    expect(reads.cached('D:/a')).toMatchObject({ changed: null, stamp });

    // A failed read is never answered from the cache, however young.
    const next = reads.read('D:/a', 60_000);

    await release();
    expect(await next).toMatchObject({ changed: 1, stamp });
  });
});

describe('within', () => {
  it("answers each read that came in time, and null for one still running, which goes on", async () => {
    let late: (value: number) => void = () => {};
    const slow = new Promise<number>((resolve) => (late = resolve));
    const answers = await within([Promise.resolve(1), slow, Promise.reject(new Error('no'))], 10);

    expect(answers).toEqual([1, null, null]);
    late(2);
    expect(await slow).toBe(2);
  });
});
