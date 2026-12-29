// A chapter's tool calls, read from its harness's record when the page opens the chapter's calls line (`conversation-tool-calls`).
import { CONVERSATION_TOOL_CALLS } from '@volant/shared/routes/conversationRoutes';
import type { ToolCallsPage } from '@volant/shared/routes/conversationRoutes';
import { t } from '../language/pageTexts.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { keyText } from '../connection/environment.js';
import type { CallRoute } from './earlierItems.js';
import type { SessionSlice } from './sessionSlice.js';

/** A page of a chapter's calls, or why it was not read, such as a busy transcript, which a Retry reads again. */
export type ToolCallsRead = ToolCallsPage | { error: string };

/** The reader of a chapter's calls in the session shown, over the page key (connection slice) and the session slice. */
export function toolCalls(callRoute: CallRoute, connection: Pick<ConnectionSlice, 'key'>, session: Pick<SessionSlice, 'scope' | 'session'>) {
  const shown = (): string => `${keyText(connection.key())} ${session.scope()?.scopeGen} ${session.session()?.id}`;

  return {
    /**
     * Reads the newest calls of chapter `chapterId` with `before` null, else those before the call `before` counts from the oldest; null when
     * the page shows another session by the time it answers.
     */
    async read(chapterId: string, before: number | null): Promise<ToolCallsRead | null> {
      const current = session.session();

      if (current === null) {
        return null;
      }

      const asked = shown();
      const answer = await callRoute(CONVERSATION_TOOL_CALLS, { scopeGen: session.scope()?.scopeGen ?? -1, sessionId: current.id, chapterId, before });

      if (asked !== shown()) {
        return null;
      }

      return 'value' in answer ? answer.value : { error: typeof answer.failed.body['error'] === 'string' ? answer.failed.body['error'] : t('conversation.calls.unread.error') };
    },
  };
}

export type ToolCalls = ReturnType<typeof toolCalls>;
