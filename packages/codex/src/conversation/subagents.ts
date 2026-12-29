// A Codex session's subagent threads (`spawn_agent`), read from rollouts on demand: the session's own rollout lists them by its
// `SubAgentActivity` items, and each child's rollout holds its own conversation after the parent history a fork copies in (M206).
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { TranscriptFile } from '@volant/core/transcript/jsonlFile';
import type { TranscriptCursor, TranscriptLine } from '@volant/core/transcript/jsonlFile';
import { isSubagentId } from '@volant/domain/conversation/subagents';
import type { Subagent, SubagentEntry, SubagentRead } from '@volant/domain/conversation/subagents';
import type { Session } from '@volant/domain/model';
import { rolloutMessage } from './export.js';

type Json = Record<string, unknown>;

const object = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** A rollout line's time as an entry's `at`; nothing for a line with none. */
function timeOf(raw: Json): { at?: number } {
  const at = Date.parse(String(raw['timestamp'] ?? ''));

  return Number.isNaN(at) ? {} : { at };
}

/** The folders under Codex's home that hold rollouts: live threads', then archived ones'. */
const ROLLOUT_FOLDERS = ['sessions', 'archived_sessions'];

/** How long a rollout's reader is kept after its last read. */
export const READER_IDLE_MS = 10 * 60_000;

/** Why a forked child's conversation cannot be shown: its rollout has no line that starts its own part (M206). */
export const NO_BOUNDARY = "Codex's record does not show where this subagent's own work starts.";

/** A task's message, which Codex records encrypted in the child's rollout and in its parent's call alike (M206). */
export const UNREADABLE_TASK = 'Task not readable: Codex recorded it encrypted.';

/** What one rollout says, from its lines in order; a forked child's lines count only from its own part's start. */
class RolloutScan {
  /** The byte after the last line it read. */
  offset = 0;

  /** The thread's own ID and, for a subagent, what started it. */
  id: string | null = null;
  startedAt: number | null = null;
  spawn: {
    parent: string;
    path: string;
    nickname: string | null;
    role: string | null;
    forked: boolean;
  } | null = null;
  /** Whether the lines read so far are the thread's own: from the start for a session's thread, from the boundary for a subagent's. */
  own = false;
  /** Each child by thread ID, in the order first started, with its path and its last activity. */
  readonly children = new Map<string, { path: string; last: string; at: number | null }>();
  /** Its own messages, replies and tool calls, each task it received a user entry. */
  readonly entries: SubagentEntry[] = [];
  /** Whether a turn of its own runs now, and how the last one ended. */
  turnOpen = false;
  lastTurn: 'complete' | 'aborted' | null = null;

  add(line: TranscriptLine): void {
    const raw = line.json;

    if (raw === null) return;

    const payload = object(raw['payload']);

    if (raw['type'] === 'session_meta' && this.id === null) {
      this.#meta(payload);
      return;
    }

    if (!this.own) {
      // A subagent's own part starts at its first settings event naming its own thread (M206).
      if (payload['type'] === 'thread_settings_applied' && payload['thread_id'] === this.id) this.own = true;
      return;
    }

    switch (payload['type']) {
      case 'task_started':
        this.turnOpen = true;
        return;
      case 'task_complete':
      case 'turn_aborted':
        this.turnOpen = false;
        this.lastTurn = payload['type'] === 'task_complete' ? 'complete' : 'aborted';
        return;
      case 'agent_message':
        this.#task(payload, raw);
        return;
      case 'item_completed': {
        const item = object(payload['item']);

        if (item['type'] === 'SubAgentActivity') this.#activity(item, raw);

        const entry = rolloutMessage(line.text);

        if (entry !== null) this.entries.push({ ...entry, ...timeOf(raw) });
      }
    }
  }

  #meta(payload: Json): void {
    this.id = text(payload['id']);
    this.startedAt = Date.parse(String(payload['timestamp'] ?? '')) || null;

    const spawn = object(object(object(payload['source'])['subagent'])['thread_spawn']);
    const parent = text(spawn['parent_thread_id']);

