/**
 * Moved code: blocks of lines a range deletes in one place and adds in another, in the same file or another, found in one patch of the whole
 * range as git's `--color-moved=blocks` finds them, but knowing where each block came from and went, which git's colours do not say.
 */

/** A moved block on one side of a row's diff, its first and last line, and the other end: the row it went to or came from and its lines there. */
export interface Move {
  side: 'deletions' | 'additions';
  start: number;
  end: number;
  to: { path: string; start: number; end: number };
}

/** A changed line: its number on its side, its text, and the stretch of changed lines it is in, which a hunk or an unchanged line ends. */
interface Line {
  line: number;
  text: string;
  key: string;
  stretch: number;
  used: boolean;
}

/** A file's deleted and added lines, by its row's path: its path now, or a deleted file's. */
export interface ChangedLines {
  path: string;
  deleted: Line[];
  added: Line[];
}

/** The fewest lines and letters or digits a block takes to count as moved; git's `blocks` mode takes 20 alphanumeric characters. */
const MIN_LINES = 3;
const MIN_ALNUM = 20;
/** The most unused places a line's text is tried at, so a line repeated thousands of times, a blank line or a `}`, costs no more. */
const MAX_TRIES = 64;

/** A line's text with its whitespace trimmed and runs of it made one space, so a re-indented block still matches. */
const keyOf = (text: string): string => text.trim().replace(/\s+/g, ' ');

const lineOf = (line: number, text: string, stretch: number): Line => ({ line, text, key: keyOf(text), stretch, used: false });

/** A path from a patch's `---` or `+++` line, without its `a/` or `b/`; null for `/dev/null` or a path git quoted, which is not matched. */
function pathOf(text: string, prefix: string): string | null {
  const path = text.replace(/\t$/, '');

  return path.startsWith(prefix) ? path.slice(prefix.length) : null;
}

/** Each file's changed lines in a `git diff` patch with `a/` and `b/` prefixes. */
export function changedLines(patch: string): ChangedLines[] {
  const files: ChangedLines[] = [];
  let file: ChangedLines | null = null;
  let from: string | null = null;
  let hunk = false;
  let old = 0;
  let now = 0;
  let stretch = 0;

  for (const text of patch.split('\n')) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);

    if (text.startsWith('diff --git ')) {
      [file, from, hunk] = [null, null, false];
    } else if (head !== null) {
      [hunk, old, now, stretch] = [true, Number(head[1]), Number(head[2]), stretch + 1];
    } else if (!hunk) {
      if (text.startsWith('--- ')) {
        from = pathOf(text.slice(4), 'a/');
      } else if (text.startsWith('+++ ')) {
        const path = pathOf(text.slice(4), 'b/') ?? from;

        file = path === null ? null : { path, deleted: [], added: [] };
        file === null || files.push(file);
      }
    } else if (file !== null && text.startsWith('-')) {
      file.deleted.push(lineOf(old++, text.slice(1), stretch));
    } else if (file !== null && text.startsWith('+')) {
      file.added.push(lineOf(now++, text.slice(1), stretch));
    } else if (text.startsWith(' ')) {
      [old, now, stretch] = [old + 1, now + 1, stretch + 1];
    }
  }

  return files;
}

/** An untracked file's lines, all added. */
export function addedFile(path: string, text: string): ChangedLines {
  const lines = text.split('\n');

  if (lines.at(-1) === '') {
    lines.pop();
  }

  return { path, deleted: [], added: lines.map((one, index) => lineOf(index + 1, one, 0)) };
}

/** How many lines from `added[a]` and `deleted[d]` on match: the same text, each side's lines one after another, none used. */
function runLength(added: Line[], a: number, deleted: Line[], d: number): number {
  let length = 0;

  while (
    a + length < added.length &&
    d + length < deleted.length &&
    !deleted[d + length]!.used &&
    added[a + length]!.line === added[a]!.line + length &&
    deleted[d + length]!.line === deleted[d]!.line + length &&
    added[a + length]!.key === deleted[d + length]!.key
  ) {
    length++;
  }

  return length;
}

/**
 * The moved blocks of each file, by its row's path: for each added line in order, the longest run of matching deleted lines that starts at one of
 * the first unused places its text was deleted, the first such place on a tie, kept when it has at least {@link MIN_LINES} lines and
 * {@link MIN_ALNUM} letters or digits. Each deleted line moves once. Lines deleted and added in one stretch of a file, as a re-indent leaves
 * them, are an edit in place, not a move.
 */
export function findMoves(files: ChangedLines[]): Map<string, Move[]> {
  const places = new Map<string, { file: ChangedLines; index: number }[]>();
  const moves = new Map<string, Move[]>();
  const add = (path: string, move: Move): void => void (moves.get(path) ?? moves.set(path, []).get(path)!).push(move);

  for (const file of files) {
    file.deleted.forEach((line, index) => void (places.get(line.key) ?? places.set(line.key, []).get(line.key)!).push({ file, index }));
  }

  for (const file of files) {
    for (let a = 0; a < file.added.length; ) {
      const line = file.added[a]!;
      let best = { length: 0, source: null as { file: ChangedLines; index: number } | null };
      let tries = 0;

      for (const place of places.get(line.key) ?? []) {
        const source = place.file.deleted[place.index]!;

        if (source.used || (place.file === file && source.stretch === line.stretch)) {
          continue;
        }

        const length = runLength(file.added, a, place.file.deleted, place.index);

        best = length > best.length ? { length, source: place } : best;

        if (++tries >= MAX_TRIES) {
          break;
        }
      }

      const block = file.added.slice(a, a + best.length);
      const alnum = block.reduce((sum, one) => sum + (one.text.match(/[a-z0-9]/gi)?.length ?? 0), 0);

      if (best.source === null || best.length < MIN_LINES || alnum < MIN_ALNUM) {
        a++;
        continue;
      }

      const from = best.source.file.deleted.slice(best.source.index, best.source.index + best.length);
      const added = { start: block[0]!.line, end: block.at(-1)!.line };
      const deleted = { start: from[0]!.line, end: from.at(-1)!.line };

      from.forEach((one) => (one.used = true));
      add(file.path, { side: 'additions', ...added, to: { path: best.source.file.path, ...deleted } });
      add(best.source.file.path, { side: 'deletions', ...deleted, to: { path: file.path, ...added } });
      a += best.length;
    }
  }

  return moves;
}
