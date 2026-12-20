// A Claude tool call as the conversation counts and labels it, for the turn row's running calls and a turn's chapters.
import { isVolantCommand, toolLabel } from '@volant/domain/conversation/tools';

type Json = Record<string, unknown>;

/** Code Mode's wrappers: a `REPL` script dispatches the real calls, which Claude Code records as calls of their own, and `Poll` collects them. */
const WRAPPERS = new Set(['REPL', 'Poll']);
/** The input fields that say what a call acts on, in the order they are looked for. */
const TARGETS = ['command', 'file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'description', 'skill'];
const PATHS = new Set(['file_path', 'notebook_path', 'path']);

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A call's label: its name and the first of `TARGETS` its input holds as text, such as `Bash: npm test`. */
export function claudeLabel(name: string, input: unknown): string {
  const fields = isObject(input) ? input : {};
  const key = TARGETS.find((one) => typeof fields[one] === 'string' && (fields[one] as string).trim() !== '');

  return toolLabel(name, key === undefined ? '' : (fields[key] as string), key !== undefined && PATHS.has(key));
}

/** Whether a call counts as one of the turn's tool calls: not a Code Mode wrapper, and not one of Volant Code's own report or session commands. */
export function countsAsCall(name: string, input: unknown): boolean {
  const command = isObject(input) ? input['command'] : undefined;

  return !WRAPPERS.has(name) && !(typeof command === 'string' && isVolantCommand(command));
}
