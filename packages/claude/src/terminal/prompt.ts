import { t } from '@volant/shared/language/serverTexts';
import { createHash } from 'node:crypto';
import headless from '@xterm/headless';
import type { PromptKey } from '@volant/domain/contract/conversation';
import type { ScreenPrompt } from '@volant/shared/routes/sessionRoutes';
import { menuCursor, menuLines } from './input.js';

const RULE = /^\s*[─━]{10,}/;
const OPTION = /^\s*(❯\s*)?(\d)\.\s+(.*?)\s*$/;
/** An option as Claude Code draws it without `TERM`, its cursor ">", read only on a screen `menuCursor` takes for a menu. */
const ASCII_OPTION = /^\s*([❯>]\s*)?(\d)\.\s+(.*?)\s*$/;
const TABS = /^\s*←.*→\s*$/;

/** An unnumbered option under the cursor, as a start prompt draws it: indent, cursor, the label. */
const CURSOR = /^(\s*)[❯>](\s+)(\S.*?)\s*$/;

/**
 * Reads the prompt on the visible screen's rows, or null when none is shown: no numbered option 1, or none with the cursor and no "Esc to
 * cancel" or "Enter to …" line; and no start prompt either.
 */
export function readPrompt(rows: readonly string[]): ScreenPrompt | null {
  return readMenu(rows)?.prompt ?? null;
}

/**
 * How a key the prompt offers answers the prompt on the screen's rows: the `keys` to write, an option's digit, Escape or →, or for an unnumbered
 * option the arrows that move the cursor to it; `confirm` says Enter must follow once the screen shows the cursor there.
 */
export function promptInput(rows: readonly string[], key: PromptKey): { keys: string[]; confirm: boolean } {
  const menu = readMenu(rows);

  if (menu === null || menu.numbered || key === 'escape' || key === 'next') {
    return { keys: [promptKeyData(key)], confirm: false };
  }

  const from = menu.prompt.options.findIndex((option) => option.selected);
  const to = menu.prompt.options.findIndex((option) => option.key === key);

  return { keys: Array<string>(Math.abs(to - from)).fill(to > from ? '\u001b[B' : '\u001b[A'), confirm: true };
}

/** A tool permission dialog on the screen, as the permission tracker reads it: which tool it asks for, who asks, and its text. */
export interface PermissionDialog {
  /** The tool its header names, such as `Bash`, `PowerShell`, `Write` or `Read`, or `mcp` for any MCP tool. */
  tool: string;
  /** The agent type of a subagent's dialog ("· from the general-purpose agent"); null for the main thread's. */
  agentType: string | null;
  /** The dialog's lines under its header, which show the input. */
  text: string;
  /** The row of the rule above its header. */
  top: number;
}

/** The headers of Claude Code's permission dialogs (2.1.346, and 2.1.348 for PowerShell, Overwrite, Edit notebook and Read), by the tool each asks for. */
const DIALOG_HEADERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Bash command\b/, 'Bash'],
  [/^PowerShell command\b/, 'PowerShell'],
  [/^Create file\b/, 'Write'],
  [/^Overwrite file\b/, 'Write'],
  [/^Edit file\b/, 'Edit'],
  [/^Edit notebook\b/, 'NotebookEdit'],
  [/^Read file\b/, 'Read'],
  [/^Fetch\b/, 'WebFetch'],
  [/^Tool use\b/, 'mcp'],
  // ExitPlanMode draws its plan under "Ready to code?" and its options under a rule of their own.
  [/^Would you like to proceed\?/, 'ExitPlanMode'],
];

/** The permission dialog the screen's rows show, or null when they show none or a menu of another kind. */
export function readDialog(rows: readonly string[]): PermissionDialog | null {
  const menu = readMenu(rows);
  const header = menu === null || !menu.numbered ? '' : (menu.prompt.lines[0]?.trim() ?? '');
  const tool = DIALOG_HEADERS.find(([pattern]) => pattern.test(header))?.[1];

  return tool === undefined ? null : { tool, agentType: /·\s+from the (.+?) agent\b/.exec(header)?.[1] ?? null, text: menu!.prompt.lines.slice(1).join('\n'), top: menu!.start - 1 };
}

/** Whether two reads show the same prompt, wherever its cursor is. */
export function samePrompt(one: ScreenPrompt, other: ScreenPrompt): boolean {
  const uncursored = (prompt: ScreenPrompt) => JSON.stringify([prompt.lines.map((line) => line.replace(/^(\s*)[❯>](?=\s)/, '$1 ')), prompt.options.map((option) => [option.key, option.label]), prompt.next]);

  return uncursored(one) === uncursored(other);
}

