import { isSession } from '@volant/domain/sources/builtInSources';
import { NEW_SESSION_TITLE } from '@volant/domain/transitions/adhoc';
import type { FlowEvent, FlowResult } from '../flow/flow.js';
import type { WorkQueries } from '../db/work.js';

/**
 * Titles a session work item after a session that may name it (`conversationTitle`): the name given it in its harness (its title report names it in the report's own transaction), and
 * until then a short label from its first message, sent to the flow only while the work item still has the new session's title and no name.
 */
export function conversationTitles(work: Pick<WorkQueries, 'workItem' | 'ticket'>, send: (event: FlowEvent) => FlowResult) {
  return {
    harnessTitle(workItemId: number, title: string, sessionId: string): void {
      send({ type: 'conversation-title', workItemId, text: title, origin: 'harness-manual', sessionId });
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
