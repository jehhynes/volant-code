import { builtInSource } from '@volant/domain/sources/builtInSources';
import { NEW_SESSION_TITLE } from '@volant/domain/transitions/adhoc';
import type { FlowEvent, FlowResult } from '../flow/flow.js';
import type { WorkQueries } from '../db/work.js';

/**
 * Titles a standalone conversation: with the name its harness gives it, and until then with a short label from its first message, sent
 * to the flow only while the conversation still has the new session's title.
 */
export function conversationTitles(work: Pick<WorkQueries, 'workItem' | 'ticket'>, send: (event: FlowEvent) => FlowResult) {
  return {
    harnessTitle(workItemId: number, title: string, origin: 'harness-manual' | 'harness-auto', sessionId: string): void {
      send({ type: 'conversation-title', workItemId, text: title, origin, sessionId });
    },
    messageAdded(workItemId: number, text: string): void {
      const item = work.workItem(workItemId);
      const ticket = item === null ? null : work.ticket(item.ticketId);

      if (ticket !== null && builtInSource(ticket.source)?.conversationTitles === true && ticket.title === NEW_SESSION_TITLE && item?.interactive) {
        send({ type: 'conversation-title', workItemId, text });
      }
    },
  };
}