function readMenu(rows: readonly string[]): { prompt: ScreenPrompt; numbered: boolean; start: number } | null {
  const lines = menuLines(rows);

  while (lines.length > 0 && lines.at(-1)!.trim() === '') {
    lines.pop();
  }

  const startPrompt = readStartPrompt(lines);

  if (startPrompt !== null) {
    return startPrompt;
  }

  let first = -1;
  const option = menuCursor(lines) ? ASCII_OPTION : OPTION;

  for (let index = lines.length - 1; index >= 0 && first === -1; index--) {
    first = option.exec(lines[index]!)?.[2] === '1' ? index : -1;
  }

  // A menu has the cursor on one of its options, or says how to answer it, as the input guard reads a menu (screenState.menu).
  if (first === -1 || !(menuCursor(lines.slice(first)) || lines.slice(first).some((line) => /Esc to (cancel|exit|go back)|Enter to (confirm|select)/i.test(line)))) {
    return null;
  }

  let start = first;

  while (start > 0 && !RULE.test(lines[start - 1]!)) {
    start--;
  }

  const shown = lines.slice(start).map((line) => line.trimEnd());
  const options: ScreenPrompt['options'] = [];
  let expected = 1;

  for (const line of lines.slice(first)) {
    const match = option.exec(line);

    if (match === null || Number(match[2]) !== expected) {
      continue;
    }

    expected++;

    if (!/^(\[.\]\s*)?Type something\.?$/i.test(match[3]!)) {
      options.push({ key: match[2]!, label: match[3]!, selected: match[1] !== undefined });
    }
  }

  return { prompt: { id: promptId(shown), lines: shown, options, next: shown.some((line) => TABS.test(line)) }, numbered: true, start };
}

/**
 * A start prompt, such as folder trust: the cursor's line and the lines beside it indented to its label, one option each,
 * above an "Enter to confirm" line.
 */
function readStartPrompt(lines: readonly string[]): { prompt: ScreenPrompt; numbered: boolean; start: number } | null {
  let confirm = lines.length - 1;

  while (confirm >= 0 && !/Enter to confirm/i.test(lines[confirm]!)) {
    confirm--;
  }

  // A start prompt is drawn below the last rule; an "Enter to confirm" above it is the transcript's, as in a prompt the operator sent.
  if (lines.slice(confirm + 1).some((line) => RULE.test(line))) {
    return null;
  }

  let cursor = -1;

  for (let index = confirm - 1; index >= 0 && cursor === -1; index--) {
    cursor = CURSOR.test(lines[index]!) ? index : -1;
  }

  const [, indent, gap, label] = cursor === -1 ? [] : CURSOR.exec(lines[cursor]!)!;

  // A numbered menu is read by its numbers, even with a numbered list in the text above it.
  if (cursor === -1 || /^\d\.\s/.test(label!)) {
    return null;
  }

  const sibling = new RegExp(`^ {${indent!.length + 1 + gap!.length}}(\\S.*?)\\s*$`);
  let top = cursor;
  let bottom = cursor;

  while (top > 0 && sibling.test(lines[top - 1]!)) {
    top--;
  }

  while (bottom + 1 < confirm && sibling.test(lines[bottom + 1]!)) {
    bottom++;
  }

  if (top === bottom) {
    return null;
  }

  let start = top;

  while (start > 0 && !RULE.test(lines[start - 1]!)) {
    start--;
  }

  const shown = lines.slice(start).map((line) => line.trimEnd());
  const options = lines.slice(top, bottom + 1).map((line, index) => ({
    key: String(index + 1),
    label: (top + index === cursor ? label : sibling.exec(line)![1])!,
    selected: top + index === cursor,
  }));

  return { prompt: { id: promptId(shown), lines: shown, options, next: false }, numbered: false, start };
}

function promptId(lines: readonly string[]): string {
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
}

/** The visible screen's rows of a holder snapshot, as plain text. */
export async function screenRows(snapshot: { data: string; cols: number; rows: number }): Promise<string[]> {
  const term = new headless.Terminal({ cols: snapshot.cols, rows: snapshot.rows, scrollback: snapshot.rows, allowProposedApi: true });

  try {
    await new Promise<void>((resolve) => term.write(snapshot.data, resolve));

    const buffer = term.buffer.active;
    const rows: string[] = [];

    for (let row = buffer.baseY; row < buffer.baseY + snapshot.rows; row++) {
      rows.push((buffer.getLine(row) as unknown as { translateToString(trim: boolean): string } | undefined)?.translateToString(true) ?? '');
    }

    return rows;
  } finally {
    term.dispose();
  }
}

