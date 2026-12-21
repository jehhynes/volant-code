// A Claude session's subagents: Claude Code keeps each one's record (`agent-<id>.meta.json`) and transcript (`agent-<id>.jsonl`) in a
// `subagents` folder beside the session's own transcript, `<projects>/<slug>/<session ID>/subagents/`.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isSubagentId, revisionOf } from '@volant/domain/conversation/subagents';
import type { Subagent, SubagentConversation } from '@volant/domain/conversation/subagents';
import type { Session } from '@volant/domain/model';
import { findTranscript } from '../sessions/transcript.js';
import { readLines, transcriptMessages } from './export.js';

type ClaudeSession = Pick<Session, 'nativeSessionId' | 'retiredIds' | 'cwd'>;

/** What the session's launch shows working now: its background tasks that run, by task ID, and its Agent calls not yet answered, by tool use ID. */
export interface ClaudeRunning {
  tasks: ReadonlySet<string>;
  agentCalls: ReadonlySet<string>;
}

export const NOTHING_RUNNING: ClaudeRunning = { tasks: new Set(), agentCalls: new Set() };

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

/** Every subagent of the session from its records alone, oldest first; no transcript is read. */
async function found(projectsDir: string, session: ClaudeSession, running: ClaudeRunning): Promise<Found[]> {
  const records = (await Promise.all(folders(projectsDir, session).map(readFolder))).flat();
  const ids = new Set(records.map((one) => one.id));

  return records
    .map(({ id, meta, startedAt, folder }) => {
      const type = text(meta['agentType']);
      const toolUseId = text(meta['toolUseId']);
      const parent = text(meta['parentAgentId']);
      const state = meta['finished'] === true ? 'finished' : running.tasks.has(id) || (toolUseId !== null && running.agentCalls.has(toolUseId)) ? 'running' : 'unknown';

      return {
        subagent: { id, label: type === null ? 'subagent' : `${type} agent`, task: text(meta['description']), parent: parent !== null && ids.has(parent) && parent !== id ? parent : null, startedAt, state } satisfies Subagent,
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
    return { error: `Claude Code's subagent records could not be read: ${(error as Error).message}` };
  }
}

/**
 * One of a Claude session's subagents now, with its messages, replies and tool calls from its own transcript unless that transcript still
 * matches `since`. The ID is taken only as one the session's records list.
 */
export async function claudeSubagentConversation(projectsDir: string, session: ClaudeSession, id: string, since: string | null, running: ClaudeRunning): Promise<SubagentConversation | { error: string }> {
  if (!isSubagentId(id)) {
    return { error: 'No such subagent.' };
  }

  const listed = (await found(projectsDir, session, running)).find((one) => one.subagent.id === id);

  if (listed === undefined) {
    return { error: 'No such subagent.' };
  }

  const path = join(listed.folder, `agent-${id}.jsonl`);
  const info = await stat(path).catch(() => null);
  const revision = revisionOf([info]);

  if (info === null) {
    return { subagent: listed.subagent, revision, entries: [] };
  }

  if (since === revision) {
    return { subagent: listed.subagent, revision };
  }

  try {
    return { subagent: listed.subagent, revision, entries: transcriptMessages(await readLines(path), { sidechain: true }) };
  } catch (error) {
    return { error: `Claude Code's subagent transcript could not be read: ${(error as Error).message}` };
  }
}
