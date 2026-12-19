import { isSession } from '@volant/domain/sources/builtInSources';
import { NEW_SESSION_TITLE } from '@volant/domain/transitions/adhoc';
import type { FlowEvent, FlowResult } from '../flow/flow.js';
import type { WorkQueries } from '../db/work.js';

/**
 * Titles a session work item after the session that names it: the name its harness gives it or its reply's `[title: …]` line gives it, and
 * until then a short label from its first message, sent to the flow only while the work item still has the new session's title and no name.
 */
export function conversationTitles(work: Pick<WorkQueries, 'workItem' | 'ticket'>, send: (event: FlowEvent) => FlowResult) {
  return {
    harnessTitle(workItemId: number, title: string, origin: 'harness-manual' | 'harness-auto', sessionId: string): void {
      send({ type: 'conversation-title', workItemId, text: title, origin, sessionId });
    },
    sessionTitled(workItemId: number, sessionId: string, title: string): void {
      send({ type: 'conversation-title', workItemId, text: title, origin: 'reply', sessionId });
    },
    messageAdded(workItemId: number, sessionId: string, text: string): void {
      const item = work.workItem(workItemId);
      const ticket = item === null ? null : work.ticket(item.ticketId);

      if (item !== null && ticket !== null && isSession(item, ticket) && ticket.title === NEW_SESSION_TITLE && item.titleOrigin == null) {
        send({ type: 'conversation-title', workItemId, text, sessionId });
      }
    },
  };
}
