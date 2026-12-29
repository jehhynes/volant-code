import { conversationTitle, newSession, nextAdhocKey } from '@volant/domain/transitions/adhoc';
import type { AdhocChanges, AdhocInsert, ConversationTitleEvent, NewSessionEvent } from '@volant/domain/transitions/adhoc';
import { sessionName } from '@volant/domain/transitions/sessionStart';
import { namingSession } from '@volant/domain/transitions/observation';
import type { Applied } from '@volant/domain/transitions/domain';
import type { WorkQueries } from '../db/work.js';
import type { SessionQueries } from '../db/sessions.js';
import type { Ticket, WorkItem } from '@volant/domain/model';

/** What the ad-hoc source's transitions read and write. */
export interface AdhocStore {
  work: Pick<WorkQueries, 'adhocKeys' | 'insertTicket' | 'insertWorkItem' | 'updateWorkItem'>;
}

function nextKey(work: Pick<WorkQueries, 'adhocKeys'>): string {
  return nextAdhocKey(work.adhocKeys());
}

function writeInsert(work: Pick<WorkQueries, 'insertTicket' | 'insertWorkItem'>, insert: AdhocInsert): { ticket: Ticket; item: WorkItem } {
  const ticket = work.insertTicket(insert.ticket);

  return { ticket, item: work.insertWorkItem({ ticketId: ticket.id, ...insert.item }) };
}

function writeAdhoc(store: AdhocStore, changes: AdhocChanges): number {
  const { item } = writeInsert(store.work, changes.insert);

  if (changes.set !== null) {
    store.work.updateWorkItem(item.id, changes.set);
  }

  return item.id;
}

/** A standalone session's work item, which the caller starts its session in. */
export function applyNewSession(store: AdhocStore, event: NewSessionEvent, project: string, harnessRefusal: string | null, now: number): Applied<never> {
  const outcome = newSession({ key: nextKey(store.work), project, harnessRefusal }, event, now);

  return 'refused' in outcome ? outcome : { made: { workItemId: writeAdhoc(store, outcome.changes) }, fact: null };
}

/** Loads a standalone session's work item and ticket, and writes the title the event gives them, if any. */
export function applyConversationTitle(work: Pick<WorkQueries, 'workItem' | 'ticket' | 'updateTicket' | 'updateWorkItem'>, sessions: Pick<SessionQueries, 'sessionsFor'>, replied: (sessionId: string) => boolean, event: ConversationTitleEvent): void {
  const item = work.workItem(event.workItemId);
  const ticket = item === null ? null : work.ticket(item.ticketId);
  const all = sessions.sessionsFor(event.workItemId);
  const current = all.at(-1);
  const naming = event.sessionId === undefined ? null
    : namingSession(all, replied)?.id === event.sessionId ? 'initial'
    : current?.kind === 'task' && current.id === event.sessionId ? 'current' : 'other';
  const changes = conversationTitle({ item, ticket, sessionName: item === null || ticket === null ? '' : sessionName('task', item, ticket), naming }, event);

  if (changes !== null) {
    work.updateTicket(changes.ticket.id, { title: changes.ticket.title });
    work.updateWorkItem(changes.workItem.id, changes.workItem.patch);
  }
}
