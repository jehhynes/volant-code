// The page's routes for a handoff to another harness: its preview and the handoff itself, on the work item the page shows.
import { t } from '@volant/shared/language/serverTexts';
import { HANDOFF, HANDOFF_PREVIEW } from '@volant/shared/routes/handoffRoutes';
import type { Handoff } from '@volant/shared/routes/handoffRoutes';
import { pageClosed } from '../access/pageScopes.js';
import { operationKey, record, repeated } from '../routes/operations.js';
import type { Operations } from '../routes/operations.js';
import { handleWorkItemRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import type { Handoffs } from './handoff.js';

export interface HandoffRouteDeps {
  handoffs: Pick<Handoffs, 'preview' | 'continue'>;
  /** The stored operations, so a repeated continue starts nothing more. */
  operations: Operations;
  /** Who holds page key `key`: its sign-in, or null for a key no open page holds. */
  actor(key: string): string | null;
  /** Opens a work item on the page that holds `key`, as its `select` does. */
  show(key: string, workItemId: number): void;
  /** What the page that holds `key` shows, as text to compare; null for no page. */
  shown(key: string): string | null;
  /** Sends each page its work item's entry again. */
  workItemChanged(): void;
  now(): number;
}

export function handoffRoutes(deps: HandoffRouteDeps): RouteHandler[] {
  // A continue while it waits for the stop, by sign-in and `opId`, so a page's retry waits for the same start.
  const starting = new Map<string, { input: string; reply: Promise<ReplyTo<typeof HANDOFF>> }>();
  const operation = (actor: string, opId: string, workItemId: number, { harness, model, note, effort, speed, mode, permissionMode, revision }: Omit<Handoff, 'scopeGen' | 'opId'>) =>
    operationKey(actor, 'handoff', opId, [workItemId, harness, model, note?.trim() || null, effort ?? null, speed ?? null, mode ?? null, permissionMode ?? null, revision ?? null]);

  return [
    handleWorkItemRoute(HANDOFF_PREVIEW, async ({ note }, { workItemId }) => {
      const preview = await deps.handoffs.preview(workItemId, note?.trim() || null);

      return 'refused' in preview ? { status: 409, body: { error: preview.refused } } : { status: 200, body: preview };
    }),
    // Shows the new session on the page, unless it chose another work item or session while the continue waited for the stop. A repeated `opId`
    // of the same sign-in answers the first session, also from a page reconnected under a new key.
    handleWorkItemRoute(
      HANDOFF,
      async (input, { key, workItemId }) => {
        const { opId, harness, model, note, effort, speed, mode, permissionMode, revision } = input;
        const actor = deps.actor(key)!;
        const kept = operation(actor, opId, workItemId, input);
        const waiting = starting.get(`${actor} ${opId}`);

        if (waiting !== undefined) {
          return waiting.input === kept.input ? waiting.reply : { status: 409, body: { error: t('app.operationReused.error') } };
        }

        const reply = (async (): Promise<ReplyTo<typeof HANDOFF>> => {
          const before = deps.shown(key);
          const made = await deps.handoffs.continue(workItemId, harness, model, note?.trim() || null, (sessionId) => record(deps.operations, kept, { workItemId, sessionId }, deps.now()), {
            ...(effort === undefined ? {} : { effort }),
            ...(speed === undefined ? {} : { speed }),
            ...(mode === undefined ? {} : { mode }),
            ...(permissionMode === undefined ? {} : { permissionMode }),
          }, revision);

          if ('refused' in made) {
            return { status: 409, body: { error: made.refused } };
          }

          if (deps.shown(key) === before) {
            deps.show(key, workItemId);
          }

          deps.workItemChanged();
          return { status: 200, body: { workItemId, sessionId: made.sessionId } };
        })();

        starting.set(`${actor} ${opId}`, { input: kept.input, reply });

        try {
          return await reply;
        } finally {
          starting.delete(`${actor} ${opId}`);
        }
      },
      {
        // The sign-in and a repeat before the scope generation is checked, since a page that reconnects retries under a new key and scope generation.
        before: (input, { key }, shown) => {
          const actor = deps.actor(key);

          if (actor === null) {
            return pageClosed();
          }

          return shown?.workItemId == null ? undefined : (repeated<{ workItemId: number; sessionId: string }>(deps.operations, operation(actor, input.opId, shown.workItemId, input)) ?? undefined);
        },
      },
    ),
  ];
}
