// Start in another environment, on the chosen environment (docs/multi-environment.md § Starting a ticket in another environment).
import { START_TICKET } from '@volant/shared/routes/startTicketRoutes';
import type { TicketStarted } from '@volant/shared/routes/startTicketRoutes';
import type { TicketLookup } from '@volant/domain/contract/source';
import { manages } from '@volant/domain/settings/settings';
import type { Settings } from '@volant/domain/settings/settings';
import type { Ticket } from '@volant/domain/model';
import { pageClosed } from '../access/pageScopes.js';
import { AttachmentError, firstMessageFiles } from '../new-session/firstMessageFiles.js';
import { operationKey, record, repeated } from '../routes/operations.js';
import type { Operations } from '../routes/operations.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import type { FlowEvent, FlowResult } from '../flow/flow.js';
import type { NoticeFields } from '../db/link.js';
import type { ModelPreference } from '@volant/shared/models';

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
  /** The folder a start's files are saved in; the upload folder when left out. */
  uploadDir?: string;
}

/** A model choice that sets nothing is none. */
const choiceOf = (model: ModelPreference | null | undefined): ModelPreference | null => (model == null || Object.keys(model).length === 0 ? null : model);

const refused = (error: string): RouteReply<TicketStarted> => ({ status: 409, body: { error } });

/** The `start-ticket` route. */
export function startTicketRoutes(deps: StartTicketDeps): RouteHandler[] {
  return [
    handleRoute(START_TICKET, async (input, { key }) => {
      const actor = deps.actor(key);

      if (actor === null) {
        return pageClosed();
      }

      // A success is kept by sign-in and request ID in the transaction that made the work item, so a repeat answers it; a refusal is not kept.
      const operation = operationKey(actor, 'start-ticket', input.opId, [input.project, input.source, input.kind, input.sourceKey, input.url, input.shown, input.playbook, input.triage, input.prompt, choiceOf(input.model), input.files ?? []]);
      const earlier = repeated<TicketStarted>(deps.operations, operation);

      if (earlier !== null) {
        return earlier;
      }

      const settings = deps.settings();
      const project = settings.projects[input.project];

      if (project === undefined) {
        return refused(`This machine does not run ${input.project}, so it cannot start work on the ticket. Add ${input.project} with New project… in its Settings.`);
      }

      // `managedBy` is required once a second environment runs the project, so every environment names the same manager.
      if (manages(settings.projects, input.project, deps.environment())) {
        return refused(project.managedBy === null ? `${project.name}'s General page in Settings here leaves out its managing environment; name it before starting work on its tickets here.` : `This environment manages ${project.name}, so start the work item here.`);
      }

      if (settings.sources[input.source]?.kind !== input.kind) {
        return refused(`This environment has no ${input.kind} source named ${input.source}.`);
      }

      if (settings.sources[input.source]!.project !== input.project) {
        return refused(`This machine's source ${input.source} is in ${settings.sources[input.source]!.project}, not ${input.project}, so it cannot start work on the ticket.`);
      }

      const looked = await deps.withLookup(input.source, input.url, (lookup): RouteReply<TicketStarted> => {
        if ('missing' in lookup) return refused(`${input.url} was not found.`);

        const { ticket } = lookup;

        if (ticket.sourceKey !== input.sourceKey) return refused(`The lookup answered for ${ticket.ref}, not ${input.sourceKey}.`);
        if (!ticket.assigned) return refused(`${ticket.ref} is not assigned to you, so work on it cannot start.`);
        if (lookup.assignmentKey === null) return refused(`The ${input.source} source gives ${ticket.ref} no assignment key, so work on it can start only in its managing environment.`);

        const owner = deps.ticketByUrl(ticket.url);

        if (owner !== null && owner.source !== input.source) return refused(`${ticket.ref} belongs to the ${owner.source} source here.`);

        const attachments = firstMessageFiles(input.files ?? [], input.prompt, deps.now(), deps.uploadDir);
        let made: number | null = null;
        let result: FlowResult;

        try {
          result = deps.send({ type: 'start-ticket', project: input.project, source: input.source, ticket, playbook: input.playbook, triage: input.triage, shown: input.shown, choice: choiceOf(input.model), prompt: attachments.prompt }, (done) => {
            made = done.made?.workItemId ?? null;

            if (made !== null) {
              record(deps.operations, operation, { workItemId: made }, deps.now());
              deps.enqueue({ project: input.project, source: input.source, sourceKey: ticket.sourceKey, url: ticket.url, key: lookup.assignmentKey! });
            }
          });
        } catch (error) {
          attachments.discard();
          if (!(error instanceof AttachmentError)) throw error;
          return refused(error.message);
        }

        if (result.refused !== null) attachments.discard();
        return result.refused !== null ? refused(result.refused) : made === null ? refused('Work on the ticket was not started.') : { status: 200, body: { workItemId: made } };
      }, (): RouteReply<TicketStarted> | null => repeated<TicketStarted>(deps.operations, operation));

      if ('error' in looked) {
        return refused(looked.retry ? `The ticket could not be looked up, so nothing started: ${looked.error}` : looked.error);
      }

      if (looked.value.status === 200) {
        deps.sent();
      }

      return looked.value;
    }),
  ];
}
