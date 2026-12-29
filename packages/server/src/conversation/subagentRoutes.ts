// The page's reads of a session's harness-native subagents: its harness reads its CLI's own files past what it already read, and nothing is
// stored.
import { t } from '@volant/shared/language/serverTexts';
import { boundSubagent, clip, SUBAGENT_ERROR_CHARS } from '@volant/domain/conversation/subagents';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { SUBAGENT_CONVERSATION, SUBAGENTS } from '@volant/shared/routes/subagentRoutes';
import { handleWorkItemRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

export interface SubagentRouteDeps {
  /** The work item's sessions, current, earlier and child alike. */
  sessionsFor(workItemId: number): readonly Session[];
  /** A harness by its ID. */
  harness(id: string): Pick<HarnessKind, 'subagents' | 'subagentConversation'> | undefined;
}

const refused = (error: string) => ({ status: 409 as const, body: { error: clip(error, SUBAGENT_ERROR_CHARS) } });

/** The subagent routes: each answers only for a session of the page's shown work item, which the router checked. */
export function subagentRoutes(deps: SubagentRouteDeps): RouteHandler[] {
  /** The session `of` of the shown work item, with its harness; why not. */
  const owner = (workItemId: number, of: string): { session: Session; harness: Pick<HarnessKind, 'subagents' | 'subagentConversation'> } | { error: string } => {
    const session = deps.sessionsFor(workItemId).find((one) => one.id === of);
    const harness = session === undefined ? undefined : deps.harness(session.harness);

    return session === undefined ? { error: t('session.notOfItem.error') } : harness === undefined ? { error: t('session.harnessUnknown.error', { harness: session.harness }) } : { session, harness };
  };

  return [
    handleWorkItemRoute(SUBAGENTS, async ({ of }, scope) => {
      const found = owner(scope.workItemId, of);

      if ('error' in found) return refused(found.error);

      const read = await found.harness.subagents(found.session);

      if (!Array.isArray(read)) return refused(read.error);

      return scope.recheck() ?? { status: 200, body: { subagents: read.map(boundSubagent) } };
    }),
    handleWorkItemRoute(SUBAGENT_CONVERSATION, async ({ of, id, after }, scope) => {
      const found = owner(scope.workItemId, of);

      if ('error' in found) return refused(found.error);

      const read = await found.harness.subagentConversation(found.session, id, after);

      return 'error' in read ? refused(read.error) : (scope.recheck() ?? { status: 200, body: read });
    }),
  ];
}
