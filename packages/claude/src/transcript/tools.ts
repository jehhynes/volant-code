// A Claude tool call as the conversation counts and labels it, for the turn row's running calls and a turn's chapters.
import { isStageReport, isVolantCommand, toolLabel } from '@volant/domain/conversation/tools';
import type { RecordCall } from '@volant/domain/contract/conversation';
import { TranscriptFile } from './file.js';
import { parseLine } from './transcript.js';

type Json = Record<string, unknown>;

/** Code Mode's wrappers: a `REPL` script dispatches the real calls, which Claude Code records as calls of their own, and `Poll` collects them. */
const WRAPPERS = new Set(['REPL', 'Poll']);
/** The input fields that say what a call acts on, in the order they are looked for; the hook writer keeps only these of a running call's input. */
export const TARGETS = ['command', 'file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'description', 'skill'];
const PATHS = new Set(['file_path', 'notebook_path', 'path']);

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A call's label: its name and the first of `TARGETS` its input holds as text, such as `Bash: npm test`. */
export function claudeLabel(name: string, input: unknown): string {
  const fields = isObject(input) ? input : {};
  const key = TARGETS.find((one) => typeof fields[one] === 'string' && (fields[one] as string).trim() !== '');

  return toolLabel(name, key === undefined ? '' : (fields[key] as string), key !== undefined && PATHS.has(key));
}

/** The label of each call a main-thread transcript line makes, by its `tool_use` ID, a Code Mode wrapper's included. */
export function callLabels(raw: Json | null): Array<[string, string]> {
  const message = raw?.['type'] === 'assistant' && raw['isSidechain'] !== true && isObject(raw['message']) ? raw['message'] : null;
  const blocks = Array.isArray(message?.['content']) ? message['content'].filter(isObject) : [];

  return blocks.flatMap((block): Array<[string, string]> => (block['type'] === 'tool_use' && typeof block['id'] === 'string' && typeof block['name'] === 'string' ? [[block['id'], claudeLabel(block['name'], block['input'])]] : []));
}

/** Whether a call counts as one of the turn's tool calls: not a Code Mode wrapper, and not one of Volant Code's own report or session commands. */
export function countsAsCall(name: string, input: unknown): boolean {
  const command = isObject(input) ? input['command'] : undefined;

  return !WRAPPERS.has(name) && !(typeof command === 'string' && isVolantCommand(command));
}

/** A call a transcript line records: its tool name and input, and whether it is a `stage` report. */
export interface LineCall {
  name: string;
  input: unknown;
  stage: boolean;
}

/**
 * The calls a transcript line records that count (`countsAsCall`), and `stage` reports: the `tool_use` blocks of a main-thread assistant line,
 * the model's own or one Claude Code wrote for a call a Code Mode script dispatched (`isVirtual`, written when the call finished); none for a
 * subagent's line (`isSidechain`) or any other line, such as an `api-request-blob` that repeats earlier blocks.
 */
export function lineCalls(raw: Json | null): LineCall[] {
  const message = raw !== null && isObject(raw['message']) ? raw['message'] : null;

  if (raw === null || raw['type'] !== 'assistant' || raw['isSidechain'] === true || message === null || !Array.isArray(message['content'])) {
    return [];
  }

  return message['content'].flatMap((block: unknown) => {
    if (!isObject(block) || block['type'] !== 'tool_use' || typeof block['name'] !== 'string') return [];
    const command = isObject(block['input']) ? block['input']['command'] : undefined;
    const stage = typeof command === 'string' && isStageReport(command);
    const call = { name: block['name'], input: block['input'] };

    return [...(countsAsCall(call.name, call.input) ? [{ ...call, stage: false }] : []), ...(stage ? [{ ...call, stage }] : [])];
  });
}

/**
 * The calls of the transcript at `path` in line order, each after the message or reply line before it; a call before any is left out. A
 * transcript that cannot be opened for now throws.
 */
export async function recordCalls(path: string): Promise<RecordCall[]> {
  const file = new TranscriptFile(path);
  const calls: RecordCall[] = [];
  let after: string | null = null;
  const cursor = file.cursor({ at: 0 }, (lines) => {
    for (const line of lines) {
      const { entry, at } = parseLine(line);

      if ((entry?.kind === 'message' || entry?.kind === 'reply') && entry.uuid !== null) after = entry.uuid;
      if (after === null) continue;
      for (const call of lineCalls(line.json)) calls.push({ after, at: at ?? 0, label: claudeLabel(call.name, call.input), ...(call.stage ? { stage: true as const } : {}) });
    }
  });

  try {
    await file.read(cursor, { strict: true });
  } finally {
    cursor.close();
  }

  return calls;
}
