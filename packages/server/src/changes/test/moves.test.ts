import { describe, expect, it } from 'vitest';
import { addedFile, changedLines, findMoves } from '../moves.js';

/** A `git diff` patch of one file, its hunks given as `[old start, new start, lines]` with each line's ` `, `-` or `+` mark. */
function patchOf(from: string | null, to: string | null, hunks: Array<[number, number, string[]]>): string {
  const name = to ?? from!;

  return [
    `diff --git a/${from ?? name} b/${name}`,
    `--- ${from === null ? '/dev/null' : `a/${from}`}`,
    `+++ ${to === null ? '/dev/null' : `b/${to}`}`,
    ...hunks.flatMap(([old, now, lines]) => [`@@ -${old},${lines.filter((one) => !one.startsWith('+')).length} +${now},${lines.filter((one) => !one.startsWith('-')).length} @@`, ...lines]),
  ].join('\n');
}

const block = ['export function total(rows) {', '  return rows.reduce((sum, row) => sum + row.amount, 0);', '}'];

describe('findMoves', () => {
  it('pairs a block deleted from one file and added to another, each end naming the other', () => {
    const patch = [
      patchOf('src/old.ts', 'src/old.ts', [[10, 10, [' keep', ...block.map((line) => `-${line}`), ' after']]]),
      patchOf(null, 'src/new.ts', [[0, 1, ['+// header', ...block.map((line) => `+${line}`)]]]),
    ].join('\n');

    expect(Object.fromEntries(findMoves(changedLines(patch)))).toEqual({
      'src/new.ts': [{ side: 'additions', start: 2, end: 4, to: { path: 'src/old.ts', start: 11, end: 13 } }],
      'src/old.ts': [{ side: 'deletions', start: 11, end: 13, to: { path: 'src/new.ts', start: 2, end: 4 } }],
    });
  });

  it('pairs a block moved within a file, a re-indented one too, but not lines re-indented in place or reworked within one hunk', () => {
    const moved = patchOf('a.ts', 'a.ts', [
      [1, 1, [...block.map((line) => `-${line}`), ' middle']],
      [20, 17, [' end', ...block.map((line) => `+    ${line}`)]],
    ]);
    const inPlace = patchOf('b.ts', 'b.ts', [[1, 1, [' top', ...block.map((line) => `-${line}`), ...block.map((line) => `+  ${line}`), ' bottom']]]);

    expect(findMoves(changedLines(moved)).get('a.ts')).toEqual([
      { side: 'additions', start: 18, end: 20, to: { path: 'a.ts', start: 1, end: 3 } },
      { side: 'deletions', start: 1, end: 3, to: { path: 'a.ts', start: 18, end: 20 } },
    ]);
    expect(findMoves(changedLines(inPlace)).size).toBe(0);
    // A block moved a few lines down within one hunk, with an unchanged line between its ends, shows both ends together: no move.
    const reworked = patchOf('c.ts', 'c.ts', [[1, 1, [' top', ...block.map((line) => `-${line}`), ' kept', '+let started = 0;', ...block.map((line) => `+${line}`), ' bottom']]]);
    expect(findMoves(changedLines(reworked)).size).toBe(0);
  });

  it('leaves out blocks under three lines or twenty letters and digits', () => {
    const short = ['-alpha bravo charlie delta', '-echo foxtrot golf hotel'];
    const sparse = ['-{', '-}', '-};', '-a', '-b'];
    const added = (lines: string[]) => lines.map((line) => `+${line.slice(1)}`);
    const patch = [patchOf('x.ts', 'x.ts', [[1, 1, [...short, ' kept', ...sparse]]]), patchOf('y.ts', 'y.ts', [[1, 1, [...added(short), ' kept', ...added(sparse)]]])].join('\n');

    expect(findMoves(changedLines(patch)).size).toBe(0);
  });

  it('moves each deleted line once, the first source winning when a block was deleted twice', () => {
    const patch = [
      patchOf('one.ts', 'one.ts', [[5, 5, block.map((line) => `-${line}`)]]),
      patchOf('two.ts', 'two.ts', [[8, 8, block.map((line) => `-${line}`)]]),
      patchOf(null, 'three.ts', [[0, 1, [...block, '', ...block, '', ...block].map((line) => `+${line}`)]]),
    ].join('\n');
    const moves = findMoves(changedLines(patch));

    expect(moves.get('three.ts')).toEqual([
      { side: 'additions', start: 1, end: 3, to: { path: 'one.ts', start: 5, end: 7 } },
      { side: 'additions', start: 5, end: 7, to: { path: 'two.ts', start: 8, end: 10 } },
    ]);
    expect(moves.get('one.ts')).toHaveLength(1);
    expect(moves.get('two.ts')).toHaveLength(1);
  });

  it("takes an untracked file's lines as added, and a deleted file's lines under its own path", () => {
    const patch = patchOf('gone.ts', null, [[1, 0, ['-// gone', ...block.map((line) => `-${line}`)]]]);
    const moves = findMoves([...changedLines(patch), addedFile('fresh.ts', `${block.join('\r\n')}\r\n`)]);

    expect(moves.get('fresh.ts')).toEqual([{ side: 'additions', start: 1, end: 3, to: { path: 'gone.ts', start: 2, end: 4 } }]);
    expect(moves.get('gone.ts')).toEqual([{ side: 'deletions', start: 2, end: 4, to: { path: 'fresh.ts', start: 1, end: 3 } }]);
  });

  it('reads a renamed file under its new path, a path with a space, and skips a path git quoted', () => {
    const renamed = ['diff --git a/before.ts b/after.ts', 'similarity index 90%', 'rename from before.ts', 'rename to after.ts', '--- a/before.ts', '+++ b/after.ts', '@@ -1,1 +1,1 @@', '-x', '+y'].join('\n');
    const spaced = patchOf('my file.ts', 'my file.ts', [[1, 1, ['--- not a header', '+++ not either']]]).replace('--- a/my file.ts', '--- a/my file.ts\t').replace('+++ b/my file.ts', '+++ b/my file.ts\t');
    const quoted = ['diff --git "a/t\\tab.ts" "b/t\\tab.ts"', '--- "a/t\\tab.ts"', '+++ "b/t\\tab.ts"', '@@ -1,1 +1,1 @@', '-x', '+y'].join('\n');

    expect(changedLines([renamed, spaced, quoted].join('\n'))).toEqual([
      { path: 'after.ts', deleted: [expect.objectContaining({ line: 1, text: 'x' })], added: [expect.objectContaining({ line: 1, text: 'y' })] },
      { path: 'my file.ts', deleted: [expect.objectContaining({ line: 1, text: '-- not a header' })], added: [expect.objectContaining({ line: 1, text: '++ not either' })] },
    ]);
  });
});
