import { arrival, departure, droppedPoolTriages, pick, poll, retriagePool, worktreeFound } from '@volant/domain/transitions/assignment';
import type { DepartingItem, KnownTicket, PickEvent, PollEvent, PoolRecords, RetriagePoolEvent, WorktreeFoundEvent } from '@volant/domain/transitions/assignment';
import type { PolledTicket } from '@volant/domain/contract/source';
import type { AssignmentFact } from '@volant/domain/transitions/assignmentHistory';
import type { FactLog } from '@volant/domain/transitions/historyLine';
import { UNSNOOZED } from '@volant/domain/transitions/domain';
import type { Ticket } from '@volant/domain/model';
import type { Playbook } from '@volant/domain/settings/playbook';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import { markDone } from './statusStore.js';
import type { StatusContext } from './statusStore.js';

/**
 * What the assignment transitions read and write: the work queries, a work item's sessions, its deletion with its activity, and History's facts;
 * a departing work item's done status reads its approval and ends its done check.
 */
export interface AssignmentStore extends FactLog<AssignmentFact> {
  work: Pick<
    WorkQueries,
    | 'ticket'
    | 'findTicket'
    | 'currentTickets'
    | 'insertTicket'
    | 'updateTicket'
    | 'workItem'
    | 'workItemsForTicket'
    | 'insertWorkItem'
    | 'updateWorkItem'
    | 'approval'
    | 'setApprovalState'
    | 'setApproved'
    | 'setSending'
    | 'poolTriages'
    | 'runningTriages'
    | 'updateTriage'
    | 'deleteTriage'
    | 'ownLinks'
    | 'ticketByUrl'
  >;
  sessions: Pick<SessionQueries, 'sessionsFor' | 'updateSession' | 'doneCheck' | 'endDoneCheck'>;
  /** Deletes a work item with its sessions and activity, so History does not show it. */
  deleteWorkItem(id: number): void;
}

/** A link's canonical key (`linkKey`), so an issue's URL matches whatever its case or comment anchor. */
type KeyOfLink = (url: string) => string;

/**
 * Whether the source leaves out the assigned ticket at `url`, `ticket` when it is stored: a session of another ticket's open work item reported
 * it with `link --own`, as the issue that work is for, so a work item of its own would be a second one for the same work. A ticket whose work
 * item has a session stays, and so does one stored as assigned whose work item is done, which would otherwise return as new work.
 */
function leftOut(store: AssignmentStore, keyOf: KeyOfLink, url: string, ticket: Pick<Ticket, 'id' | 'assigned'> | null): boolean {
  if (!store.work.ownLinks().some((link) => link.ticketId !== ticket?.id && keyOf(link.target) === keyOf(url))) {
    return false;
  }

  const open = ticket === null ? [] : store.work.workItemsForTicket(ticket.id).filter((item) => item.status !== 'done');

  return open.length === 0 ? ticket?.assigned !== true : open.every((item) => store.sessions.sessionsFor(item.id).length === 0);
}

/**
 * Leaves out the stored issue at `target`, which a session just reported with `link --own`, as the next poll would (`leftOut`), so its work item
 * that has not started cannot start before that poll. Only where `manages` the issue's project, as elsewhere the operator started the work item.
 */
export function applyOwnIssue(store: AssignmentStore, target: string, context: StatusContext, manages: (project: string) => boolean, keyOf: KeyOfLink): void {
  const ticket = store.work.ticketByUrl(keyOf(target));

  if (ticket !== null && ticket.assigned && manages(ticket.project) && leftOut(store, keyOf, ticket.url, ticket)) {
    store.work.updateTicket(ticket.id, { assigned: false, ...UNSNOOZED });
    applyDeparture(store, ticket.id, context);
  }
}

/**
 * Loads the poll's records, runs it, and writes its changes in order: the released claims, the fact, then each ticket write with
 * the arrival or departure it names, each reading what the writes before it stored, so a ticket the source lists twice ends as its last entry
 * says. A departing work item made done ends its held sessions, whose releases go to `context.actions`. Where this environment manages the
 * project, which `creates` says, an issue that is another open work item's own is taken as missing from the poll (`leftOut`).
 */
export function applyPoll(store: AssignmentStore, polled: PollEvent, context: StatusContext, project: string, creates = true, keyOf: KeyOfLink = (url) => url): void {
  const { now } = context;
  const kept = (entry: PolledTicket) => !entry.assigned || !leftOut(store, keyOf, entry.url, store.work.findTicket(polled.source, entry.sourceKey));
  const event = creates ? { ...polled, tickets: polled.tickets.filter(kept) } : polled;
  const { changes, fact } = poll({ project, tickets: pollTickets(store, event) }, event, now);

  for (const { ticketId } of changes.released) {
    store.work.updateTicket(ticketId, { claimKey: null });
  }

  if (fact !== null) {
    store.recordFact(fact);
  }

  const inserted = new Map<string, number>();

  for (const write of changes.tickets) {
    if ('insert' in write) {
      const ticket = store.work.insertTicket(write.insert);

      inserted.set(ticket.sourceKey, ticket.id);

      if (write.assignment === 'arrived') {
        applyArrival(store, ticket.id, now, creates);
      }

      continue;
    }

    // A write with no ID follows the insert of the same key earlier in this poll, as for a ticket the source lists twice.
    const id = write.id ?? inserted.get(write.sourceKey);

    if (id === undefined) {
      throw new Error(`The poll updates ticket ${write.sourceKey} of ${event.source}, which is neither stored nor inserted earlier in the poll.`);
    }

    store.work.updateTicket(id, write.patch);

    for (const triageId of write.pool === null ? [] : droppedPoolTriages(write.pool, store.work.poolTriages(id))) {
      store.work.deleteTriage(triageId);
    }

    if (write.assignment === 'arrived') {
      applyArrival(store, id, now, creates);
    } else if (write.assignment === 'departed') {
      applyDeparture(store, id, context);
    }
  }
}

