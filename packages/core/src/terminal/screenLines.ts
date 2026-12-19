import headless from '@xterm/headless';

/** A cell of an xterm buffer line, as far as the reading below uses it. */
interface Cell {
  getWidth(): number;
  getChars(): string;
  isDim(): number | boolean;
  isInverse(): number | boolean;
}

/** A line of an xterm buffer, as far as the reading below uses it. */
interface Line {
  length: number;
  getCell(x: number): Cell | undefined;
  translateToString(trim: boolean): string;
}

/** A holder snapshot of a session's screen: its serialized data and size. */
export interface Snapshot {
  data: string;
  cols: number;
  rows: number;
}

/** A screen's rows as `screenLines` reads them; frozen, since an unchanged screen's are shared between its callers. */
export type ScreenLines = { readonly drawn: readonly string[]; readonly undimmed: readonly string[] };

/** How many screens' rows are kept: a few sessions' screens read in turn by the waits that poll them. */
const KEPT_SCREENS = 8;
/** The longest snapshot whose rows are kept, in characters, so the kept snapshots stay small; a screen's is usually a few kilobytes. */
export const KEPT_SNAPSHOT_CHARS = 256 * 1024;
/** The rows of the screens read last, by size and data, newest last. */
const kept = new Map<string, Promise<ScreenLines>>();

/**
 * Replays a snapshot into a headless terminal of its size and reads its visible rows: as drawn, and with dim cells blanked, which hides an input
 * box's placeholder where the program draws it dim. An inverse cell right before a dim one is blanked too: the cursor a program draws over a dim
 * placeholder's first letter, as Claude Code does over "Press up to edit queued messages" while it holds a queued message. A screen read again
 * unchanged, as a wait that polls it reads it, is not replayed again.
 */
export function screenLines(snapshot: Snapshot): Promise<ScreenLines> {
  const key = `${snapshot.cols}x${snapshot.rows}\n${snapshot.data}`;
  const found = kept.get(key);

  if (found !== undefined) {
    kept.delete(key);
    kept.set(key, found);
    return found;
  }

  const read = replay(snapshot).then((lines) => Object.freeze({ drawn: Object.freeze(lines.drawn), undimmed: Object.freeze(lines.undimmed) }));

  if (snapshot.data.length > KEPT_SNAPSHOT_CHARS) return read;

  kept.set(key, read);
  // A replay that fails is not kept, so the next read tries again; a later replay of the same screen kept meanwhile stays.
  read.catch(() => {
    if (kept.get(key) === read) kept.delete(key);
  });

  for (const old of kept.keys()) {
    if (kept.size <= KEPT_SCREENS) break;
    kept.delete(old);
  }

  return read;
}

async function replay(snapshot: Snapshot): Promise<{ drawn: string[]; undimmed: string[] }> {
  const term = new headless.Terminal({ cols: snapshot.cols, rows: snapshot.rows, scrollback: snapshot.rows, allowProposedApi: true });

  try {
    await new Promise<void>((resolve) => term.write(snapshot.data, resolve));

    const buffer = term.buffer.active;
    const plain: string[] = [];
    const undimmed: string[] = [];

    for (let row = buffer.baseY; row < buffer.baseY + snapshot.rows; row++) {
      const line = buffer.getLine(row) as unknown as Line | undefined;

      if (line === undefined) {
        plain.push('');
        undimmed.push('');
        continue;
      }

      plain.push(line.translateToString(true));

      const cells = Array.from({ length: line.length }, (_, x) => line.getCell(x)).filter((cell): cell is Cell => cell !== undefined && cell.getWidth() !== 0);
      const text = cells.map((cell, x) => (cell.isDim() || (cell.isInverse() && cells[x + 1]?.isDim()) ? ' ' : cell.getChars() || ' ')).join('');

      undimmed.push(text.trimEnd());
    }

    return { drawn: plain, undimmed };
  } finally {
    term.dispose();
  }
}

/** Text as one bracketed paste, which a terminal program that turned bracketed paste on takes as typed text, line breaks included, never as keys. */
export function bracketedPaste(text: string): string {
  return `\u001b[200~${text}\u001b[201~`;
}
