import type { CarriedEntry } from '@volant/domain/conversation/handoff';
import type { Session } from '@volant/domain/model';
import { carried, readSteps } from './steps.js';

/**
 * A session's messages, replies and one line per tool call, read from its conversation's transcript, for a handoff; none for a session that never
 * reported its conversation; an unreadable transcript is an error, never an empty history.
 */
export function exportAgy(session: Pick<Session, 'nativeSessionId'>, path: (conversation: string) => string): CarriedEntry[] | { error: string } {
  if (session.nativeSessionId === null) return [];

  const read = readSteps(path(session.nativeSessionId));

  return 'error' in read ? read : carried(read.steps);
}