    this.spawn =
      parent === null
        ? null
        : {
            parent,
            path: text(spawn['agent_path']) ?? '',
            nickname: text(spawn['agent_nickname']),
            role: text(spawn['agent_role']),
            forked: text(payload['forked_from_id']) !== null,
          };
    this.own = this.spawn === null;
  }

  /** A task this thread received: a message to its own path from another agent. */
  #task(payload: Json, raw: Json): void {
    if (this.spawn === null || payload['recipient'] !== this.spawn.path || payload['author'] === this.spawn.path) return;

    const header = (Array.isArray(payload['content']) ? payload['content'] : []).map(object).find((part) => part['type'] === 'input_text');
    const head = String(header?.['text'] ?? '');
    const kind = /Message Type: (\S+)/.exec(head)?.[1] ?? 'MESSAGE';
    const sender = /Sender: (\S+)/.exec(head)?.[1] ?? String(payload['author'] ?? 'its parent');

    const what = kind === 'NEW_TASK' ? 'New task' : kind === 'MESSAGE' ? 'Message' : kind;

    this.entries.push({ role: 'user', text: `${what} from ${sender}:\n\n${UNREADABLE_TASK}`, ...timeOf(raw) });
  }

  #activity(item: Json, raw: Json): void {
    const id = text(item['agent_thread_id']);

    if (id === null) return;

    const known = this.children.get(id);
    const at = Date.parse(String(raw['timestamp'] ?? '')) || null;

    this.children.set(id, {
      path: text(item['agent_path']) ?? known?.path ?? '',
      last: String(item['kind'] ?? ''),
      at: known?.at ?? at,
    });
  }
}

/** One rollout's reader: its file, a cursor from its start, what its lines say, its pending read and when it is dropped. */
interface Reader {
  file: TranscriptFile;
  cursor: TranscriptCursor;
  /** What its lines say, and an ID made anew each time it starts over, which a caller's cursor names. */
  holder: { scan: RolloutScan; identity: string };
  reading: Promise<void> | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * A Codex harness's subagent threads: each rollout is read once and then only its new lines, by a reader dropped `READER_IDLE_MS` after its
 * last read and on `close`; concurrent reads of one rollout share a read, and a replaced rollout is read again from its start.
 */
export class CodexSubagents {
  readonly #readers = new Map<string, Reader>();
  /** Each thread's rollout, once found. */
  readonly #paths = new Map<string, string>();
  #closed = false;

  constructor(
    private readonly codexHome: string,
    private readonly idleMs = READER_IDLE_MS,
  ) {}

  /** The session's subagent threads, nested ones after their parent, oldest first; none for a session that never started a thread. */
  async subagents(session: Pick<Session, 'nativeSessionId' | 'state'>): Promise<Subagent[] | { error: string }> {
    const found = await this.#walk(session);

    return 'error' in found ? found : found.map((one) => one.subagent);
  }

  /** One of the session's subagent threads now, with its own part's entries as its reader holds them. */
  async conversation(session: Pick<Session, 'nativeSessionId' | 'state'>, id: string): Promise<SubagentRead | { error: string }> {
    if (!isSubagentId(id)) return { error: 'No such subagent.' };

    const found = await this.#walk(session);

    if ('error' in found) return found;

    const one = found.find((each) => each.subagent.id === id);

    if (one === undefined) return { error: 'No such subagent.' };

    if (!one.scan.own && one.scan.spawn?.forked !== false) return { error: NO_BOUNDARY };

    // A copy: the reader goes on adding to its own.
    return { subagent: one.subagent, identity: one.identity, entries: [...one.scan.entries] };
  }

