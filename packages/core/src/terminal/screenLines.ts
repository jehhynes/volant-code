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

/**
 * Replays a snapshot into a headless terminal of its size and reads its visible rows: as drawn, and with dim cells blanked, which hides an input
 * box's placeholder where the program draws it dim. An inverse cell right before a dim one is blanked too: the cursor a program draws over a dim
 * placeholder's first letter, as Claude Code does over "Press up to edit queued messages" while it holds a queued message.
 */
export async function screenLines(snapshot: Snapshot): Promise<{ drawn: string[]; undimmed: string[] }> {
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
