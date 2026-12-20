// A tool call as the page shows it: one line naming the tool and what it acts on, for the turn row's running calls and a chapter's call list.
// Each harness picks the target from its own input shape; this module formats it the same way for all.

import { redactCredentials } from '../reports/credential.js';

/** The most characters of a call's target a label shows, enough to fill the page's one line; a path keeps its end, with the file's name. */
export const LABEL_CHARS = 120;

/**
 * A call's label: `name: target`, the target's first line with no report credential, cut at `LABEL_CHARS`, a path by its end so its file's
 * name shows; the name alone without a target. Redacted before the cut, so no part of a credential stays at either end.
 */
export function toolLabel(name: string, target: string, path = false): string {
  const value = redactCredentials(target.trim().split(/\r?\n/)[0]!.trim());
  const short = value.length <= LABEL_CHARS ? value : path ? `…${value.slice(-(LABEL_CHARS - 1))}` : `${value.slice(0, LABEL_CHARS - 1)}…`;

  return short === '' ? name : `${name}: ${short}`;
}

/** What the turn row shows for the calls running now, oldest first: the newest one's label, and how many others run; null for none. */
export function runningLabel(labels: readonly string[]): string | null {
  const newest = labels.at(-1);

  return newest === undefined ? null : labels.length === 1 ? newest : `${newest} and ${labels.length - 1} more`;
}

/**
 * Whether a command line is one of Volant Code's own report or session commands, as the session contract writes them
 * (`<node> "<Volant Code folder>/server.js" report|session <command> …`), which the conversation does not count as a tool call: a `stage`
 * report shows as its own line.
 */
export function isVolantCommand(command: string): boolean {
  return /(^|[\s"'/\\])server\.js["']?\s+(report|session)\s+[a-z][a-z-]*\s/.test(command.trim());
}

/** Whether a command line is a `stage` report (`isVolantCommand`), which heads the turn's next chapter. */
export function isStageReport(command: string): boolean {
  return /(^|[\s"'/\\])server\.js["']?\s+report\s+stage\s/.test(command.trim());
}
