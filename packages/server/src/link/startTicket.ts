// Start in another environment, on the chosen environment (docs/multi-environment.md § Starting a ticket in another environment).
import { START_TICKET } from '@volant/shared/routes/startTicketRoutes';
import type { TicketStarted } from '@volant/shared/routes/startTicketRoutes';
import type { TicketLookup } from '@volant/domain/contract/source';
import type { Settings } from '@volant/domain/settings/settings';
import type { Ticket } from '@volant/domain/model';
import { pageClosed } from '../access/pageScopes.js';
import { OPERATION_REUSED, operationKey, record } from '../routes/operations.js';
import type { OperationKey } from '../routes/operations.js';
import type { Operations } from '../routes/operations.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import type { FlowEvent, FlowResult } from '../flow/flow.js';
import type { NoticeFields } from '../db/link.js';

export interface StartTicketDeps {
  settings(): Pick<Settings, 'projects' | 'sources'>;
  /** This environment's ID. */
  environment(): string;
  /** Looks the ticket up through the source and applies the answer before the next read of that source. */
  withLookup<T>(source: string, url: string, apply: (lookup: Exclude<TicketLookup, { error: string }>) => T, settled?: () => T | null): Promise<{ value: T } | { error: string; retry: boolean }>;
  /** The stored ticket at a URL, whichever source owns it. */
  ticketByUrl(url: string): Pick<Ticket, 'source'> | null;
  /** Applies a flow event; `done` runs in its transaction once it applied. */
  send(event: FlowEvent, done: (result: FlowResult) => void): FlowResult;
  /** Queues the notice in the caller's transaction (`LinkSender.enqueue`); `sent` sends the waiting ones after it. */
  enqueue(fields: NoticeFields): void;
  sent(): void;
  operations: Operations;
  actor(key: string): string | null;
  now(): number;
}

const refused = (error: string): RouteReply<TicketStarted> => ({ status: 409, body: { error } });

/**
 * The answer kept for a request ID: a start's work item, or a refusal of the ticket as its lookup found it, so a repeat after a lost answer never
 * starts a later assignment; null for none. Other input under the same request ID is refused.
 */
function kept(operations: Operations, key: OperationKey): RouteReply<TicketStarted> | null {
  const earlier = operations.find(key.actor, key.command, key.opId);

  if (earlier === null) {
    return null;
  }

  if (earlier.input !== key.input) {
    return refused(OPERATION_REUSED);
  }

  const result = JSON.parse(earlier.result) as TicketStarted | { refused: string };

  return 'refused' in result ? refused(result.refused) : { status: 200, body: result };
}

/** The `start-ticket` route. */
export function startTicketRoutes(deps: StartTicketDeps): RouteHandler[] {
  return [
    handleRoute(START_TICKET, async (input, { key }) => {
      const actor = deps.actor(key);

      if (actor === null) {
        return pageClosed();
      }

      // A success is kept by sign-in and request ID in the transaction that made the work item; a refusal is not kept, so a retry runs again.
      const operation = operationKey(actor, 'start-ticket', input.opId, [input.project, input.source, input.kind, input.sourceKey, input.url, input.shown, input.playbook, input.guidance]);
      const earlier = kept(deps.operations, operation);

      if (earlier !== null) {
        return earlier;
      }

      if (input.check === true) {
        return { status: 404, body: { error: 'This environment has no record of that start. Look for its work item there before you dismiss it.' } };
      }

      const settings = deps.settings();
      const project = settings.projects[input.project];

      if (project === undefined) {
        return refused(`This environment does not run project ${input.project}.`);
      }

      // `managedBy` is required once a second environment runs the project, so every environment names the same manager.
      if (project.managedBy === null || project.managedBy.id === deps.environment()) {
        return refused(project.managedBy === null ? `Settings › Projects here leaves out the managing environment of ${project.name}; name it before starting its tickets here.` : `This environment manages ${project.name}, so Start runs the ticket here.`);
      }

      if (settings.sources[input.source]?.kind !== input.kind) {
        return refused(`This environment has no ${input.kind} source named ${input.source}.`);
      }

      // A refusal of the ticket as the lookup found it is kept, so a repeat answers it; a failed lookup is not.
      const final = (error: string): RouteReply<TicketStarted> => (record(deps.operations, operation, { refused: error }, deps.now()), refused(error));
      const looked = await deps.withLookup(input.source, input.url, (lookup): RouteReply<TicketStarted> => {
        if ('missing' in lookup) return final(`${input.url} was not found.`);

        const { ticket } = lookup;

        if (ticket.sourceKey !== input.sourceKey) return final(`The lookup answered for ${ticket.ref}, not ${input.sourceKey}.`);
        if (!ticket.assigned) return final(`${ticket.ref} is not assigned to you, so it cannot start.`);
        if (lookup.assignmentKey === null) return final(`The ${input.source} source gives ${ticket.ref} no assignment key, so it can start only in its managing environment.`);

        const owner = deps.ticketByUrl(ticket.url);

        if (owner !== null && owner.source !== input.source) return final(`${ticket.ref} belongs to the ${owner.source} source here.`);

        let made: number | null = null;
        const result = deps.send({ type: 'start-ticket', source: input.source, ticket, playbook: input.playbook, shown: input.shown, guidance: input.guidance }, (done) => {
          made = done.made?.workItemId ?? null;

          if (made !== null) {
            record(deps.operations, operation, { workItemId: made }, deps.now());
            deps.enqueue({ project: input.project, source: input.source, sourceKey: ticket.sourceKey, url: ticket.url, key: lookup.assignmentKey! });
          }
        });

        return result.refused !== null ? final(result.refused) : made === null ? refused('The ticket was not started.') : { status: 200, body: { workItemId: made } };
      }, () => kept(deps.operations, operation));

      if ('error' in looked) {
        return looked.retry ? { status: 503, body: { error: `The ticket could not be looked up, so nothing started: ${looked.error}` } } : refused(looked.error);
      }

      if (looked.value.status === 200) {
        deps.sent();
      }

      return looked.value;
    }),
  ];
}
