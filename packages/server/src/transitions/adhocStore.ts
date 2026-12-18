import { conversationTitle, newSession, nextAdhocKey, prompt } from '@volant/domain/transitions/adhoc';
import type { AdhocChanges, AdhocInsert, ConversationTitleEvent, NewSessionEvent, PromptEvent, TitleRecords } from '@volant/domain/transitions/adhoc';
import { sessionName } from '@volant/domain/transitions/sessionStart';
import type { CommandFact } from '@volant/domain/transitions/commandHistory';
import type { Applied, SourceCommands } from '@volant/domain/transitions/domain';
import type { WorkQueries } from '../db/work.js';
import type { SessionQueries } from '../db/sessions.js';
import type { Ticket, WorkItem, Harness, Session } from '@volant/domain/model';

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

/** A typed prompt in `project`; `harnessRefusal` says why the chosen harness cannot take it, or is null. */
export function applyPrompt(store: AdhocStore, event: PromptEvent, project: string, harnessRefusal: string | null, now: number): Applied<CommandFact> {
  const outcome = prompt({ key: nextKey(store.work), project, harnessRefusal }, event, now);

  return 'refused' in outcome ? outcome : { made: { workItemId: writeAdhoc(store, outcome.changes) }, fact: outcome.fact };
}

/** What a prompt reads besides the store: the time, the project it is made in, and why the chosen harness cannot take it, or null. */
export interface PromptContext {
  now: number;
  project: string;
  harnessRefusal(harness: Harness | undefined): string | null;
}

/** The ad-hoc source's operator commands the flow applies by their event's type: a typed prompt. The log keeps no prompt. */
export const ADHOC_COMMANDS: SourceCommands<PromptEvent, AdhocStore, PromptContext, CommandFact> = {
  adhoc: {
    apply: (store, event, { now, project, harnessRefusal }) => applyPrompt(store, event, project, harnessRefusal(event.harness), now),
  },
};

/** A standalone session's work item, which the caller starts its session in. */
export function applyNewSession(store: AdhocStore, event: NewSessionEvent, project: string, harnessRefusal: string | null, now: number): Applied<never> {
  const outcome = newSession({ key: nextKey(store.work), project, harnessRefusal }, event, now);

  return 'refused' in outcome ? outcome : { made: { workItemId: writeAdhoc(store, outcome.changes) }, fact: null };
}

/**
 * Where the event's session stands among the work item's sessions other than children, ordered current last: it continues one that started
 * before it and had a conversation, which a session that failed to start, and was retried, did not. Null when the event names none.
 */
function titleSession(sessions: readonly Session[], sessionId: string | undefined): TitleRecords['session'] {
  const own = sessions.filter((one) => one.kind !== 'child');
  const self = own.find((one) => one.id === sessionId);

  if (sessionId === undefined) return null;
  return { current: self !== undefined && own.at(-1) === self, continues: self !== undefined && own.some((one) => one.startedAt < self.startedAt && one.nativeSessionId !== null) };
}

/** Loads a standalone session's work item and ticket, and writes the title the event gives them, if any. */
export function applyConversationTitle(work: Pick<WorkQueries, 'workItem' | 'ticket' | 'updateTicket' | 'updateWorkItem'>, sessions: Pick<SessionQueries, 'sessionsFor'>, event: ConversationTitleEvent): void {
  const item = work.workItem(event.workItemId);
  const ticket = item === null ? null : work.ticket(item.ticketId);
  const session = titleSession(event.sessionId === undefined ? [] : sessions.sessionsFor(event.workItemId), event.sessionId);
  const changes = conversationTitle({ item, ticket, sessionName: item === null || ticket === null ? '' : sessionName('task', item, ticket), session }, event);

  if (changes !== null) {
    work.updateTicket(changes.ticket.id, { title: changes.ticket.title });
    work.updateWorkItem(changes.workItem.id, changes.workItem.patch);
  }
}
