// A Claude session's subagents: Claude Code keeps each one's record (`agent-<id>.meta.json`) and transcript (`agent-<id>.jsonl`) in a
// `subagents` folder beside the session's own transcript, `<projects>/<slug>/<session ID>/subagents/`.
import { t } from '@volant/shared/language/serverTexts';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isSubagentId } from '@volant/domain/conversation/subagents';
import type { Subagent, SubagentRead } from '@volant/domain/conversation/subagents';
import type { Session } from '@volant/domain/model';
import { findTranscript } from '../sessions/transcript.js';
import { transcriptMessages } from './export.js';
import { TranscriptFile } from './file.js';
import type { TranscriptCursor, TranscriptLine } from './file.js';

type ClaudeSession = Pick<Session, 'nativeSessionId' | 'retiredIds' | 'cwd'>;

/**
 * What the session's launch shows working now: its background tasks that run, by task ID, and its Agent calls not yet answered, by tool use ID;
 * with `recent`, a subagent of the current copy whose transcript changed in the last `RECENT_MS` and not before `recent` (the start of the turn
 * that runs now) works too, as a terminal leg's foreground subagent shows no other way; null while no turn of the launch runs.
 */
export interface ClaudeRunning {
  tasks: ReadonlySet<string>;
  agentCalls: ReadonlySet<string>;
  recent: number | null;
}

export const NOTHING_RUNNING: ClaudeRunning = { tasks: new Set(), agentCalls: new Set(), recent: null };

/** How recently a subagent's transcript must have changed to count it working, for a launch that gives `recent`. */
export const RECENT_MS = 30_000;

/** A listed subagent with where its files are and the Agent call that started it. */
interface Found {
  subagent: Subagent;
  folder: string;
  toolUseId: string | null;
}

const META = /^agent-(.+)\.meta\.json$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/** The `subagents` folders of each copy the session ran as, oldest first: the IDs a `/clear` or `/resume` retired, then its current one. */
function folders(projectsDir: string, session: ClaudeSession): string[] {
  const ids = session.nativeSessionId === null ? [] : [...session.retiredIds, session.nativeSessionId];

  return ids.flatMap((id) => {
    const transcript = findTranscript(projectsDir, session.cwd, id);

    return transcript === null ? [] : [join(transcript.path.slice(0, -'.jsonl'.length), 'subagents')];
  });
}

/** The records of one folder; a folder that is missing holds none, and a record that cannot be read or parsed is passed over. */
async function readFolder(folder: string): Promise<Array<{ id: string; meta: Record<string, unknown>; startedAt: number | null; folder: string }>> {
  let names: string[];

  try {
    names = await readdir(folder);
  } catch {
    return [];
  }

  const records = await Promise.all(
    names.map(async (name) => {
      const id = META.exec(name)?.[1];

      if (id === undefined || !isSubagentId(id)) return null;

      try {
        const path = join(folder, name);
        const [raw, info] = await Promise.all([readFile(path, 'utf8'), stat(path)]);
        const meta: unknown = JSON.parse(raw);

        // Claude Code writes the record when the subagent starts and again when it finishes, so its creation time is the start.
        return isObject(meta) ? { id, meta, startedAt: Math.trunc(info.birthtimeMs || info.mtimeMs), folder } : null;
      } catch {
        return null;
      }
    }),
  );

  return records.filter((one) => one !== null);
}

/** Whether a subagent's transcript changed in the last `RECENT_MS` and not before `since`; its time only. */
function written(folder: string, id: string, since: number): boolean {
  try {
    const at = statSync(join(folder, `agent-${id}.jsonl`)).mtimeMs;

    return at >= since && Date.now() - at < RECENT_MS;
  } catch {
    return false;
  }
}