  /** Drops every reader; a read under way drops its own when it ends. */
  close(): void {
    this.#closed = true;

    for (const path of [...this.#readers.keys()]) this.#drop(path);
  }

  /** The session's subagents with their rollouts and scans, and the scan of the thread that started each. */
  async #walk(session: Pick<Session, 'nativeSessionId' | 'state'>): Promise<
    | Array<{
        subagent: Subagent;
        path: string;
        scan: RolloutScan;
        identity: string;
      }>
    | { error: string }
  > {
    if (session.nativeSessionId === null) return [];

    const listed = { done: false };
    const rootScan = await this.#found(session.nativeSessionId, listed);

    if (rootScan === null)
      return {
        error: `Codex has no rollout of thread ${session.nativeSessionId}; it may have been deleted. Look for it under ${join(this.codexHome, 'sessions')} or ${join(this.codexHome, 'archived_sessions')}.`,
      };

    const live = session.state !== 'ended' && session.state !== 'failed';
    const found: Array<{ subagent: Subagent; path: string; scan: RolloutScan; identity: string }> = [];
    const seen = new Set<string>([session.nativeSessionId]);
    const queue: Array<{ scan: RolloutScan; parent: string | null }> = [{ scan: rootScan.scan, parent: null }];

    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      for (const [id, child] of next.scan.children) {
        if (seen.has(id) || !isSubagentId(id)) continue;
        seen.add(id);

        const located = await this.#found(id, listed);

        if (located === null) continue;

        const { path, scan, identity } = located;

        // A thread another lister started, such as a sibling a fork copied in, is not this one's.
        if (scan.spawn === null || scan.spawn.parent !== next.scan.id) continue;

        const state = scan.turnOpen && live ? 'running' : !scan.turnOpen && scan.lastTurn === 'complete' && child.last === 'completed' ? 'finished' : 'unknown';
        const label = [scan.spawn.nickname, scan.spawn.role].filter((part) => part !== null).join(' · ') || (scan.spawn.path.split('/').at(-1) ?? id);

        found.push({
          subagent: {
            id,
            label,
            task: scan.spawn.path || child.path || null,
            parent: next.parent,
            startedAt: scan.startedAt ?? child.at,
            state,
          },
          path,
          scan,
          identity,
        });
        queue.push({ scan, parent: id });
      }
    }

    return found;
  }

  /**
   * Thread `id`'s rollout and its scan; a rollout gone from where it was found, as one Codex moved to `archived_sessions`, is dropped with what
   * was read of it and looked for again, once per walk. Null while there is none.
   */
  async #found(id: string, listed: { done: boolean; again?: boolean }): Promise<{ path: string; scan: RolloutScan; identity: string } | null> {
    const path = await this.#locate(id, listed);
    const read = path === null ? null : await this.#read(path);

    if (path === null || read !== null) return path === null || read === null ? null : { path, ...read };

    this.#paths.delete(id);
    if (listed.again === true) return null;
    listed.again = true;
    listed.done = false;

    const moved = await this.#locate(id, listed);
    const again = moved === null ? null : await this.#read(moved);

    return moved === null || again === null ? null : { path: moved, ...again };
  }

  /** A rollout's scan after reading its new lines, with its reader's identity, or null when the file is gone; one read at a time per rollout, which later callers share. */
  async #read(path: string): Promise<{ scan: RolloutScan; identity: string } | null> {
    // A file Codex moved or deleted would read as no new lines; its reader and what it read go with it.
    if (!existsSync(path)) {
      this.#drop(path);
      return null;
    }

    let reader = this.#readers.get(path);

    if (reader === undefined) {
      const file = new TranscriptFile(path);
      const holder = { scan: new RolloutScan(), identity: randomUUID() };
      const cursor = file.cursor({ at: 0 }, (lines, restarted, offset) => {
        // A replaced rollout says nothing of what was read before it.
        if (restarted) Object.assign(holder, { scan: new RolloutScan(), identity: randomUUID() });
        for (const line of lines) holder.scan.add(line);
        holder.scan.offset = offset;
      });

      reader = { file, cursor, holder, reading: null, timer: null };
      this.#readers.set(path, reader);
    }

    const current = reader;

    current.reading ??= current.file.read(current.cursor).finally(() => {
      current.reading = null;
    });
    await current.reading;
    if (this.#closed) this.#drop(path);
    else this.#keep(path, current);

    return { scan: current.holder.scan, identity: current.holder.identity };
  }

  /** Drops a reader `idleMs` after its last read. */
  #keep(path: string, reader: Reader): void {
    if (reader.timer !== null) clearTimeout(reader.timer);
    if (this.#readers.get(path) !== reader) return;

    reader.timer = setTimeout(() => this.#drop(path), this.idleMs);
    reader.timer.unref?.();
  }

  #drop(path: string): void {
    const reader = this.#readers.get(path);

    if (reader === undefined) return;
    if (reader.timer !== null) clearTimeout(reader.timer);
    reader.cursor.close();
    this.#readers.delete(path);
  }

  /**
   * Thread `id`'s rollout, `rollout-<time>-<id>.jsonl` under a date folder of Codex's home; null while there is none. A thread not found yet
   * lists the folders again, at most once per walk (`listed`), and keeps every rollout found.
   */
  async #locate(id: string, listed: { done: boolean }): Promise<string | null> {
    const known = this.#paths.get(id);

    if (known !== undefined || listed.done) return known ?? null;
    listed.done = true;

    // A live thread's rollout wins over an archived copy, so archived ones are listed first and live ones overwrite them.
    for (const folder of [...ROLLOUT_FOLDERS].reverse()) {
      const names = await readdir(join(this.codexHome, folder), {
        recursive: true,
      }).catch(() => [] as string[]);

      for (const name of names) {
        const match = /(?:^|[\\/])rollout-[^\\/]*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(name);

        if (match !== null) this.#paths.set(match[1]!, join(this.codexHome, folder, name));
      }
    }

    return this.#paths.get(id) ?? null;
  }
}
