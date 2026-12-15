import { createHash } from 'node:crypto';
import type { PromptKey } from '@volant/domain/contract/conversation';
import type { ScreenPrompt } from '@volant/shared/routes/sessionRoutes';

/**
 * A prompt `agy` shows that waits on the operator, read from its visible rows (`agy` 1.5.31, AG8, AG19, AG26): a command's permission prompt, a
 * question menu (`ask_question`), or a subagent's approval panel.
 */
export interface AgyPrompt {
  kind: 'permission' | 'question' | 'subagent';
  /** The prompt as drawn, from its first row below the rule over it to its footer hint. */
  lines: string[];
  /** Its numbered options, each label joined with the rows it wraps onto; none on a subagent's panel. */
  options: Array<{ key: string; label: string; selected: boolean }>;
  /** The command a permission prompt or a panel names, or a question's text. */
  call: string;
  /** The "Reason: …" a risk-reviewed prompt shows above the command (AG18); null without. */
  why: string | null;
  /** The subagent and the tool its panel names; null on other prompts. */
  agent: string | null;
  tool: string | null;
  /** The same for two reads of one prompt, wherever its cursor is. */
  identity: string;
}

const RULE = /^\s*[─━]{20,}/;
const OPTION = /^\s*(>\s*)?(\d+)\.\s+(.*)$/;
const FOOTER = /Navigate ·|ctrl\+k approve/;
const PANEL = /^\s*(?:┃\s*)?(\S+) needs approval for (\S+)\s*$/;

const hash = (parts: readonly unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
/** A row without the panel's left bar and the spacing around it. */
const bare = (row: string) => row.replace(/^\s*┃/, '').trim();

/** The last row at or after `from` that `pattern` matches, else -1. */
function lastIndex(rows: readonly string[], pattern: RegExp, from = 0): number {
  for (let at = rows.length - 1; at >= from; at--) if (pattern.test(rows[at]!)) return at;
  return -1;
}

/** The numbered options between `from` and `to`, an option's label taking the rows it wraps onto. */
function optionsOf(rows: readonly string[], from: number, to: number): AgyPrompt['options'] {
  const options: AgyPrompt['options'] = [];

  for (const row of rows.slice(from, to)) {
    const match = OPTION.exec(row);

    if (match !== null) options.push({ key: match[2]!, label: match[3]!.trim(), selected: match[1] !== undefined });
    else if (row.trim() !== '' && options.length > 0) options.at(-1)!.label += ` ${row.trim()}`;
  }

  return options;
}

/** The prompt the visible rows show, or null when they show none. */
export function readPrompt(screen: readonly string[]): AgyPrompt | null {
  const rows = screen.map((row) => row.trimEnd());
  const panel = lastIndex(rows, PANEL);

  if (panel !== -1) {
    const end = rows.findIndex((row, at) => at > panel && /ctrl\+k approve/.test(row));

    if (end !== -1) {
      const [, agent, tool] = PANEL.exec(rows[panel]!)!;
      const body = rows.slice(panel + 1, end).map(bare).filter((row) => row !== '' && !RULE.test(row)).join(' ');
      const call = /^●\s*\S+?\((.*)\)$/.exec(body)?.[1] ?? body;

      return { kind: 'subagent', lines: rows.slice(panel, end + 1), options: [], call, why: null, agent: agent!, tool: tool!, identity: hash(['subagent', agent, tool, call]) };
    }
  }

  const asks = lastIndex(rows, /^Requesting permission for:/);
  const question = lastIndex(rows, /^Question \d+\/\d+:/);
  const header = Math.max(asks, question);

  if (header === -1) return null;

  let top = header;

  while (top > 0 && !RULE.test(rows[top - 1]!)) top--;
  while (top < header && rows[top]!.trim() === '') top++;

  const footer = rows.findIndex((row, at) => at > header && FOOTER.test(row));
  const end = footer === -1 ? lastIndex(rows, /\S/) : footer;
  const lines = rows.slice(top, end + 1);

  if (header === question) {
    const options = optionsOf(rows, header + 1, end);
    const call = rows[header]!.replace(/^Question \d+\/\d+:\s*/, '');

    return { kind: 'question', lines, options, call, why: null, agent: null, tool: null, identity: hash(['question', rows[header], options.map((one) => [one.key, one.label])]) };
  }

  const run = rows.findIndex((row, at) => at > header && /^Run this command\?/.test(row));
  const call = rows.slice(header + 1, run === -1 ? end : run).map((row) => row.trim()).filter((row) => row !== '').join(' ');
  const reason = rows.slice(top, header).map((row) => row.trim()).filter((row) => row !== '');
  const why = /^Reason:/.test(reason[0] ?? '') ? reason.join(' ').replace(/^Reason:\s*/, '') : null;
  const options = optionsOf(rows, run === -1 ? header + 1 : run + 1, end);

  return { kind: 'permission', lines, options, call, why, agent: null, tool: null, identity: hash(['permission', why, call, options.map((one) => [one.key, one.label])]) };
}

/** A question as the page's prompt card shows it: its options but Write-in, which needs typed words. */
export function screenPrompt(prompt: AgyPrompt): ScreenPrompt {
  return { id: prompt.identity, lines: prompt.lines, options: prompt.options.filter((one) => !/^Write-in/.test(one.label)), next: false };
}

/** The key that answers a prompt: an option's digit, which `agy` takes alone with no Enter, or Esc, which skips a question. */
export function promptKeys(_rows: readonly string[], key: PromptKey): { keys: string[]; confirm: boolean } {
  return { keys: [key === 'escape' ? '\u001b' : key], confirm: false };
}
