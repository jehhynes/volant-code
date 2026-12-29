// A session's Antigravity subagents (AG37): listed from the `invoke_subagent` calls in its conversation's transcript, each paired with the
// "Created the following subagent" step that names the subagent's own conversation, and read from that conversation's transcript.
import { t } from '@volant/shared/language/serverTexts';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { TranscriptFile } from '@volant/core/transcript/jsonlFile';
import type { TranscriptCursor } from '@volant/core/transcript/jsonlFile';
import { toolError } from '@volant/domain/conversation/handoff';
import { isSubagentId } from '@volant/domain/conversation/subagents';
import type { Subagent, SubagentEntry, SubagentRead } from '@volant/domain/conversation/subagents';
import type { Session } from '@volant/domain/model';
import { callLine, parseStep, stepItem } from './steps.js';
import type { Step } from './steps.js';

/** How long a transcript's index is kept after its last read. */
export const INDEX_IDLE_MS = 10 * 60_000;

/** A subagent as its parent's transcript names it: the call that asked for it and the step that made it. */
interface Made {
  id: string;
  role: string;
  typeName: string | null;
  prompt: string;
  at: number;
}

/** A `SYSTEM_MESSAGE` step's sender and text, as `agy` writes a message between conversations; null for any other step or the system's own. */
export function sentMessage(step: Step): { sender: string; text: string } | null {
  if (step.type !== 'SYSTEM_MESSAGE') return null;

  const match = /\bsender=(\S+) priority=\S+ content=([\s\S]*?)\n?<\/SYSTEM_MESSAGE>/.exec(step.content);

  return match === null || match[1] === 'system' ? null : { sender: match[1]!, text: match[2]!.trim() };
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** One transcript read incrementally: the subagents it made, in order, who sent it messages, and its last step. */
class TranscriptIndex {
  readonly #file: TranscriptFile;
  readonly #cursor: TranscriptCursor;
  /** Steps by index; a step written again as its status moves replaces the earlier copy. */
  #steps = new Map<number, Step>();
  /** The read in flight, which a read that comes meanwhile waits for before it reads what was appended since. */
  #reading: Promise<void> = Promise.resolve();
  #idle: ReturnType<typeof setTimeout> | null = null;
  /** Made with the index and again when the file was replaced, so a reader of its entries knows to start over. */
  identity = randomUUID();

  constructor(
    path: string,
    private readonly evict: () => void,
  ) {
    this.#file = new TranscriptFile(path);
    this.#cursor = this.#file.cursor({ at: 0 }, (lines, restarted) => {
      // A replaced file starts the index again: what came from the old file is dropped.
      if (restarted) {
        this.#steps = new Map();
        this.identity = randomUUID();
      }

      for (const line of lines) {
        const step = parseStep(line.json);

        if (step !== null) this.#steps.set(step.index, step);
      }
    });
  }

  /** Reads what was appended since the last read, a batch at a time, letting other work run between batches; restarts its idle timer. */
  read(): Promise<void> {
    this.#touch();
    this.#reading = this.#reading.catch(() => {}).then(() => this.#file.read(this.#cursor));
    return this.#reading;
  }

  /** Drops the index `INDEX_IDLE_MS` after its last read. */
  #touch(): void {
    if (this.#idle !== null) clearTimeout(this.#idle);
    this.#idle = setTimeout(() => this.evict(), INDEX_IDLE_MS);
  }

  get steps(): Step[] {
    return [...this.#steps.values()].sort((a, b) => a.index - b.index);
  }

  /**
   * The subagents its `invoke_subagent` calls made, in order. Each call's result is the step that follows its reply step in the call's place;
   * only a "Created the following subagent" result that names a conversation makes one, so a failed call makes none.
   */
  made(): Made[] {
    const made: Made[] = [];

    for (const step of this.steps) {
      if (step.type !== 'PLANNER_RESPONSE') continue;

      for (const [nth, call] of step.calls.entries()) {
        if (call.name !== 'invoke_subagent') continue;

        const result = this.#steps.get(step.index + 1 + nth);
        const id =
          result?.type === 'GENERIC' && result.status !== 'ERROR' && result.content.includes('Created the following subagent')
            ? /"conversationId":\s*"([^"]+)"/.exec(result.content)?.[1]
            : undefined;
        const args = (typeof call.args === 'object' && call.args !== null ? call.args : {}) as Record<string, unknown>;

        if (isSubagentId(id)) made.push({ id, role: text(args['Role']) ?? 'Subagent', typeName: text(args['TypeName']), prompt: text(args['Prompt']) ?? '', at: result!.at });
      }
    }

    return made;
  }

  /** The conversations that sent it messages. */
  senders(): Set<string> {
    return new Set(this.steps.flatMap((step) => sentMessage(step)?.sender ?? []));
  }

  /** Whether its last step is a reply with no call after it: the conversation's turn ended. */
  ended(): boolean {
    const last = this.steps.at(-1);

    return last?.type === 'PLANNER_RESPONSE' && last.status === 'DONE' && last.calls.length === 0;
  }

  close(): void {
    if (this.#idle !== null) clearTimeout(this.#idle);
    this.#idle = null;
    this.#cursor.close();
  }
}

/**
 * A session's subagents and their conversations, read from `agy`'s transcripts, which `path` finds by conversation. Each transcript is read
 * incrementally, a batch at a time, by an index dropped 10 minutes after its last read and on `close`.
 */
export class AgySubagents {
  readonly #path: (conversation: string) => string;
  readonly #indexes = new Map<string, TranscriptIndex>();
  #closed = false;

  constructor(path: (conversation: string) => string) {
    this.#path = path;
  }