/** The bytes a prompt key writes: the digit, Escape, or the right arrow. */
export function promptKeyData(key: PromptKey): string {
  return key === 'escape' ? '\u001b' : key === 'next' ? '\u001b[C' : key;
}

/** What an option of a permission dialog does, as the page's card offers it; `left-out` options change the session's mode or are unmeasured. */
export type DialogOptionKind = 'allow-once' | 'allow-always' | 'deny' | 'deny-field' | 'left-out';

/** An option of a permission dialog, with the card's label for one the card offers. */
export interface DialogOption {
  key: string;
  kind: DialogOptionKind;
  /** The screen's label. */
  shown: string;
  /** The card's label; empty for one left out. */
  label: string;
  selected: boolean;
}

/** A permission dialog as the card reads it: its options when every one is known, its countdown, and an identity a cursor or a ticking clock does not change. */
export interface ReadDialog extends PermissionDialog {
  /** Null when an option is one the classifier does not know: then no option is offered. */
  options: DialogOption[] | null;
  /** Whether Tab opens a field for the words of the option under the cursor ("tab to amend"). */
  amend: boolean;
  /** When Claude blocks the request itself, by its countdown; null when it shows none. */
  expires: number | null;
  identity: string;
  /** The dialog's lines, from the rule above its header. */
  lines: string[];
}

const COUNTDOWN = /block this request in (\d+):(\d\d)/i;

