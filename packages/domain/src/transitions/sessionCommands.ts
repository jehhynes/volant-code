import type { Session } from '../model.js';

/** A session command an agent runs through `server.js session <verb>`. */
export type SessionVerb = 'start' | 'send' | 'stop' | 'list';

export const CHILD_COMMANDS = 'A child session runs no session commands; only its reply reaches its parent.';

export const NOT_CURRENT = "This session is no longer the work item's current session.";

/**
 * Why `caller` may not run `verb`; null when it may. A child session runs none. A session another one replaced as its work item's current
 * session keeps `stop` on its own children and `list`, and loses `start` and `send`.
 */
export function callerRefusal(caller: Pick<Session, 'id' | 'kind'>, sessions: readonly Pick<Session, 'id'>[], verb: SessionVerb): string | null {
  if (caller.kind === 'child') {
    return CHILD_COMMANDS;
  }

  if ((verb === 'start' || verb === 'send') && sessions.at(-1)?.id !== caller.id) {
    return NOT_CURRENT;
  }

  return null;
}
