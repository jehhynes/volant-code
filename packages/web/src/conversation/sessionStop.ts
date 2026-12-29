// Stop session in the note of an earlier session still running beside the current one.
import { SESSION_STOP } from '@volant/shared/routes/sessionInputRoutes';
import { t } from '../language/pageTexts.js';
import type { Toast } from '../shell/toast.js';
import type { CallRoute } from './earlierItems.js';
import type { SessionSlice } from './sessionSlice.js';

/** Gives the command that stops an earlier session still running. */
export function sessionStop(deps: { callRoute: CallRoute; session: Pick<SessionSlice, 'scope'>; newOp(): string; toast: Pick<Toast, 'refuse'> }) {
  return {
    /** Stops the earlier session shown while it still runs beside the current one; a refusal says why in the toast. */
    async stop(sessionId: string): Promise<void> {
      const answer = await deps.callRoute(SESSION_STOP, { scopeGen: deps.session.scope()?.scopeGen ?? -1, opId: deps.newOp(), sessionId });

      deps.toast.refuse('value' in answer ? null : String(answer.failed.body['error'] ?? t('conversation.stop.failed.error', { status: String(answer.failed.status) })));
    },
  };
}

export type SessionStop = ReturnType<typeof sessionStop>;
