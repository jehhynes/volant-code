import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { toolError, toolLine, toolTarget } from '@volant/domain/conversation/handoff';
import type { CarriedEntry } from '@volant/domain/conversation/handoff';
import type { Ignored } from '@volant/core/shapes';

/**
 * One step of a conversation's `transcript_full.jsonl` (AG11): its index, who wrote it, its type and status, when, and its text, tool calls and
 * model where it has them. `created_at` has whole seconds.
 */
export interface Step {
  index: number;
  source: string;
  type: string;
  status: string;
  at: number;
  content: string;
  calls: Array<{ name: string; args: unknown }>;
  model: string | null;
  exitCode: number | null;
  /** A model call's tokens: new input, input read from the cache, and output; null for a step without them. */
  tokens: { input: number; cacheRead: number; output: number } | null;
}

/** The step types Volant Code reads: messages and replies for the conversation, tool results for a handoff. */
export const STEP_READ: ReadonlySet<string> = new Set(['USER_INPUT', 'PLANNER_RESPONSE', 'GENERIC', 'ERROR_MESSAGE']);

/** The step types Volant Code does not read, each with why. */
export const STEP_IGNORED: Ignored = {
  SYSTEM_MESSAGE: "Not shown in the conversation: background task results and subagent notices; a subagent's view reads its messages (subagents.ts, AG37).",
  CHECKPOINT: 'Not shown yet: a compaction.',
};

const count = (value: unknown) => (typeof value === 'number' ? value : 0);

/** A transcript line as a step; null for a line without the index, type and time every step has (an unrecognized format). */
export function parseStep(json: Record<string, unknown> | null): Step | null {
  if (json === null || typeof json['step_index'] !== 'number' || typeof json['type'] !== 'string') return null;

  const at = typeof json['created_at'] === 'string' ? Date.parse(json['created_at']) : NaN;

  if (Number.isNaN(at)) return null;

  const calls = Array.isArray(json['tool_calls'])
    ? json['tool_calls'].flatMap((call: unknown) => {
        const one = call as { name?: unknown; args?: unknown } | null;

        return typeof one?.name === 'string' ? [{ name: one.name, args: one.args }] : [];
      })
    : [];

  return {
    index: json['step_index'],
    source: typeof json['source'] === 'string' ? json['source'] : '',
    type: json['type'],
    status: typeof json['status'] === 'string' ? json['status'] : '',
    at,
    content: typeof json['content'] === 'string' ? json['content'] : '',
    calls,
    model: typeof json['model'] === 'string' ? json['model'] : null,
    exitCode: typeof json['exit_code'] === 'number' ? json['exit_code'] : null,
    tokens: typeof json['input_tokens'] === 'number' ? { input: json['input_tokens'], cacheRead: count(json['cache_read_tokens']), output: count(json['output_tokens']) } : null,
  };
}

/** The operator's words of a `USER_INPUT` step, inside its `<USER_REQUEST>` tags; the metadata after them is left out. */
export function userText(content: string): string {
  const match = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content);

  return (match === null ? content : match[1]!).trim();
}

/** A step's ID in Volant Code's conversation, unique per conversation, since the step index only grows (AG11). */
export function stepId(conversation: string, index: number): string {
  return `${conversation}:${index}`;
}

/** The longest note an error step makes. */
const NOTE_CHARS = 300;

/**
 * What a step adds to the conversation: the operator's message, a reply (an aside when it goes on to tool calls; `cut` when an interrupt
 * canceled it partway), a note of an error `agy` reported, or nothing.
 */
export function stepItem(step: Step): { kind: 'message'; text: string } | { kind: 'reply'; text: string; aside: boolean; cut?: true } | { kind: 'note'; text: string } | null {
  if (step.type === 'USER_INPUT' && step.source === 'USER_EXPLICIT') {
    const text = userText(step.content);

    return text === '' ? null : { kind: 'message', text };
  }

  if (step.type === 'PLANNER_RESPONSE' && step.content.trim() !== '') {
    return { kind: 'reply', text: step.content.trim(), aside: step.calls.length > 0, ...(step.status === 'CANCELED' ? { cut: true as const } : {}) };
  }

  if (step.type === 'ERROR_MESSAGE') {
    return { kind: 'note', text: (step.content.trim() === '' ? 'Antigravity reported an error.' : `Antigravity reported an error: ${step.content.trim()}`).slice(0, NOTE_CHARS) };
  }

  return null;
}

/** A tool call as one handoff line: its name and what it acted on, such as a command line or a path. */
export function callLine(call: { name: string; args: unknown }): string {
  const args = (typeof call.args === 'object' && call.args !== null ? call.args : {}) as Record<string, unknown>;
  const target = typeof args['CommandLine'] === 'string' ? args['CommandLine'] : toolTarget(args);

  return toolLine(call.name, target);
}

/** The conversation's messages, replies and one line per tool call, oldest first, for a handoff; a failed command carries its output as the error. */
export function carried(steps: readonly Step[]): CarriedEntry[] {
  const entries: CarriedEntry[] = [];

  for (let at = 0; at < steps.length; at++) {
    const step = steps[at]!;
    const item = stepItem(step);

    if (item?.kind === 'message') entries.push({ role: 'user', text: item.text });
    else if (item?.kind === 'reply') entries.push({ role: 'assistant', text: item.text });

    for (const [nth, call] of (step.type === 'PLANNER_RESPONSE' ? step.calls : []).entries()) {
      // Each call's result follows the step in the calls' order.
      const result = steps[at + 1 + nth];
      const failed = result?.type === 'GENERIC' && (result.status === 'ERROR' || (result.exitCode !== null && result.exitCode !== 0));

      entries.push(failed ? { role: 'tool', text: callLine(call), error: toolError(result.content) } : { role: 'tool', text: callLine(call) });
    }
  }

  return entries;
}

/** What a read of a transcript found besides its steps that this version cannot read whole: a second chunk, steps it cannot parse, a step index written twice. */
export interface TranscriptSigns {
  chunked: boolean;
  unrecognized: number;
  /** A step index written again as another type of step: another process writes the conversation (AG4). */
  split: boolean;
}

/** Whether `agy` started a second chunk of the conversation's transcript, which this version does not read (AG20). */
export function chunked(transcriptPath: string): boolean {
  return existsSync(join(dirname(transcriptPath), 'chunks', 'transcript_full', '00000001.jsonl'));
}

/** Every step of a transcript file, with what the read found; an unreadable file is an error. */
export function readSteps(transcriptPath: string): { steps: Step[]; signs: TranscriptSigns } | { error: string } {
  let text: string;

  try {
    text = readFileSync(transcriptPath, 'utf8');
  } catch (error) {
    return { error: `The Antigravity transcript could not be read: ${(error as Error).message}` };
  }

  const steps = new Map<number, Step>();
  const signs: TranscriptSigns = { chunked: chunked(transcriptPath), unrecognized: 0, split: false };

  const lines = text.split('\n');

  for (const [at, line] of lines.entries()) {
    if (line.trim() === '') continue;

    let json: Record<string, unknown> | null = null;

    try {
      json = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // Counted below.
    }

    // A last line without its line end is still being written.
    if (json === null && at === lines.length - 1) continue;

    const step = parseStep(json);

    if (step === null) {
      signs.unrecognized++;
      continue;
    }

    const known = steps.get(step.index);

    // A step written again as its status moves keeps its type; another type at the same index is a second writer's.
    if (known !== undefined && known.type !== step.type) signs.split = true;
    steps.set(step.index, step);
  }

  return { steps: [...steps.values()].sort((a, b) => a.index - b.index), signs };
}
