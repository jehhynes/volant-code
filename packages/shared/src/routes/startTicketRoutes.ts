// Start in another environment (docs/multi-environment.md § Starting a ticket in another environment): the page sends the chosen environment
// a ticket of the managing environment's row, which that environment looks up, starts and tells the managing environment of.
import type { Route } from './route.js';
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import { absentOr, expecting, nullOr, numberSchema, objectOf, opIdSchema, stringSchema, textUpTo } from './schema.js';
import { modelPreferenceSchema } from '../models.js';
import type { ModelPreference } from '../models.js';
import { sessionModeSchema } from '../sessionMode.js';
import type { SessionMode } from '../sessionMode.js';
import { MAX_INPUT_CHARS } from './workItemActionRoutes.js';

export type StartTicket = {
  /** The request ID the page creates; a repeat of it answers the first start. */
  opId: string;
  project: string;
  /** The source's settings key and kind, which the chosen environment must hold alike. */
  source: string;
  kind: string;
  sourceKey: string;
  url: string;
  /** The playbook the managing environment's row showed; a chosen `playbook` shares its namespace. */
  shown: string | null;
  /** The operator's choice; null to triage first, whose success starts the work item. */
  playbook: string | null;
  guidance: string | null;
  /** The harness and model chosen for this start (absent fields inherited); sent only to an environment that names `start-choice`. */
  model?: ModelPreference | null;
  /** The mode an earlier page chose for this start; the page no longer sends one. An environment on an earlier build drops it and runs its harness's setting. */
  mode?: SessionMode | null;
};

export interface TicketStarted {
  workItemId: number;
}

/**
 * Looks the ticket up through the source and, while it is assigned, starts it in this environment and queues the notice to the managing
 * environment. 409 with the reason for a refusal or a failed lookup, which changes nothing. A repeated `opId`
 * of the same sign-in answers the first start, also after a restart, and 409 with other fields.
 */
export const START_TICKET: Route<StartTicket, TicketStarted> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}start-ticket`,
  input: expecting(
    'Expected {opId, project, source, kind, sourceKey, url, shown, playbook, guidance, model?, mode?}.',
    objectOf<StartTicket>({
      opId: opIdSchema,
      project: stringSchema,
      source: stringSchema,
      kind: stringSchema,
      sourceKey: stringSchema,
      url: stringSchema,
      shown: nullOr(stringSchema),
      playbook: nullOr(stringSchema),
      guidance: nullOr(textUpTo(MAX_INPUT_CHARS)),
      model: absentOr(nullOr(modelPreferenceSchema)),
      mode: absentOr(nullOr(sessionModeSchema)),
    }),
  ),
  response: objectOf<TicketStarted>({ workItemId: numberSchema }),
  access: { localOnly: false, scope: 'page', project: { key: 'project' } },
  timeoutMs: COMMAND_MS,
};
