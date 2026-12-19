import type { Harness, Session, WorkItem, WorkItemStatus } from '../model.js';
import type { Outcome } from './domain.js';

/** A session command an agent runs through `server.js session <verb>`. */
export type SessionVerb = 'start' | 'new' | 'send' | 'stop' | 'list';

export const CHILD_COMMANDS = 'A child session runs no session commands; only its reply reaches its parent.';

export const NOT_CURRENT = "This session is no longer the work item's current session.";

/** The reports a child session's contract offers: its progress and links, never its work item's approval, done, worktree or playbook. */
export const CHILD_REPORTS: readonly string[] = ['stage', 'link'];

/** The statuses in which a work item takes no new child session: it is done, or the server is triaging, queueing or setting it up. */
const NO_CHILD: ReadonlySet<WorkItemStatus> = new Set(['done', 'triaging', 'queued', 'setup']);

export const CHILD_START_STATUS = 'Volant Code starts or messages no session in a work item that is done, triaging, queued or setting up a worktree.';

/** Why a session command starts or messages nothing in the work item now, by its status; null when it may. */
export function itemRefusal(item: Pick<WorkItem, 'status'>): string | null {
  return NO_CHILD.has(item.status) ? CHILD_START_STATUS : null;
}

/**
 * `session start` from session `sessionId`: a child session of its work item in `harness` (`label` as History names it), started with `prompt`,
 * with the model, effort and speed given, else its harness's in Settings, in `folder`, else the caller's own; `worktree`: `folder` is the
 * worktree the server just added for it; `check`: only whether it would start, before that worktree is added.
 */
export type ChildStartEvent = { type: 'child-start'; sessionId: string; prompt: string; name?: string; harness: Harness; label: string; model?: string; effort?: string; speed?: string; folder?: string; worktree?: true; check?: true };

/**
 * A message session `sessionId` sent to another work item's session (`sent`), or got from one: `other` names that session, such as `Codex
 * session s2`, or `Codex session s2 on laptop` on a paired environment, and `title` its work item. It changes nothing; it records the History entry on its own work item.
 */
/** A result's message never reached its parent: the work item settles if it waited only on its children. */
export type ChildrenSettledEvent = { type: 'children-settled'; workItemId: number };

export type SessionMessagedEvent = { type: 'session-messaged'; sessionId: string; sent: boolean; other: string; title: string };

/**
 * Why `caller` may not run `verb`; null when it may. A child session runs none. A session another one replaced as its work item's current
 * session keeps `stop` on its own children and `list`, and loses `start`, `new` and `send`.
 */
export function callerRefusal(caller: Pick<Session, 'id' | 'kind'>, sessions: readonly Pick<Session, 'id'>[], verb: SessionVerb): string | null {
  if (caller.kind === 'child') {
    return CHILD_COMMANDS;
  }

  if (verb !== 'stop' && verb !== 'list' && sessions.at(-1)?.id !== caller.id) {
    return NOT_CURRENT;
  }

  return null;
}

/** What `session start` reads: the caller, its work item's sessions with the current one last, and the work item. */
export interface ChildStartRecords {
  caller: Pick<Session, 'id' | 'kind' | 'cwd'> | null;
  sessions: readonly Pick<Session, 'id'>[];
  item: Pick<WorkItem, 'status'> | null;
}

/** Whether `session start` may start a child, and the folder it starts in, the caller's when the event names none; or why not. */
export function childStart({ caller, sessions, item }: ChildStartRecords, event: ChildStartEvent): Outcome<{ folder: string }> {
  if (caller === null || item === null) {
    return { refused: `Unknown session ${event.sessionId}.` };
  }

  const refused = callerRefusal(caller, sessions, 'start');

  if (refused !== null) {
    return { refused };
  }

  const closed = itemRefusal(item);

  if (closed !== null) {
    return { refused: closed };
  }

  return { changes: { folder: event.folder ?? caller.cwd } };
}
