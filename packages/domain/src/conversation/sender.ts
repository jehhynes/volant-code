/**
 * The line that starts a message one session sends another, naming its sender so the agent does not take it for the operator's:
 * `[from parent Claude session s1]` to a child, `[from child Codex session c1] finished:` with a child's result, and
 * `[from Claude session s1 · <work item title>]` between work items, `[from Claude session s1 on laptop · <work item title>]` from a paired
 * environment's session, and `[from Volant Code]` from Volant Code itself. The server writes it and the page reads it back (`parseSender`).
 */

/** How a child's result ended, as its line says it. */
export type SenderOutcome = 'finished' | 'failed' | 'stopped';

/** Who sent a message: its harness's label and session ID, and what the line adds for its kind. */
export type Sender =
  | { kind: 'parent'; harness: string; id: string }
  | { kind: 'child'; harness: string; id: string; outcome: SenderOutcome }
  | { kind: 'other'; harness: string; id: string; title: string; machine?: string }
  | { kind: 'volant' };

/** The line naming a parent to its child. */
export function parentLine(harness: string, id: string): string {
  return `[from parent ${harness} session ${id}]`;
}

/** The start of the line naming a child to its parent, which its result's outcome follows. */
export function childLine(harness: string, id: string): string {
  return `[from child ${harness} session ${id}]`;
}

/** The line naming a session of another work item, with that work item's title; with `machine`, a session of the paired environment there. */
export function otherLine(harness: string, id: string, title: string, machine?: string): string {
  // The line is one line, so a title's line breaks, Unicode's line and paragraph separators included, become spaces.
  return `[from ${harness} session ${id}${machine === undefined ? '' : ` on ${machine}`} · ${title.replace(/\s*[\r\n\u0085\u2028\u2029]+\s*/g, ' ')}]`;
}

/** The line naming Volant Code, which tells a session what became of its message to a paired environment. */
export const VOLANT_LINE = '[from Volant Code]';

const PARENT = /^\[from parent (.+?) session (\S+)\]$/;
const CHILD = /^\[from child (.+?) session (\S+)\] (finished:|failed: |stopped|)(.*)$/;
const OTHER = /^\[from (?!parent |child )(.+?) session (\S+)(?: on (\S+))? · (.*)\]$/;

/**
 * The sender a message's first line names, and the text after that line: a child's result's text, its failure's cause, or why it stopped, as
 * `body`. Null for a message without that line.
 */
export function parseSender(text: string): { sender: Sender; body: string } | null {
  const end = text.indexOf('\n');
  const first = end === -1 ? text : text.slice(0, end);
  const rest = end === -1 ? '' : text.slice(end + 1);
  const parent = PARENT.exec(first);

  if (parent !== null) {
    return { sender: { kind: 'parent', harness: parent[1]!, id: parent[2]! }, body: rest };
  }

  const child = CHILD.exec(first);

  if (child !== null) {
    const [, harness, id, word, after] = child as unknown as [string, string, string, string, string];
    const outcome: SenderOutcome = word === 'finished:' ? 'finished' : word === 'failed: ' ? 'failed' : 'stopped';
    // A finished result's text is under its line; a failure's cause and why it stopped are on it.
    const body = outcome === 'finished' ? rest : [`${word === 'stopped' ? word : ''}${after}`.trim(), rest].filter((one) => one !== '').join('\n');

    return { sender: { kind: 'child', harness, id, outcome }, body };
  }

  if (first === VOLANT_LINE) {
    return { sender: { kind: 'volant' }, body: rest };
  }

  const other = OTHER.exec(first);

  return other === null ? null : { sender: { kind: 'other', harness: other[1]!, id: other[2]!, title: other[4]!, ...(other[3] === undefined ? {} : { machine: other[3] }) }, body: rest };
}

/** A session's name on the page: the name its parent gave a child, else its harness's label and short ID, such as `Codex c1`. */
export function shownName(session: { name?: string | null; shortId: string | null; id: string }, harness: string): string {
  return session.name ?? `${harness} ${session.shortId ?? session.id}`;
}
