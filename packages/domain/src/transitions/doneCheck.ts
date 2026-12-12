import { awaitsRecheck } from '../list/group.js';
import type { DoneCheck, Session, WorkItem } from '../model.js';
import { block } from './observation.js';
import type { SessionStep } from './observation.js';

/**
 * The server's recheck of a done report whose first read still listed the ticket as assigned or failed: whether the ticket is `assigned`, or
 * why the lookup `failed`. `attempt` is the session's done check when the server scheduled the read, so a check of a superseded report changes
 * nothing.
 */
export type DoneCheckedEvent = { type: 'done-checked'; sessionId: string; attempt: number } & ({ assigned: boolean } | { failed: string });

/** Asks the server to start the second read of each done report that waits for one, as Retry of a blocked done report does. */
export type RecheckDone = { type: 'recheck-done' };

export const DONE_STILL_ASSIGNED = 'The session reported done, but the ticket is still assigned to you.';

/** Why a done report blocks when its lookup failed, with the lookup's `cause`, a sentence; Retry reads again and Mark done accepts it. */
export function doneUnchecked(cause: string): string {
  return `The session reported done, but Volant Code could not check whether the ticket is still assigned to you. ${cause}`;
}

export interface DoneCheckedRecords {
  session: Session | null;
  /** The session's work item when the session is its latest and it is not done. */
  item: WorkItem | null;
  check: DoneCheck | null;
}

/**
 * Settles a done report the first read could not confirm: blocked when the ticket is still assigned or the lookup failed, else done. A resume, an approval
 * report or a later done report replaced the attempt, or the status changed, when the check is not the event's or no longer waits.
 */
export function doneChecked({ session, item, check }: DoneCheckedRecords, event: DoneCheckedEvent): SessionStep[] {
  if (session === null || item === null || check?.attempt !== event.attempt || !awaitsRecheck(item, session, check)) {
    return [];
  }

  const settled = 'failed' in event ? block(item, doneUnchecked(event.failed)) : event.assigned ? block(item, DONE_STILL_ASSIGNED) : ({ type: 'work', item, step: { type: 'reported-done' } } as const);

  return [{ type: 'end-done-check', sessionId: session.id }, settled];
}
