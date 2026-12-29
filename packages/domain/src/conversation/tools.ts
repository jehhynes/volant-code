// A tool call as the page shows it: one line naming the tool and what it acts on, for the turn row's running calls and a chapter's call list.
// Each harness picks the target from its own input shape; this module formats it the same way for all.

import { t } from '@volant/shared/language/serverTexts';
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

  return newest === undefined ? null : labels.length === 1 ? newest : t('conversation.tools.running.status', { tool: newest, more: labels.length - 1 });
}

/** A pattern for one word of a command line, quoted or not: a file matching `name`, in any folder. */
function word(name: string): string {
  return String.raw`(?:"(?:[^"]*[/\\])?${name}"|'(?:[^']*[/\\])?${name}'|(?:[^\s"';&|(){}]*[/\\])?${name})`;
}

/** How the session contract starts each of Volant Code's report and session commands: `<node> "<Volant Code folder>/server.js"`. */
const SERVER = String.raw`${word(String.raw`node(?:\.exe)?`)}\s+${word(String.raw`server\.js`)}\s+`;
const VOLANT = new RegExp(String.raw`^${SERVER}(?:report|session)\s+[a-z][a-z-]*\s`);
/** Where a command starts, also after a line break or a shell's opening quote; matched from there only, so a long argument takes no longer than its length. */
const STAGE = new RegExp(String.raw`(?:^|[\n;&|({]|\s-(?:lc|c|Command)\s+["'])[ \t]*${SERVER}report\s+stage\s`);
/** A shell that runs one quoted command, as Codex records it: `/bin/bash -lc '…'`, `pwsh -Command "…"`. */
const WRAPPED = new RegExp(String.raw`^${word(String.raw`(?:bash|zsh|sh|pwsh|powershell)(?:\.exe)?`)}\s+(?:-lc|-c|-Command)\s+(?:"((?:\\[\s\S]|[^"\\])*)"|'([^']*)')$`);

/** A command line without the shell that runs it in quotes. */
function unwrapped(command: string): string {
  const line = command.trim();
  const [, double, single] = WRAPPED.exec(line) ?? [];

  return double?.replace(/\\(["\\$`])/g, '$1') ?? single ?? line;
}

/** The commands of a command line, split at `&&`, `||`, `;`, `|`, `&` and line breaks outside quotes, but not at the `&` of a redirection such as `2>&1`. */
function commandsIn(line: string): string[] {
  return (line.match(/(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[<>]&|&(?=>)|[^&|;\n"'\\]|["'])+/g) ?? []).map((one) => one.trim()).filter((one) => one !== '');
}

/**
 * Whether a command line only runs Volant Code's own report or session commands, in a folder it may change to first, which the conversation does
 * not count as a tool call: a `stage` report shows as its own line. One that also does something else is a call like any other.
 */
export function isVolantCommand(command: string): boolean {
  const commands = commandsIn(unwrapped(command));

  return commands.some((one) => VOLANT.test(`${one} `)) && commands.every((one) => VOLANT.test(`${one} `) || /^cd\s/.test(one));
}

/**
 * Whether a command line makes a `stage` report, alone or with other commands, which heads the turn's next chapter. Found anywhere in it, since a
 * script written before the report may hold quotes that `commandsIn` cannot pair.
 */
export function isStageReport(command: string): boolean {
  return STAGE.test(unwrapped(command));
}
