/**
 * What `agy`'s screen says, read from its visible rows in the alternate buffer (`altScreenMode: "always"`, AG22), where the input box and the
 * status line are pinned to the bottom: a rule, the input line starting with `>`, a rule, then the status line. Read from `agy` 1.5.31 screens.
 */
export interface AgyScreen {
  /** A prompt that waits on the operator: a command's permission prompt, a question menu, or a subagent's approval panel. */
  waits: 'permission' | 'question' | 'subagent' | null;
  /** The status line says "esc to cancel": a turn or a prompt runs. */
  turn: boolean;
  /** The status line offers "? for shortcuts": the input box is empty, or shows only its placeholder, and no turn runs. */
  ready: boolean;
  /** The input box is drawn. */
  box: boolean;
  /** What the input box holds while the status line does not say it is empty: the operator's draft. */
  draft: string;
  /** The last lines above the input box end with `agy`'s interrupt note. */
  interrupted: boolean;
}

const RULE = /^─{20,}/;
/** `agy`'s note after an Esc, cut short where the Console's width ends it. */
const INTERRUPTED = /Interrupted · What should/;

/** The input box: the row of its `>` line between two rules, and its text; null with none. */
function boxOf(rows: readonly string[]): { at: number; end: number; text: string } | null {
  for (let at = rows.length - 1; at > 0; at--) {
    if (!/^>( |$)/.test(rows[at]!) || !RULE.test(rows[at - 1]!)) continue;

    let end = at + 1;

    while (end < rows.length && !RULE.test(rows[end]!)) end++;

    if (end === rows.length) continue;

    const text = [rows[at]!.slice(1), ...rows.slice(at + 1, end)].map((line) => line.trim()).join('\n').trim();

    return { at, end, text };
  }

  return null;
}

/** Reads `agy`'s visible rows. */
export function readScreen(rows: readonly string[]): AgyScreen {
  const shown = rows.map((row) => row.trimEnd());
  const status = [...shown].reverse().find((row) => row.trim() !== '') ?? '';
  const box = boxOf(shown);
  const turn = /^esc to cancel\b/.test(status);
  const ready = /^\? for shortcuts\b/.test(status);
  const above = box === null ? shown : shown.slice(0, box.at - 1);
  const lastLines = above.filter((row) => row.trim() !== '').slice(-3);
  const text = shown.join('\n');
  const waits = /needs approval for/.test(text) && /ctrl\+k approve/.test(text)
    ? 'subagent'
    : /^Requesting permission for:/m.test(text) || /^Run this command\?/m.test(text)
      ? 'permission'
      : /^Question \d+\/\d+:/m.test(text)
        ? 'question'
        : null;

  return {
    waits,
    turn,
    ready,
    box: box !== null,
    draft: box === null || ready || turn ? '' : box.text,
    interrupted: lastLines.some((row) => INTERRUPTED.test(row)),
  };
}
