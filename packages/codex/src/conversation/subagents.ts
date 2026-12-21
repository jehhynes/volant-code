// A Codex session's subagent threads (`spawn_agent`), read from rollouts on demand: the session's own rollout lists them by its
// `SubAgentActivity` items, and each child's rollout holds its own conversation after the parent history a fork copies in (M206).
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { TranscriptFile } from '@volant/core/transcript/jsonlFile';
import type { TranscriptCursor, TranscriptLine } from '@volant/core/transcript/jsonlFile';
import type { CarriedEntry } from '@volant/domain/conversation/handoff';
import { isSubagentId } from '@volant/domain/conversation/subagents';
import type { Subagent, SubagentConversation } from '@volant/domain/conversation/subagents';
import type { Session } from '@volant/domain/model';
import { rolloutMessage } from './export.js';

type Json = Record<string, unknown>;

const object = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** A short digest of a conversation's entries, its content revision. */
const digest = (entries: readonly CarriedEntry[]): string => createHash('sha256').update(JSON.stringify(entries)).digest('base64url').slice(0, 22);

/** The folders under Codex's home that hold rollouts: live threads', then archived ones'. */
const ROLLOUT_FOLDERS = ['sessions', 'archived_sessions'];

/** How long a rollout's reader is kept after its last read. */
export const READER_IDLE_MS = 10 * 60_000;

/** Why a forked child's conversation cannot be shown: its rollout has no line that starts its own part (M206). */
export const NO_BOUNDARY = "Codex's record does not show where this subagent's own work starts.";

/** A task whose message Codex encrypted, in the child's rollout and in its parent's call alike (M206). */
export const UNREADABLE_TASK = 'Task not readable: Codex recorded it encrypted.';

/** A Fernet token, as Codex records a task's message. */
const ENCRYPTED = /^gAAAAA[A-Za-z0-9_-]+=*$/;

/** The calls that send a child a task, in the order they reach it: its start, then later work. */
const TASK_CALLS = new Set(['spawn_agent', 'followup_task', 'send_input', 'send_message']);

/** A task a child received, kept as the place of its entry and its readable header. */
interface Task {
  entry: number;
  kind: string;
  sender: string;
}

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
  /** The calls that sent a task, in order: the target's path or name and the message. */
  readonly calls: Array<{ target: string; message: string }> = [];
  /** Its own messages, replies and tool calls; a task received is a user entry whose text is filled in when read. */
  readonly entries: CarriedEntry[] = [];
  readonly tasks: Task[] = [];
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
      case 'function_call':
        this.#call(payload);
        return;
      case 'agent_message':
        this.#task(payload);
        return;
      case 'item_completed': {
        const item = object(payload['item']);

        if (item['type'] === 'SubAgentActivity') this.#activity(item, raw);

        const entry = rolloutMessage(line.text);

        if (entry !== null) this.entries.push(entry);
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

  #call(payload: Json): void {
    if (!TASK_CALLS.has(String(payload['name']))) return;

    let args: Json;

    try {
      args = object(JSON.parse(String(payload['arguments'] ?? '')));
    } catch {
      return;
    }

    const target = text(payload['name'] === 'spawn_agent' ? args['task_name'] : args['target']) ?? text(args['target']);
    const message = args['message'];

    if (target !== null)
      this.calls.push({
        target,
        message: typeof message === 'string' ? message : '',
      });
  }

  /** A task this thread received: a message to its own path from another agent. */
  #task(payload: Json): void {
    if (this.spawn === null || payload['recipient'] !== this.spawn.path || payload['author'] === this.spawn.path) return;

    const header = (Array.isArray(payload['content']) ? payload['content'] : []).map(object).find((part) => part['type'] === 'input_text');
    const head = String(header?.['text'] ?? '');
    const kind = /Message Type: (\S+)/.exec(head)?.[1] ?? 'MESSAGE';
    const sender = /Sender: (\S+)/.exec(head)?.[1] ?? String(payload['author'] ?? 'its parent');

    this.tasks.push({ entry: this.entries.length, kind, sender });
    this.entries.push({ role: 'user', text: '' });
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

/** Whether a call's target names the child at `path`: its whole path, or its last part, as `task_name` and `target` give it. */
const names = (target: string, path: string): boolean => target === path || path.endsWith(`/${target}`);

