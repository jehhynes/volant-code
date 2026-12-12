import { startTicket } from '@volant/domain/transitions/startTicket';
import type { StartTicketEvent } from '@volant/domain/transitions/startTicket';
import type { Playbook } from '@volant/domain/settings/playbook';
import type { Made } from '@volant/domain/transitions/domain';
import type { AssignmentStore } from './assignmentStore.js';
import { queue, setStatus } from './statusStore.js';
import type { StatusWork } from './statusStore.js';
import type { WorkQueries } from '../db/work.js';

/**
 * Start in another environment: decides the start, then writes the ticket as the lookup read it and its work item, queued now or once triage
 * chose a playbook. Returns the refusal, or the work item made or continued.
 */
export function applyStartTicket(store: AssignmentStore & StatusWork & { work: Pick<WorkQueries, 'triagesFor'> }, event: StartTicketEvent, now: number, playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name'>>): { refused: string } | { made: Made } {
  const stored = store.work.findTicket(event.source, event.ticket.sourceKey);
  const open = stored === null ? [] : store.work.workItemsForTicket(stored.id).filter((item) => item.status !== 'done');
  const outcome = startTicket({ ticket: stored, open: open.map((item) => ({ ...item, sessions: store.sessions.sessionsFor(item.id), triage: store.work.triagesFor(item.id).at(-1) ?? null })), playbooks }, event, now);

  if ('refused' in outcome) {
    return outcome;
  }

  const { ticket, item } = outcome.changes;
  const ticketId = 'insert' in ticket ? store.work.insertTicket(ticket.insert).id : (store.work.updateTicket(ticket.id, ticket.patch), ticket.id);
  let workItemId: number;

  if ('insert' in item) {
    workItemId = store.work.insertWorkItem({ ...item.insert, ticketId }).id;
  } else {
    const { status, error: _error, ...patch } = item.patch;

    workItemId = item.id;
    store.work.updateWorkItem(item.id, patch);

    if (item.queue) {
      queue(store, now, item.id);
    } else if (status !== undefined) {
      setStatus(store, now, item.id, { status, error: null });
    }
  }

  store.recordFact(outcome.fact);
  return { made: { workItemId } };
}