  /** A conversation's index after reading what was appended; null when it has no transcript yet. */
  async #index(conversation: string): Promise<TranscriptIndex | null> {
    const path = this.#path(conversation);

    if (this.#closed || !existsSync(path)) return null;

    let index = this.#indexes.get(path);

    if (index === undefined) {
      const made: TranscriptIndex = new TranscriptIndex(path, () => {
        if (this.#indexes.get(path) === made) this.#indexes.delete(path);
        made.close();
      });

      index = made;
      this.#indexes.set(path, index);
    }

    await index.read();
    return index;
  }

  /**
   * The subagents of `conversation` and of each of them in turn, oldest first. A subagent is `running` while the launch's hooks show it working
   * (`running`), `finished` once its parent holds its message and its own turn ended, else `unknown`.
   */
  async #list(conversation: string, running: ReadonlySet<string>): Promise<Array<{ subagent: Subagent; prompt: string }>> {
    const listed: Array<{ subagent: Subagent; prompt: string }> = [];
    const seen = new Set<string>([conversation]);
    const visit = async (index: TranscriptIndex, parentId: string | null): Promise<void> => {
      const senders = index.senders();

      for (const made of index.made()) {
        if (seen.has(made.id)) continue;
        seen.add(made.id);

        // Null while its transcript is not written yet; it is listed, and read again on the next read.
        const own = await this.#index(made.id);
        const state = running.has(made.id) ? 'running' : senders.has(made.id) && own?.ended() === true ? 'finished' : 'unknown';

        listed.push({ subagent: { id: made.id, label: made.role, task: made.typeName, parent: parentId, startedAt: made.at, state }, prompt: made.prompt });
        if (own !== null) await visit(own, made.id);
      }
    };
    const root = await this.#index(conversation);

    if (root === null) throw new Error(`no transcript of conversation ${conversation}`);
    await visit(root, null);
    return listed;
  }

  /** The session's subagents; none for a session that never reported its conversation; why not when its transcript cannot be read. */
  async subagents(session: Pick<Session, 'nativeSessionId'>, running: ReadonlySet<string>): Promise<Subagent[] | { error: string }> {
    if (session.nativeSessionId === null) return [];

    try {
      return (await this.#list(session.nativeSessionId, running)).map((one) => one.subagent);
    } catch (error) {
      return { error: t('antigravity.transcript.unread.error', { why: (error as Error).message }) };
    }
  }

  /** One of the session's subagents now, with its whole conversation from its index's steps, read only past what the index already read. */
  async conversation(session: Pick<Session, 'nativeSessionId'>, id: string, running: ReadonlySet<string>): Promise<SubagentRead | { error: string }> {
    if (!isSubagentId(id) || session.nativeSessionId === null) return { error: t('harness.noSubagentNamed.error', { id: String(id).slice(0, 128) }) };

    let listed: { subagent: Subagent; prompt: string } | undefined;

    try {
      listed = (await this.#list(session.nativeSessionId, running)).find((one) => one.subagent.id === id);
    } catch (error) {
      return { error: t('antigravity.transcript.unread.error', { why: (error as Error).message }) };
    }

    if (listed === undefined) return { error: t('harness.noSubagentNamed.error', { id }) };

    // Null while its transcript is not written yet: its prompt alone, under an identity its first read replaces.
    const own = await this.#index(id);

    return own === null
      ? { subagent: listed.subagent, identity: 'unwritten', entries: subagentEntries([], listed.prompt, listed.subagent.startedAt) }
      : { subagent: listed.subagent, identity: own.identity, entries: subagentEntries(own.steps, listed.prompt, listed.subagent.startedAt) };
  }

  close(): void {
    this.#closed = true;
    for (const index of this.#indexes.values()) index.close();
    this.#indexes.clear();
  }
}

/**
 * A subagent's conversation: the prompt its parent gave first, each later message it was sent, its replies, and one line per tool call, but
 * each `send_message` as the text it sent, since that is its answer; each with its step's time, the
 * prompt with when the subagent started. The message that carries its prompt again is left out.
 */
export function subagentEntries(steps: readonly Step[], prompt: string, startedAt: number | null): SubagentEntry[] {
  const entries: SubagentEntry[] = prompt === '' ? [] : [{ role: 'user', text: prompt, ...(startedAt === null ? {} : { at: startedAt }) }];
  let promptSeen = prompt === '';

  for (let at = 0; at < steps.length; at++) {
    const step = steps[at]!;
    const { at: time } = step;
    const sent = sentMessage(step);

    if (sent !== null) {
      if (!promptSeen && sent.text === prompt.trim()) promptSeen = true;
      else entries.push({ role: 'user', text: sent.text, at: time });
      continue;
    }

    const item = stepItem(step);

    if (item?.kind === 'reply') entries.push({ role: 'assistant', text: item.text, at: time });

    for (const [nth, call] of (step.type === 'PLANNER_RESPONSE' ? step.calls : []).entries()) {
      const message = call.name === 'send_message' ? text((call.args as Record<string, unknown> | null)?.['Message']) : null;

      if (message !== null) {
        entries.push({ role: 'assistant', text: message, at: time });
        continue;
      }

      const result = steps[at + 1 + nth];
      const failed = result?.type === 'GENERIC' && (result.status === 'ERROR' || (result.exitCode !== null && result.exitCode !== 0));

      entries.push(
        failed
          ? {
              role: 'tool',
              text: callLine(call),
              error: toolError(result.content),
              at: result.at,
            }
          : { role: 'tool', text: callLine(call), at: result?.at ?? time },
      );
    }
  }

  return entries;
}
