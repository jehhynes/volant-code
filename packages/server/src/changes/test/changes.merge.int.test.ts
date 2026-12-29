import { t } from '@volant/shared/language/serverTexts';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ciTimeouts } from '../../../../../tools/vitest-timeouts.js';
import { readChanges, readDiff, readMoves } from '../changes.js';
import { nodeGit } from '../../git/command.js';
import type { Git } from '../../git/command.js';
import type { WorktreeChanges } from '../changes.js';
import { isolateGit, lines, makeRepo, removeRepos } from './gitFixture.js';
import type { Repo } from './gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: ciTimeouts.testTimeout ?? (process.platform === 'win32' ? 15_000 : 5_000) };

const MOVED = 'const first = moveMe(1);\nconst second = moveMe(2);\nconst third = moveMe(3);\n';

/**
 * `work` and a `side` branch from the base, each with a commit; `work` changes `f.txt`'s second line to `workLine` and adds `work.txt`, `side`
 * changes it to `sideLine` and adds `side.txt`. Then `merge` runs on `work`.
 */
function merged(workLine: string, sideLine: string, merge: (repo: Repo) => void): { repo: Repo; base: string; ours: string; theirs: string; merge: string } {
  const repo = makeRepo({ 'f.txt': 'a\nb\nc\n', 'k.txt': `${MOVED}kept\n`, 'r.txt': lines(8) });
  const sha = (ref: string) => repo.git('rev-parse', ref).trim();
  const base = sha('HEAD');

  repo.git('checkout', '-q', '-b', 'side');
  repo.write('f.txt', `a\n${sideLine}\nc\n`);
  repo.write('side.txt', 'side\n');
  repo.git('add', '-A');
  repo.git('commit', '-qm', 'side');
  repo.git('checkout', '-q', 'work');
  repo.write('f.txt', `a\n${workLine}\nc\n`);
  repo.write('work.txt', 'work\n');
  repo.git('add', '-A');
  repo.git('commit', '-qm', 'work');
  merge(repo);

  return { repo, base, ours: sha('HEAD^1'), theirs: sha('HEAD^2'), merge: sha('HEAD') };
}

/** Merges `side`, leaving a conflict to the caller to resolve and commit. */
function mergeSide(repo: Repo): void {
  try {
    execFileSync('git', ['-C', repo.root, 'merge', '-q', '--no-ff', '--no-commit', 'side'], { stdio: 'ignore' });
  } catch {
    // A conflict exits 1 and leaves the merge to finish.
  }
}

function commitMerge(repo: Repo): void {
  repo.git('add', '-A');
  repo.git('commit', '-q', '--no-edit');
}

const read = async (repo: Repo, from: string, to: string, git: Git = nodeGit) => (await readChanges(repo.root, git, true, { from, to })) as WorktreeChanges;
const rows = (changes: WorktreeChanges) => changes.view.rows.map((row) => [row.path, row.status, row.additions, row.deletions]);

