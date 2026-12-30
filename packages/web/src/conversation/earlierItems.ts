// Show earlier messages: reads the page of the conversation's items before the oldest the page holds into the
// session slice.
import { CONVERSATION_HISTORY } from '@volant/shared/routes/conversationRoutes';
import type { Route as Declared } from '@volant/shared/routes/route';
import type { Called } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Answer } from '../connection/request.js';
import { t } from '../language/pageTexts.js';
import type { SessionSlice } from './sessionSlice.js';
import { keyText } from '../connection/environment.js';

/** Calls a declared route (call.ts) with the page key. */
export type CallRoute = <I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>) => Promise<Called<O, Answer>>;

/** The reader of earlier items, over the page key (connection slice) and the session shown (session slice), whose `earlier` write it gives them. */
export function earlierItems(callRoute: CallRoute, connection: Pick<ConnectionSlice, 'key'>, session: Pick<SessionSlice, 'get' | 'scope' | 'session' | 'items' | 'earlier' | 'earlierFailed'>) {
  return {
    /** Reads the page of items before the oldest the page holds; whether it added any. */
    async read(): Promise<boolean> {
      const oldest = session.items()[0];
      const current = session.session();

      if (current === null) {
        return false;
      }

      const place = () => `${keyText(connection.key())} ${session.scope()?.scopeGen} ${session.session()?.id} ${session.get().hellos}`;
      const shown = place();
      const answer = await callRoute(CONVERSATION_HISTORY, { scopeGen: session.scope()?.scopeGen ?? -1, sessionId: current.id, before: session.get().cursor ?? oldest?.id ?? null });

      // A page that moved on or started again meanwhile never takes the history of what it showed before.
      if (shown !== place()) {
        return false;
      }

      if ('value' in answer) {
        const before = session.items().length;

        session.earlier(answer.value.items, answer.value.more, answer.value.chapters, answer.value.cursor);
        return session.items().length > before;
      }

      session.earlierFailed(String(answer.failed.body['error'] ?? t('common.noReason.error')));
      return false;
    },
  };
}

export type EarlierItems = ReturnType<typeof earlierItems>;