/** Each option the classifier knows (Claude Code 2.1.346), by its screen label: its kind and the card's label. */
function optionOf(shown: string): { kind: DialogOptionKind; label: string } | null {
  const rule = /^Yes, and don[’']t ask again for: (.+)$/.exec(shown);
  const host = /^Yes, and don[’']t ask again for (\S+)$/.exec(shown);

  if (shown === 'Yes') return { kind: 'allow-once', label: t('harness.allowOnce.label') };
  if (rule !== null) return { kind: 'allow-always', label: t('claude.allowRule.label', { rule: rule[1]! }) };
  if (/^Yes, and don[’']t ask again for this tool in this project$/.test(shown)) return { kind: 'allow-always', label: t('claude.allowTool.label') };
  if (host !== null) return { kind: 'allow-always', label: t('claude.allowFetch.label', { host: host[1]! }) };
  // Where Claude keeps the folder is not measured, and the others change the session's mode.
  if (/^Yes, and always allow access to .+ from this project$/.test(shown) || /^Yes, allow reading from .+ during this session$/.test(shown) || /^Yes, and switch to (auto mode|accept edits)\b/.test(shown)) return { kind: 'left-out', label: '' };
  if (shown === 'No') return { kind: 'deny', label: t('harness.deny.label') };
  if (shown === 'No, and tell Claude what to do differently') return { kind: 'deny-field', label: t('harness.deny.label') };

  return null;
}

/** Whether a line of a dialog is one of its footer's hints, not an option's text. */
const FOOTER = /esc to cancel|tab to amend|ctrl\+/i;

/** The lines under each option that are not another option, its footer or blank: an option whose label wraps has some. */
function continuations(lines: readonly string[], key: string): string[] {
  // The option's own row is the last with its digit: a numbered list in the call above comes first.
  const at = lines.map((line) => optionKey(line)).lastIndexOf(key);
  const below: string[] = [];

  for (const line of at === -1 ? [] : lines.slice(at + 1)) {
    if (line.trim() === '' || optionKey(line) !== null || FOOTER.test(line)) break;
    below.push(line.trim());
  }

  return below;
}

function optionKey(line: string): string | null {
  return /^\s*(?:[❯>]\s*)?(\d)\.\s/.exec(line)?.[1] ?? null;
}

/**
 * An option's decision ID for the card: its digit with what it does, whether it takes words, and the dialog as the card showed it, cursor
 * included, so a stale card's ID never names an option the digit now shows differently, nor a dialog whose cursor moved.
 */
export function decisionIdOf(option: Pick<DialogOption, 'key' | 'kind' | 'label'>, dialog: Pick<ReadDialog, 'amend' | 'identity'>): string {
  return `${option.key}:${promptId([option.kind, option.label, String(option.kind === 'deny-field' || (option.kind === 'deny' && dialog.amend)), dialog.identity]).slice(0, 12)}`;
}

/** The permission dialog the rows show, classified for the card, or null when they show none. */
export function readPermissionDialog(rows: readonly string[], now: number): ReadDialog | null {
  const dialog = readDialog(rows);
  const menu = dialog === null ? null : readMenu(rows);

  if (dialog === null || menu === null) {
    return null;
  }

  const lines = menu.prompt.lines;
  const options = menu.prompt.options.map((option) => {
    const known = optionOf(option.label);

    // A label that wraps is not read whole, so its rule could be broader than the card would say; an option the card leaves out has none to say.
    return known === null || (known.kind !== 'left-out' && continuations(lines, option.key).length > 0) ? null : { key: option.key, kind: known.kind, shown: option.label, label: known.label, selected: option.selected };
  });
  const countdown = lines.map((line) => COUNTDOWN.exec(line)).find((match) => match !== null);
  // The countdown's clock does not make it another dialog; the cursor does, as keys go by where it is.
  const identity = promptId(lines.map((line) => line.replace(COUNTDOWN, 'block this request in -')));

  return {
    ...dialog,
    options: options.length === 0 || options.some((option) => option === null) ? null : (options as DialogOption[]),
    amend: lines.some((line) => /\btab to amend\b/i.test(line)),
    expires: countdown == null ? null : now + (Number(countdown[1]) * 60 + Number(countdown[2])) * 1000,
    identity,
    lines,
  };
}

/** The fixed words a Deny with an empty field sends. */
export const EMPTY_DENY = 'The operator denied this in Volant Code.';

/** The words field's placeholder, which Claude shows in a No's label until words are typed. */
const PLACEHOLDER = 'and tell Claude what to do differently';

/** One key or text to write, and how the screen shows it took. */
export interface DialogStep {
  data: string;
  took(rows: readonly string[]): boolean | 'ambiguous';
}

/**
 * The steps that answer a dialog with one of its options, each checked on the screen before the next (design §6.2), while `same` says the dialog
 * is still the request's. An allow presses the option's digit and took once the dialog left. A Deny moves the cursor to the option, opens its words
 * field (Tab on a plain No), pastes the words, checks the field holds exactly them, and presses Enter, which took once the dialog left. The
 * tracker confirms the answer only once the dialog stays gone (`TerminalPermissions.refresh`).
 */
export function dialogSteps(dialog: ReadDialog, option: DialogOption, words: string, same: (dialog: ReadDialog) => boolean): DialogStep[] {
  const read = (rows: readonly string[]) => {
    const now = readPermissionDialog(rows, 0);

    return now !== null && same(now) ? now : null;
  };
  const left: DialogStep['took'] = (rows) => read(rows) === null;
  // The option under the cursor, as the screen draws it now: only the one to answer, with its own label or, once its field opened, a No.
  const selected = (rows: readonly string[]) => (read(rows) === null ? null : (readPrompt(rows)?.options.find((one) => one.selected) ?? null));
  const labeled = (dialog.options ?? []).filter((one) => one.shown === option.shown).length > 1;

  // A No with no field to open takes no words.
  if (option.kind === 'allow-once' || option.kind === 'allow-always' || (option.kind === 'deny' && !dialog.amend)) {
    return [{ data: option.key, took: left }];
  }

  const steps: DialogStep[] = [];
  const from = (dialog.options ?? []).findIndex((one) => one.selected);
  const to = (dialog.options ?? []).findIndex((one) => one.key === option.key);

  if (from !== to) {
    steps.push({
      data: (to > from ? '\u001b[B' : '\u001b[A').repeat(Math.abs(to - from)),
      took: (rows) => {
        if (labeled) return 'ambiguous';
        const now = selected(rows);

        return now?.key === option.key && now.label === option.shown;
      },
    });
  }

  if (option.kind === 'deny') {
    // Tab turns "No" into "No, and tell Claude what to do differently", its empty words field.
    steps.push({ data: '\t', took: (rows) => { const now = selected(rows); return now?.key === option.key && fieldValue(rows, option.key) === ''; } });
  }

  const text = words.replace(/\s*\r?\n\s*/g, ' ').trim() || EMPTY_DENY;
  const bare = (value: string) => value.replace(/\s+/g, '');

  steps.push({ data: `\u001b[200~${text}\u001b[201~`, took: (rows) => selected(rows)?.key === option.key && bare(fieldValue(rows, option.key) ?? '') === bare(text) });
  steps.push({ data: '\r', took: left });

  return steps;
}

/**
 * The words in an option's field: what follows "No, " on its line and the lines it wraps onto; empty while the field shows its placeholder; null
 * when the option is not an open field.
 */
function fieldValue(rows: readonly string[], key: string): string | null {
  const lines = readMenu(rows)?.prompt.lines ?? [];
  const line = lines.filter((one) => optionKey(one) === key).at(-1);
  const head = line === undefined ? null : /^\s*(?:[❯>]\s*)?\d\.\s+No, (.*)$/.exec(line.trimEnd());

  if (head == null) return null;
  const value = [head[1]!, ...continuations(lines, key)].join(' ').trim();

  return value === PLACEHOLDER ? '' : value;
}
