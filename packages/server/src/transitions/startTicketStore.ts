import { startTicket } from '@volant/domain/transitions/startTicket';
import type { StartTicketEvent } from '@volant/domain/transitions/startTicket';
import type { Playbook } from '@volant/domain/settings/playbook';
import type { Made } from '@volant/domain/transitions/domain';
import type { AssignmentStore } from './assignmentStore.js';
import { queue } from './statusStore.js';
import type { StatusWork } from './statusStore.js';
import type { WorkQueries } from '../db/work.js';

/**
 * Start in another environment: decides the start, then writes the ticket as the lookup read it and its work item with `prompt`'s text for
 * its ID, queued. Returns the refusal, or the work item made or continued.
 */
export function applyStartTicket(store: AssignmentStore & StatusWork & { work: Pick<WorkQueries, 'triagesFor' | 'insertTriage' | 'linksFor' | 'addLink'> }, event: StartTicketEvent & { prompt(workItemId: number): string }, now: number, playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name'>>): { refused: string } | { made: Made } {
  const stored = store.work.findTicket(event.source, event.ticket.sourceKey);
  const open = stored === null ? [] : store.work.workItemsForTicket(stored.id).filter((item) => item.status !== 'done');
  const outcome = startTicket({ ticket: stored, open: open.map((item) => ({ ...item, sessions: store.sessions.sessionsFor(item.id), triage: store.work.triagesFor(item.id).at(-1) ?? null })), playbooks }, event, now);

  if ('refused' in outcome) {
    return outcome;
  }

  const { ticket, item, triage, links } = outcome.changes;
  const ticketId = 'insert' in ticket ? store.work.insertTicket(ticket.insert).id : (store.work.updateTicket(ticket.id, ticket.patch), ticket.id);
  let workItemId: number;

  if ('insert' in item) {
    workItemId = store.work.insertWorkItem({ ...item.insert, ticketId }).id;
  } else {
    workItemId = item.id;
    store.work.updateWorkItem(item.id, item.patch);
    queue(store, now, item.id);
  }

  store.work.updateWorkItem(workItemId, { startPrompt: event.prompt(workItemId) });

  if (triage !== null) {
    store.work.insertTriage({ ...triage, ticketId, workItemId });
  }

  // A link the ticket has here keeps its label and time, as a session may have reported it.
  const known = new Set(store.work.linksFor(ticketId).map((link) => link.target));

  for (const link of links.filter((one) => !known.has(one.target))) {
    store.work.addLink({ ...link, ticketId, reportedAt: now, mentioned: true });
  }

  store.recordFact(outcome.fact);
  return { made: { workItemId } };
}
