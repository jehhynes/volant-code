import type { ModelPreference } from '@volant/shared/models';
import type { TicketTriage } from '@volant/shared/routes/startTicketRoutes';
import type { PolledTicket } from '../contract/source.js';
import type { Session, Ticket, Triage, WorkItem } from '../model.js';
import type { Playbook } from '../settings/playbook.js';
import { inProject, playbookRefusal } from '../settings/playbook.js';
import { failedAtTriage } from '../list/group.js';
import type { AssignmentFact } from './assignmentHistory.js';
import type { NewTicket, NewTriage, NewWorkItem, Outcome } from './domain.js';

/**
 * Start in another environment (docs/multi-environment.md § Starting a ticket in another environment): the operator's Start of a ticket, sent
 * to an environment that does not manage its project, once its lookup found it assigned. `ticket` is the lookup's; `shown` is the playbook the
 * managing environment's row showed, whose namespace `playbook` must share. `triage` is the managing environment's, kept here, so nothing is
 * triaged again (operator decision 2026-12-27). The caller stores the prompt, whose file mentions need the work item's ID.
 */
export type StartTicketEvent = { type: 'start-ticket'; project: string; source: string; ticket: PolledTicket; playbook: string; triage: TicketTriage | null; shown: string | null; choice?: ModelPreference | null };

export const ALREADY_HERE = 'The ticket already has an open work item in this environment.';

export interface StartTicketRecords {
  /** The stored ticket of the source and key, or null. */
  ticket: Pick<Ticket, 'id' | 'claimKey'> | null;
  /** Its open work items, each with its sessions and its latest triage. */
  open: readonly (Pick<WorkItem, 'id' | 'status' | 'playbook' | 'taskPrompt'> & { sessions: readonly Pick<Session, 'id'>[]; triage: Pick<Triage, 'error'> | null })[];
  playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name' | 'project'>>;
}

/** What the start writes: the ticket, then its work item, new or continued, which queues. */
export interface StartTicketChanges {
  ticket: { insert: NewTicket } | { id: number; patch: Partial<NewTicket> };
  /** A new work item's `ticketId` is the written ticket's, which the store sets. */
  item: { insert: Omit<NewWorkItem, 'ticketId'> } | { id: number; patch: Partial<NewWorkItem> };
  /** The managing environment's triage, ended, for the written ticket and work item; null when none came. */
  triage: Omit<NewTriage, 'ticketId' | 'workItemId'> | null;
  /** The links triage found in the ticket's text. */
  links: TicketTriage['links'];
}

/** Decides the whole start before anything is written: a refusal leaves no ticket, work item or notice. */
export function startTicket(records: StartTicketRecords, event: StartTicketEvent, now: number): Outcome<StartTicketChanges, AssignmentFact> {
  if (records.ticket?.claimKey != null) {
    return { refused: "Another environment claims the ticket's assignment." };
  }

  const chosen = event.playbook;

  // A choice replaces the playbook the managing environment's row showed, as Start with guidance… does there.
  // Here the playbook of that name must be of the ticket's project too, as it may be another's on this machine.
  if (records.playbooks.get(chosen)?.kind !== 'task' || !inProject(records.playbooks.get(chosen)!, event.project) || event.shown === null || playbookRefusal(event.shown, event.source, chosen, event.project, records.playbooks) !== null) {
    return { refused: `${chosen} is not a task playbook this environment can use for the ticket.` };
  }

  const open = records.open;

  // Only work that never started is taken over: waiting for Start, triaging, or failed at triage.
  if (open.some((item) => item.sessions.length > 0 || !(item.status === 'unstarted' || item.status === 'triaging' || failedAtTriage(item)))) {
    return { refused: ALREADY_HERE };
  }

  const { ticket: entry } = event;
  const fields: Partial<NewTicket> = { ref: entry.ref, number: entry.number ?? '', repo: entry.repo, title: entry.title, url: entry.url, assigned: true, pool: false, lastPolledAt: now, blockers: entry.blockers ?? [], keyed: entry.keyed === true };
  const ticket: StartTicketChanges['ticket'] =
    records.ticket === null
      ? { insert: { project: event.project, source: event.source, sourceKey: entry.sourceKey, sourceId: entry.sourceId, repoRoot: '', snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: now, ...fields } as NewTicket }
      : { id: records.ticket.id, patch: fields };
  const choice = event.choice == null || Object.keys(event.choice).length === 0 ? null : event.choice;
  const sent = event.triage;
  const triage = sent === null ? null : { playbook: sent.playbook, context: sent.context, immediacy: sent.immediacy, severity: sent.severity, focus: sent.focus, model: null, startedAt: now, endedAt: now, error: null };
  const fact: AssignmentFact = { type: 'started-here', playbook: chosen, guidance: null, ...(choice === null ? {} : { choice }) };
  const existing = open[0];
  const item: StartTicketChanges['item'] =
    existing !== undefined
      ? { id: existing.id, patch: { guidance: null, startChoice: choice, mode: null, playbook: chosen, unassignedAt: null } }
      : { insert: { taskPrompt: null, warning: null, error: null, unassignedAt: null, createdAt: now, statusAt: now, readyAt: null, runStartedAt: now, arrivedAt: null, doneAt: null, doneReason: null, guidance: null, ...(choice === null ? {} : { startChoice: choice }), playbook: chosen, status: 'queued', queuedAt: now } };

  return { changes: { ticket, item, triage, links: sent?.links ?? [] }, fact };
}