/** A received task's text: its kind and sender, then the parent's message when it is readable. */
function taskText(task: Task, message: string | null): string {
  const what = task.kind === 'NEW_TASK' ? 'New task' : task.kind === 'MESSAGE' ? 'Message' : task.kind;
  const body = message !== null && message.trim() !== '' && !ENCRYPTED.test(message.trim()) ? message : UNREADABLE_TASK;

  return `${what} from ${task.sender}:\n\n${body}`;
}

/** One rollout's reader: its file, a cursor from its start, what its lines say, its pending read and when it is dropped. */
interface Reader {
  file: TranscriptFile;
  cursor: TranscriptCursor;
  holder: { scan: RolloutScan };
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

  /** One of the session's subagent threads now, with its own part's entries unless its rollout still matches `since`. */
  async conversation(session: Pick<Session, 'nativeSessionId' | 'state'>, id: string, since: string | null): Promise<SubagentConversation | { error: string }> {
    if (!isSubagentId(id)) return { error: 'No such subagent.' };

    const found = await this.#walk(session);

    if ('error' in found) return found;

    const one = found.find((each) => each.subagent.id === id);

    if (one === undefined) return { error: 'No such subagent.' };

    // The nth task the child received from its parent came from the nth call its parent made to it; a sibling's message has no call here.
    const path = one.scan.spawn!.path;
    const from = path.split('/').slice(0, -1).join('/') || '/root';
    const calls = one.parent.calls.filter((call) => names(call.target, path));
    if (!one.scan.own) {
      if (one.scan.spawn?.forked !== false) return { error: NO_BOUNDARY };
      const revision = digest([]);

      return since === revision ? { subagent: one.subagent, revision } : { subagent: one.subagent, revision, entries: [] };
    }

    const entries = one.scan.entries.map((entry) => ({ ...entry }));
    let sent = 0;

    for (const task of one.scan.tasks) {
      entries[task.entry] = {
        role: 'user',
        text: taskText(task, task.sender === from ? (calls[sent++]?.message ?? null) : null),
      };
    }

    // The digest of what the reader read, the parent's task text included, never a later look at the file: an append during the read shows on
    // the next read, and a replaced rollout or a changed task changes it whatever the reader's own counts.
    const revision = digest(entries);

    return since === revision ? { subagent: one.subagent, revision } : { subagent: one.subagent, revision, entries };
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
        parent: RolloutScan;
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
    const found: Array<{
      subagent: Subagent;
      path: string;
      scan: RolloutScan;
      parent: RolloutScan;
    }> = [];
    const seen = new Set<string>([session.nativeSessionId]);
    const queue: Array<{ scan: RolloutScan; parent: string | null }> = [{ scan: rootScan.scan, parent: null }];

    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      for (const [id, child] of next.scan.children) {
        if (seen.has(id) || !isSubagentId(id)) continue;
        seen.add(id);

        const located = await this.#found(id, listed);

        if (located === null) continue;

        const { path, scan } = located;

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
          parent: next.scan,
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
  async #found(id: string, listed: { done: boolean; again?: boolean }): Promise<{ path: string; scan: RolloutScan } | null> {
    const path = await this.#locate(id, listed);
    const scan = path === null ? null : await this.#read(path);

    if (path === null || scan !== null) return path === null || scan === null ? null : { path, scan };

    this.#paths.delete(id);
    if (listed.again === true) return null;
    listed.again = true;
    listed.done = false;

    const moved = await this.#locate(id, listed);
    const again = moved === null ? null : await this.#read(moved);

    return moved === null || again === null ? null : { path: moved, scan: again };
  }

  /** A rollout's scan after reading its new lines, or null when the file is gone; one read at a time per rollout, which later callers share. */
  async #read(path: string): Promise<RolloutScan | null> {
    // A file Codex moved or deleted would read as no new lines; its reader and what it read go with it.
    if (!existsSync(path)) {
      this.#drop(path);
      return null;
    }

    let reader = this.#readers.get(path);

    if (reader === undefined) {
      const file = new TranscriptFile(path);
      const holder = { scan: new RolloutScan() };
      const cursor = file.cursor({ at: 0 }, (lines, restarted, offset) => {
        // A replaced rollout says nothing of what was read before it.
        if (restarted) holder.scan = new RolloutScan();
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

    return current.holder.scan;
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
