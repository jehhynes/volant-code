// The start draft of the work item the page shows (startDraft.tsx): what its Playbook and Model and
// harness chips offer, and the prompt a playbook would send.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, expecting, integerSchema, nullOr, numberSchema, objectOf, stringSchema, trueSchema } from './schema.js';
import { modelPreferenceSchema } from '../models.js';
import type { ModelPreference } from '../models.js';
import { sessionModeSchema } from '../sessionMode.js';
import type { SessionMode } from '../sessionMode.js';
import { ticketTriageSchema } from './startTicketRoutes.js';
import type { TicketTriage } from './startTicketRoutes.js';

/** A playbook a start may run, with what its Run as gives: its harness, else the default harness, and its model, effort and speed. */
export interface StartPlaybook {
  readonly name: string;
  readonly runAs: ModelPreference;
}

export interface StartDraft {
  /** The playbook triage chose; null for an ad-hoc work item. */
  readonly playbook: string | null;
  /** The playbooks the start may run, triage's among them; empty for an ad-hoc work item. */
  readonly playbooks: readonly StartPlaybook[];
  /** What an ad-hoc work item runs with: its own harness, model, effort and speed; null for a playbook's work item. */
  readonly own: ModelPreference | null;
  /** The mode kept for the work item's next session, as New session's form chose for an ad-hoc one; null or absent for its harness's setting. */
  readonly mode?: SessionMode | null;
  /** A queued work item's pending model choice, which Change start… shows; null or absent for none. */
  readonly startChoice?: ModelPreference | null;
  /** A queued work item's pending guidance, which Change start… shows; null or absent for none. */
  readonly guidance?: string | null;
  /** The asked playbook's template filled for the work item's ticket, as its task session would get it before the guidance; null for none. */
  readonly prompt: string | null;
  /** What triage gave, which a start in another environment sends there; null without a triage, absent from an environment too old to send it. */
  readonly triage?: TicketTriage | null;
  /** Whether Start takes files with its prompt (`row-action`'s `files`); absent from an environment too old to save them. */
  readonly files?: true;
}

export type StartDraftInput = { scopeGen: number; playbook: string | null };
export type PoolStartDraftInput = { ticketId: number; playbook: string | null };

const startDraftSchema = objectOf<StartDraft>({
  playbook: nullOr(stringSchema),
  playbooks: arrayOf(objectOf<StartPlaybook>({ name: stringSchema, runAs: modelPreferenceSchema })),
  own: nullOr(modelPreferenceSchema),
  mode: absentOr(nullOr(sessionModeSchema)),
  startChoice: absentOr(nullOr(modelPreferenceSchema)),
  guidance: absentOr(nullOr(stringSchema)),
  prompt: nullOr(stringSchema),
  triage: absentOr(nullOr(ticketTriageSchema)),
  files: absentOr(trueSchema),
});

/**
 * The start draft's choices for the work item the page shows, and the prompt of `playbook` (triage's for null): Start's and Change start…'s, and
 * what New session in this work item… inherits. 403 with no selection, 409 for a stale `scopeGen`, a work item that is gone, a playbook it cannot
 * run, and a template that does not fill.
 */
export const START_DRAFT: Route<StartDraftInput, StartDraft> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}start-draft`,
  input: expecting('Expected {pageKey, scopeGen, playbook}.', objectOf<StartDraftInput>({ scopeGen: numberSchema, playbook: nullOr(stringSchema) })),
  response: startDraftSchema,
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

/**
 * The start draft of a pool ticket the page lists, as `START_DRAFT` gives a work item's: filled from its pool triage, as the pick's session
 * would get it. 409 for a ticket not in the pool or with no triage result, and as `START_DRAFT` does.
 */
export const POOL_START_DRAFT: Route<PoolStartDraftInput, StartDraft> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}pool-start-draft`,
  input: expecting('Expected {pageKey, ticketId, playbook}.', objectOf<PoolStartDraftInput>({ ticketId: integerSchema, playbook: nullOr(stringSchema) })),
  response: startDraftSchema,
  access: { localOnly: false, scope: 'page', project: { ticket: 'ticketId' } },
  timeoutMs: COMMAND_MS,
};
