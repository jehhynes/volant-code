// Start in another environment (docs/multi-environment.md § Starting a ticket in another environment): the page sends the chosen environment
// a ticket of the managing environment's row, which that environment looks up, starts and tells the managing environment of.
import type { Route } from './route.js';
import type { Schema } from './schema.js';
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import { absentOr, arrayOf, expecting, nullOr, numberSchema, objectOf, oneOf, opIdSchema, stringSchema, textUpTo } from './schema.js';
import { modelPreferenceSchema } from '../models.js';
import type { ModelPreference } from '../models.js';
import { sessionFilesSchema } from './newSessionRoutes.js';
import type { SessionFile } from './newSessionRoutes.js';
import { MAX_INPUT_CHARS } from './workItemActionRoutes.js';

/** What the managing environment's triage of a ticket gave, which a start in another environment keeps. */
export interface TicketTriage {
  readonly playbook: string;
  /** What triage read of the ticket, which fills the playbook's prompt. */
  readonly context: string | null;
  readonly immediacy: 'URGENT' | 'BLOCKING' | 'NON-BLOCKING' | null;
  readonly severity: 'HIGH' | 'MED' | 'LOW' | null;
  /** The URL of the page or comment the operator reads first. */
  readonly focus: string | null;
  /** The links found in the ticket's text. */
  readonly links: readonly { readonly label: string; readonly target: string }[];
}

export const ticketTriageSchema: Schema<TicketTriage> = objectOf<TicketTriage>({
  playbook: stringSchema,
  context: nullOr(stringSchema),
  immediacy: nullOr(oneOf('URGENT', 'BLOCKING', 'NON-BLOCKING')),
  severity: nullOr(oneOf('HIGH', 'MED', 'LOW')),
  focus: nullOr(stringSchema),
  links: arrayOf(objectOf<{ label: string; target: string }>({ label: stringSchema, target: stringSchema })),
});

export type StartTicket = {
  /** The request ID the page creates; a repeat of it answers the first start. */
  opId: string;
  project: string;
  /** The source's settings key and kind, which the chosen environment must hold alike. */
  source: string;
  kind: string;
  sourceKey: string;
  url: string;
  /** The playbook the managing environment's row showed; `playbook` shares its namespace. */
  shown: string | null;
  playbook: string;
  triage: TicketTriage | null;
  /** The whole prompt, as the start draft showed it. */
  prompt: string;
  /** The harness and model chosen for this start (absent fields inherited). */
  model?: ModelPreference | null;
  /** Saved under the work item, with an `@` mention of each appended to the prompt. */
  files?: SessionFile[];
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
    'Expected {opId, project, source, kind, sourceKey, url, shown, playbook, triage, prompt, model?, files?}.',
    objectOf<StartTicket>({
      opId: opIdSchema,
      project: stringSchema,
      source: stringSchema,
      kind: stringSchema,
      sourceKey: stringSchema,
      url: stringSchema,
      shown: nullOr(stringSchema),
      playbook: stringSchema,
      triage: nullOr(ticketTriageSchema),
      prompt: textUpTo(MAX_INPUT_CHARS),
      model: absentOr(nullOr(modelPreferenceSchema)),
      files: absentOr(sessionFilesSchema),
    }),
  ),
  response: objectOf<TicketStarted>({ workItemId: numberSchema }),
  access: { localOnly: false, scope: 'page', project: { key: 'project' } },
  timeoutMs: COMMAND_MS,
};