/** The stored tickets the poll names by key or by claim, and the source's tickets assigned or in the pool, in ID order. */
function pollTickets(store: AssignmentStore, event: PollEvent): KnownTicket[] {
  const tickets = new Map<number, KnownTicket>();
  const add = (ticket: KnownTicket | null) => {
    if (ticket !== null) tickets.set(ticket.id, ticket);
  };

  event.tickets.forEach((entry) => add(store.work.findTicket(event.source, entry.sourceKey)));
  // A lookup round reads only the tickets it lists, so no other ticket of the source leaves.
  if (event.lookup !== true) store.work.currentTickets(event.source).forEach(add);
  event.assignments?.forEach((read) => add(store.work.ticket(read.ticketId)));

  return [...tickets.values()].sort((a, b) => a.id - b.id);
}

/**
 * Gives a ticket that entered the assigned state a work item, or continues its open one. Without `creates`, as in an environment that does not
 * manage the project, which creates no work by itself, it only continues an open one.
 */
export function applyArrival(store: AssignmentStore, ticketId: number, now: number, creates = true): void {
  const ticket = store.work.ticket(ticketId);

  if (ticket === null) {
    throw new Error(`Ticket ${ticketId}, which entered the assigned state, is missing.`);
  }

  const open = store.work.workItemsForTicket(ticketId).filter((item) => item.status !== 'done');
  const changes = arrival({ ticket, open }, now);

  for (const id of changes.resumed) {
    store.work.updateWorkItem(id, { unassignedAt: null });
  }

  if (changes.insert !== null && creates) {
    store.work.insertWorkItem(changes.insert);
  }
}

function applyDeparture(store: AssignmentStore, ticketId: number, context: StatusContext): void {
  const running = new Set(store.work.runningTriages().map((triage) => triage.workItemId));
  const items: DepartingItem[] = store.work
    .workItemsForTicket(ticketId)
    .filter((item) => item.status !== 'done')
    .map((item) => {
      const latest = store.sessions.sessionsFor(item.id).at(-1) ?? null;

      return { id: item.id, status: item.status, unassignedAt: item.unassignedAt, latest, doneCheck: latest === null ? null : store.sessions.doneCheck(latest.id), triaging: running.has(item.id) };
    });

  for (const { id, change } of departure(items)) {
    if (change === 'delete') {
      store.deleteWorkItem(id);
    } else if (change === 'unassign') {
      store.work.updateWorkItem(id, { unassignedAt: context.now });
    } else {
      markDone(store, context, id, 'unassigned', null);
    }
  }
}

function poolRecords(store: AssignmentStore, ticketId: number): PoolRecords {
  const ticket = store.work.ticket(ticketId);

  return {
    ticket,
    open: ticket !== null && store.work.workItemsForTicket(ticketId).some((item) => item.status !== 'done'),
    triages: ticket === null ? [] : store.work.poolTriages(ticketId),
  };
}

/** Runs a pick and writes the work item it creates, its prompt with its files for the work item's ID (`promptFor`); returns the refusal, or null. */
export function applyPick(store: AssignmentStore, event: PickEvent & { promptFor?(workItemId: number): string }, now: number, playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name'>>): string | null {
  const outcome = pick({ ...poolRecords(store, event.ticketId), playbooks }, event, now);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  const item = store.work.insertWorkItem(outcome.changes.insert);

  for (const id of outcome.changes.triages) {
    store.work.updateTriage(id, { workItemId: item.id });
  }

  if (event.promptFor !== undefined) store.work.updateWorkItem(item.id, { startPrompt: event.promptFor(item.id) });

  store.recordFact(outcome.fact);
  return null;
}

/** Runs Triage again on a pool ticket and deletes its triages; returns the refusal, or null. */
export function applyRetriagePool(store: AssignmentStore, event: RetriagePoolEvent): string | null {
  const outcome = retriagePool(poolRecords(store, event.ticketId));

  if ('refused' in outcome) {
    return outcome.refused;
  }

  for (const id of outcome.changes.deleted) {
    store.work.deleteTriage(id);
  }

  store.recordFact(outcome.fact);
  return null;
}

/** Links a worktree found by the source's branch convention to its ticket when the ticket has none. */
export function applyWorktreeFound(work: Pick<WorkQueries, 'findTicket' | 'worktreesFor' | 'linkWorktree'>, event: WorktreeFoundEvent, now: number): void {
  const ticket = work.findTicket(event.source, event.sourceKey);
  const link = worktreeFound({ ticket, linked: ticket !== null && work.worktreesFor(ticket.id).length > 0 }, event, now);

  if (link !== null) {
    work.linkWorktree(link);
  }
}
