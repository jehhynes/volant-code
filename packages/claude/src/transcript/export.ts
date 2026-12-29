// A handoff to another harness: a Claude session's user and assistant messages, read from its transcripts as the conversation reads them,
// and its tool calls, each as one line.
import { t } from '@volant/shared/language/serverTexts';
import { toolError, toolLine, toolTarget } from '@volant/domain/conversation/handoff';
import type { CarriedEntry, CarriedTool } from '@volant/domain/conversation/handoff';
import type { SubagentEntry } from '@volant/domain/conversation/subagents';
import type { Session } from '@volant/domain/model';
import { findTranscript } from '../sessions/transcript.js';
import { TranscriptFile, TranscriptLine } from './file.js';
import { parseLine } from './transcript.js';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A line's content blocks: those of a main-thread line the model wrote or Claude Code answered with, not a subagent's, meta or made-up one. */
function mainBlocks(line: TranscriptLine): Json[] {
  const raw = line.json;
  const message = raw?.['message'];

  if (raw === null || !isObject(message) || !Array.isArray(message['content']) || raw['isSidechain'] === true || raw['isMeta'] === true || raw['isApiErrorMessage'] === true || raw['isVirtual'] === true || message['model'] === '<synthetic>') {
    return [];
  }

  return message['content'].filter(isObject);
}

/** A tool result's text: its string content, or its text blocks joined. */
function resultText(content: unknown): string {
  return typeof content === 'string'
    ? content
    : (Array.isArray(content) ? content.filter(isObject) : [])
        .filter((block) => block['type'] === 'text')
        .map((block) => String(block['text'] ?? ''))
        .join('\n');
}

/** A subagent transcript's line as a main-thread line: the same line with `isSidechain` false. */
function asMainThread(line: TranscriptLine): TranscriptLine {
  return line.json?.['isSidechain'] === true ? new TranscriptLine(JSON.stringify({ ...line.json, isSidechain: false })) : line;
}

/**
 * The entries of one transcript's lines, in order: each message Claude received from the operator, each reply, whose lines Claude Code
 * writes one per content block, joined per API message, and each tool call the model made, with the error of a result Claude Code marked as
 * one. Copies of messages sent while Claude was busy (`sent`) are left out: the line where Claude received each is kept.
 * Each entry of a subagent's transcript (`sidechain`) has its line's time.
 */
export function transcriptMessages(lines: readonly TranscriptLine[], { sidechain = false }: { sidechain?: boolean } = {}): SubagentEntry[] {
  const entries: SubagentEntry[] = [];
  const calls = new Map<string, CarriedTool>();
  let reply: string | null = null;

  // A subagent's own transcript marks every line `isSidechain`; read as its own thread, its lines are read as a main thread's.
  for (const line of sidechain ? lines.map(asMainThread) : lines) {
    const { entry, at } = parseLine(line);
    const blocks = mainBlocks(line);
    const before = entries.length;

    if (entry?.kind === 'message') {
      entries.push({ role: 'user', text: entry.text });
      reply = null;
    } else if (entry?.kind === 'reply' && saidText(line)) {
      const last = entries.at(-1);

      if (last?.role === 'assistant' && entry.messageId !== null && entry.messageId === reply) {
        last.text = `${last.text}\n\n${entry.text}`;
      } else {
        entries.push({ role: 'assistant', text: entry.text });
      }

      reply = entry.messageId;
    }

    if (line.json?.['type'] === 'assistant') {
      for (const block of blocks.filter((one) => one['type'] === 'tool_use')) {
        const call: CarriedTool = { role: 'tool', text: toolLine(String(block['name'] ?? 'Tool'), toolTarget(block['input'])) };

        entries.push(call);

        if (typeof block['id'] === 'string') {
          calls.set(block['id'], call);
        }
      }
    } else if (line.json?.['type'] === 'user') {
      for (const block of blocks.filter((one) => one['type'] === 'tool_result' && one['is_error'] === true)) {
        const call = calls.get(String(block['tool_use_id']));

        if (call !== undefined) {
          call.error = toolError(resultText(block['content']));
        }
      }
    }

    if (sidechain && at !== null) {
      for (const added of entries.slice(before)) added.at = at;
    }
  }

  return entries;
}

/** Whether an assistant line holds text: the conversation shows thinking that Claude Code displays as updates as a reply, which is not carried. */
function saidText(line: TranscriptLine): boolean {
  const content = (line.json?.['message'] as { content?: unknown } | undefined)?.content;

  return Array.isArray(content) && content.some((block: unknown) => typeof block === 'object' && block !== null && (block as Record<string, unknown>)['type'] === 'text' && String((block as Record<string, unknown>)['text'] ?? '').trim() !== '');
}

/** Every line of a transcript file, read in bounded batches that let other work run between them. */
async function readLines(path: string): Promise<TranscriptLine[]> {
  const file = new TranscriptFile(path);
  const lines: TranscriptLine[] = [];
  const cursor = file.cursor({ at: 0 }, (batch) => lines.push(...batch));

  try {
    await file.read(cursor);
  } finally {
    cursor.close();
  }

  return lines;
}

/**
 * A Claude session's messages and tool calls from the transcripts of each copy it ran as, oldest first: the IDs a `/clear` or `/resume` in its terminal
 * retired, then its current one. A retired copy whose transcript is gone is passed over; a current one gone is why not.
 */
export async function exportClaude(projectsDir: string, session: Pick<Session, 'nativeSessionId' | 'retiredIds' | 'cwd'>): Promise<CarriedEntry[] | { error: string }> {
  if (session.nativeSessionId === null) {
    return [];
  }

  const current = findTranscript(projectsDir, session.cwd, session.nativeSessionId)?.path;

  if (current === undefined) {
    return { error: t('claude.noTranscript.error', { session: session.nativeSessionId }) };
  }

  const paths = [...session.retiredIds.flatMap((id) => findTranscript(projectsDir, session.cwd, id)?.path ?? []), current];

  const messages: CarriedEntry[] = [];

  try {
    for (const path of paths) {
      messages.push(...transcriptMessages(await readLines(path)));
    }
  } catch (error) {
    return { error: t('claude.transcriptUnread.error', { why: (error as Error).message }) };
  }

  return messages;
}