describe('a merge commit chosen alone', gitTimeout, () => {
  it('shows no changes for a clean merge, and a range that spans it compares as before', async () => {
    const { repo, base, ours, theirs, merge } = merged('b', 'B-side', (one) => one.git('merge', '-q', '--no-ff', '-m', 'Merge side', 'side'));
    const alone = await read(repo, ours, merge);

    expect(alone.merge).toBe(merge);
    expect(alone.view.rows).toEqual([]);
    expect(alone.tickRange).toBe(`${ours}..${merge}`);
    expect(alone.view.commits.map((one) => [one.subject, one.merge]).sort()).toEqual([
      ['Merge side', true],
      ['side', undefined],
      ['work', undefined],
    ]);

    // From the base, or from the merge's second parent, the range is no merge alone and shows what it brings in.
    const spanning = await read(repo, base, merge);

    expect(spanning.merge).toBeNull();
    expect(rows(spanning)).toEqual([
      ['f.txt', 'M', 1, 1],
      ['side.txt', 'A', 1, 0],
      ['work.txt', 'A', 1, 0],
    ]);
    expect(rows(await read(repo, theirs, merge))).toEqual([['work.txt', 'A', 1, 0]]);
    // Compare names HEAD itself.
    expect(await read(repo, ours, 'HEAD')).toMatchObject({ merge, view: { rows: [] } });
    expect((await readChanges(repo.root, nodeGit, true, { from: 'base', to: 'worktree' })) as WorktreeChanges).toMatchObject({ merge: null });
  });

  it('finds the merge in a range from the base to HEAD when the base is its first parent', async () => {
    const repo = makeRepo({ 'f.txt': 'a\n' });

    repo.git('checkout', '-q', '-b', 'side');
    repo.write('side.txt', 'side\n');
    repo.git('add', '-A');
    repo.git('commit', '-qm', 'side');
    repo.git('checkout', '-q', 'work');
    repo.git('merge', '-q', '--no-ff', '-m', 'Merge side', 'side');

    expect(await readChanges(repo.root, nodeGit, true, { from: 'base', to: 'HEAD' })).toMatchObject({ merge: repo.git('rev-parse', 'HEAD').trim(), view: { rows: [] } });
  });

  it('shows a conflict resolution against the re-merge, its patch alone', async () => {
    const { repo, ours, merge } = merged('B-work', 'B-side', (one) => {
      mergeSide(one);
      one.write('f.txt', 'a\nB-resolved\nc\n');
      commitMerge(one);
    });
    const alone = await read(repo, ours, merge);

    // The conflict's five lines (both markers, both sides and the separator) go, and the resolution comes.
    expect(rows(alone)).toEqual([['f.txt', 'M', 1, 5]]);
    expect(alone.view.rows[0]!.hash).toBe(repo.git('rev-parse', `${merge}:f.txt`).trim());

    const diff = (await readDiff(alone, 'f.txt'))!;

    expect(diff.patch).toMatch(/^remerge CONFLICT \(content\): Merge conflict in f\.txt$/m);
    expect(diff.patch!.split('\n').filter((line) => /^[-+][^-+]/.test(line))).toEqual([expect.stringMatching(/^-<<<<<<< /), '-B-work', '-=======', '-B-side', expect.stringMatching(/^->>>>>>> /), '+B-resolved']);
    // The re-merge is in no commit, so neither side is read, and the patch shows alone for good.
    expect([diff.old, diff.new, diff.partial, diff.tooLarge]).toEqual([null, null, undefined, null]);
    // Asked for without its sides, as the page does first, it is still whole, so nothing offers to expand it.
    expect(await readDiff(alone, 'f.txt', nodeGit, false)).toEqual(diff);
  });

  it("shows the edits made in the merge: added, renamed, binary, moved and whitespace-only files", async () => {
    const { repo, ours, merge } = merged('b', 'B-side', (one) => {
      mergeSide(one);
      one.write('extra.txt', 'extra\n');
      one.write('bin.dat', Buffer.from([0, 1, 2, 0, 3]));
      one.write('k.txt', 'kept\n');
      one.write('l.txt', MOVED);
      one.git('mv', 'r.txt', 'r2.txt');
      one.write('f.txt', 'a\n  B-side\nc\n');
      commitMerge(one);
    });
    const alone = await read(repo, ours, merge);

    expect(alone.view.rows.map((row) => [row.path, row.from, row.status, row.binary])).toEqual([
      ['bin.dat', undefined, 'A', true],
      ['extra.txt', undefined, 'A', false],
      ['f.txt', undefined, 'M', false],
      ['k.txt', undefined, 'M', false],
      ['l.txt', undefined, 'A', false],
      ['r2.txt', 'r.txt', 'R', false],
    ]);
    expect(await readDiff(alone, 'bin.dat')).toMatchObject({ binary: true, patch: null });
    expect((await readDiff(alone, 'extra.txt'))!.patch).toMatch(/^\+extra$/m);
    expect((await readDiff(alone, 'f.txt', nodeGit, true, { space: true }))).toMatchObject({ patch: '', same: true });
    expect((await readDiff(alone, 'f.txt', nodeGit, true, { blank: true }))!.patch).toMatch(/^\+ {2}B-side$/m);

    const moves = await readMoves(alone);

    expect(moves).not.toBe('large');
    expect((moves as Map<string, unknown[]>).get('k.txt')).toEqual([expect.objectContaining({ side: 'deletions', to: expect.objectContaining({ path: 'l.txt' }) })]);
    expect((moves as Map<string, unknown[]>).get('l.txt')).toEqual([expect.objectContaining({ side: 'additions', to: expect.objectContaining({ path: 'k.txt' }) })]);
  });

  it('says git is too old where it has no remerge diff', async () => {
    const { repo, ours, merge } = merged('b', 'B-side', (one) => one.git('merge', '-q', '--no-ff', '-m', 'Merge side', 'side'));
    const old: Git = (args, cwd, options) => (args.includes('--remerge-diff') ? Promise.resolve({ code: 129, stdout: Buffer.alloc(0), stderr: 'fatal: unrecognized argument: --remerge-diff', tooLarge: false }) : nodeGit(args, cwd, options));

    expect(await readChanges(repo.root, old, true, { from: ours, to: merge })).toEqual({ error: t('git.remergeNeeds.error') });
    // Every other range reads as before.
    expect('error' in (await readChanges(repo.root, old, true, { from: 'base', to: merge }))).toBe(false);
  });
});