/** Every subagent of the session from its records alone, oldest first; no transcript is read. */
async function found(projectsDir: string, session: ClaudeSession, running: ClaudeRunning): Promise<Found[]> {
  const own = session.nativeSessionId === null ? null : findTranscript(projectsDir, session.cwd, session.nativeSessionId);
  // The current copy's folder by its own ID: a retired copy's is never this launch's, even while the current transcript is not written yet.
  const current = own === null ? null : join(own.path.slice(0, -'.jsonl'.length), 'subagents');
  const records = (await Promise.all(folders(projectsDir, session).map(readFolder))).flat();
  const ids = new Set(records.map((one) => one.id));

  return records
    .map(({ id, meta, startedAt, folder }) => {
      const type = text(meta['agentType']);
      const toolUseId = text(meta['toolUseId']);
      const parent = text(meta['parentAgentId']);
      const state = meta['finished'] === true ? 'finished' : running.tasks.has(id) || (toolUseId !== null && running.agentCalls.has(toolUseId)) || (running.recent !== null && folder === current && written(folder, id, running.recent)) ? 'running' : 'unknown';

      return {
        subagent: { id, label: type === null ? 'subagent' : t('claude.agent.label', { type }), task: text(meta['description']), parent: parent !== null && ids.has(parent) && parent !== id ? parent : null, startedAt, state } satisfies Subagent,
        folder,
        toolUseId,
      };
    })
    .sort((a, b) => (a.subagent.startedAt ?? 0) - (b.subagent.startedAt ?? 0));
}

/** A Claude session's subagents, oldest first, read from their records alone; none for a session that never started. */
export async function claudeSubagents(projectsDir: string, session: ClaudeSession, running: ClaudeRunning): Promise<Subagent[] | { error: string }> {
  try {
    return (await found(projectsDir, session, running)).map((one) => one.subagent);
  } catch (error) {
    return { error: t('claude.subagentsUnread.error', { why: (error as Error).message }) };
  }
}

/** How long a subagent's transcript stays read in memory after its last read. */
export const READER_IDLE_MS = 10 * 60_000;

/** A subagent transcript read so far: its cursor, the lines it read, the identity they belong to, and the timer that drops it. */
interface Reader {
  file: TranscriptFile;
  cursor: TranscriptCursor;
  lines: TranscriptLine[];
  identity: string;
  idle: ReturnType<typeof setTimeout> | null;
}

/**
 * A Claude session's subagent conversations, each read once and then only past what was read: per transcript, a cursor and its lines in memory,
 * dropped `READER_IDLE_MS` after its last read and on `close`; a replaced transcript starts over under a new identity.
 */
export class ClaudeSubagents {
  readonly #readers = new Map<string, Reader>();

  constructor(
    private readonly projectsDir: string,
    private readonly idleMs = READER_IDLE_MS,
  ) {}

  /** One of the session's subagents now, with its whole conversation from memory; the ID is taken only as one the session's records list. */
  async conversation(session: ClaudeSession, id: string, running: ClaudeRunning): Promise<SubagentRead | { error: string }> {
    if (!isSubagentId(id)) {
      return { error: t('harness.noSubagent.error') };
    }

    const listed = (await found(this.projectsDir, session, running)).find((one) => one.subagent.id === id);

    if (listed === undefined) {
      return { error: t('harness.noSubagent.error') };
    }

    const path = join(listed.folder, `agent-${id}.jsonl`);
    const reader = this.#reader(path);

    try {
      await reader.file.read(reader.cursor);
    } catch (error) {
      return { error: t('claude.subagentUnread.error', { why: (error as Error).message }) };
    }

    this.#touch(path, reader);

    return { subagent: listed.subagent, identity: reader.identity, entries: transcriptMessages(reader.lines, { sidechain: true }) };
  }

  /** Drops every transcript read and its timer. */
  close(): void {
    for (const path of [...this.#readers.keys()]) this.#drop(path);
  }

  #reader(path: string): Reader {
    const kept = this.#readers.get(path);

    if (kept !== undefined) return kept;

    const file = new TranscriptFile(path);
    const reader: Reader = { file, cursor: null as unknown as TranscriptCursor, lines: [], identity: randomUUID(), idle: null };

    reader.cursor = file.cursor({ at: 0 }, (lines, restarted) => {
      if (restarted) {
        reader.lines = [];
        reader.identity = randomUUID();
      }

      reader.lines.push(...lines);
    });
    this.#readers.set(path, reader);

    return reader;
  }

  #touch(path: string, reader: Reader): void {
    if (reader.idle !== null) clearTimeout(reader.idle);
    reader.idle = setTimeout(() => this.#drop(path), this.idleMs);
    reader.idle.unref?.();
  }

  #drop(path: string): void {
    const reader = this.#readers.get(path);

    if (reader === undefined) return;
    if (reader.idle !== null) clearTimeout(reader.idle);
    reader.cursor.close();
    this.#readers.delete(path);
  }
}
