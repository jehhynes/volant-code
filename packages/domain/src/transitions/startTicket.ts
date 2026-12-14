import type { ModelPreference } from '@volant/shared/models';
import type { SessionMode } from '@volant/shared/sessionMode';
import type { PolledTicket } from '../contract/source.js';
import type { Session, Ticket, Triage, WorkItem } from '../model.js';
import type { Playbook } from '../settings/playbook.js';
import { inProject, playbookRefusal } from '../settings/playbook.js';
import { failedAtTriage } from '../list/group.js';
import type { AssignmentFact } from './assignmentHistory.js';
import type { NewTicket, NewWorkItem, Outcome } from './domain.js';
import { textOf } from './workItemCommands.js';

/**
 * Start in another environment (docs/multi-environment.md § Starting a ticket in another environment): the operator's Start of a ticket, sent
 * to an environment that does not manage its project, once its lookup found it assigned. `ticket` is the lookup's; `shown` is the playbook the
 * managing environment's row showed, whose namespace a chosen `playbook` must share; without `playbook` triage chooses one, and its success
 * carries out the Start.
 */
export type StartTicketEvent = { type: 'start-ticket'; project: string; source: string; ticket: PolledTicket; playbook: string | null; shown: string | null; guidance: string | null; choice?: ModelPreference | null; mode?: SessionMode | null };

export const ALREADY_HERE = 'The ticket already has work in this environment.';

export interface StartTicketRecords {
  /** The stored ticket of the source and key, or null. */
  ticket: Pick<Ticket, 'id' | 'claimKey'> | null;
  /** Its open work items, each with its sessions and its latest triage. */
  open: readonly (Pick<WorkItem, 'id' | 'status' | 'playbook' | 'taskPrompt'> & { sessions: readonly Pick<Session, 'id'>[]; triage: Pick<Triage, 'error'> | null })[];
  playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name' | 'project'>>;
}

/** What the start writes: the ticket, then its work item, new or continued, and whether it queues now. */
export interface StartTicketChanges {
  ticket: { insert: NewTicket } | { id: number; patch: Partial<NewTicket> };
  /** A new work item's `ticketId` is the written ticket's, which the store sets. */
  item: { insert: Omit<NewWorkItem, 'ticketId'> } | { id: number; patch: Partial<NewWorkItem>; queue: boolean };
}

/** Decides the whole start before anything is written: a refusal leaves no ticket, work item or notice. */
export function startTicket(records: StartTicketRecords, event: StartTicketEvent, now: number): Outcome<StartTicketChanges, AssignmentFact> {
  if (records.ticket?.claimKey != null) {
    return { refused: "A session here claims the ticket's assignment." };
  }

  const chosen = event.playbook;

  // A choice replaces the playbook the managing environment's row showed, as Start with guidance… does there.
  // Here the playbook of that name must be of the ticket's project too, as it may be another's on this machine.
  if (chosen !== null && (records.playbooks.get(chosen)?.kind !== 'task' || !inProject(records.playbooks.get(chosen)!, event.project) || event.shown === null || playbookRefusal(event.shown, event.source, chosen, event.project, records.playbooks) !== null)) {
    return { refused: `${chosen} is not a task playbook this environment can start the ticket in.` };
  }

  const open = records.open;

  // Only work that never started is taken over: waiting for Start, triaging, or failed at triage, which triages again.
  if (open.some((item) => item.sessions.length > 0 || !(item.status === 'unstarted' || item.status === 'triaging' || failedAtTriage(item)))) {
    return { refused: ALREADY_HERE };
  }

  const { ticket: entry } = event;
  const fields: Partial<NewTicket> = { ref: entry.ref, number: entry.number ?? '', repo: entry.repo, title: entry.title, url: entry.url, assigned: true, pool: false, lastPolledAt: now, blockers: entry.blockers ?? [], keyed: entry.keyed === true };
  const ticket: StartTicketChanges['ticket'] =
    records.ticket === null
      ? { insert: { project: event.project, source: event.source, sourceKey: entry.sourceKey, sourceId: entry.sourceId, repoRoot: '', snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: now, ...fields } as NewTicket }
      : { id: records.ticket.id, patch: fields };
  const guidance = textOf(event.guidance);
  const choice = event.choice == null || Object.keys(event.choice).length === 0 ? null : event.choice;
  const fact: AssignmentFact = { type: 'started-here', playbook: chosen, guidance, ...(choice === null ? {} : { choice }) };
  // The mode an earlier page chose for this start, which the task session's start reads and clears; none runs the harness's setting.
  const mode = event.mode == null ? {} : { mode: event.mode };
  const existing = open[0];

  if (existing !== undefined) {
    // An unstarted one already has triage's playbook; a triaging or failed one is triaged again unless the operator chose one.
    const playbook = chosen ?? (existing.status === 'unstarted' ? existing.playbook : null);

    return {
      changes: {
        ticket,
        item: playbook === null ? { id: existing.id, patch: { guidance, startChoice: choice, mode: event.mode ?? null, startRequested: true, status: 'triaging', error: null, unassignedAt: null }, queue: false } : { id: existing.id, patch: { guidance, startChoice: choice, mode: event.mode ?? null, playbook, startRequested: false, unassignedAt: null }, queue: true },
      },
      fact,
    };
  }

  const base = { taskPrompt: null, warning: null, error: null, unassignedAt: null, createdAt: now, statusAt: now, readyAt: null, runStartedAt: now, arrivedAt: null, doneAt: null, doneReason: null, guidance, ...(choice === null ? {} : { startChoice: choice }), ...mode } as const;
  const item: Omit<NewWorkItem, 'ticketId'> = chosen === null ? { ...base, playbook: null, status: 'triaging', queuedAt: null, startRequested: true } : { ...base, playbook: chosen, status: 'queued', queuedAt: now };

  return { changes: { ticket, item: { insert: item } }, fact };
}
