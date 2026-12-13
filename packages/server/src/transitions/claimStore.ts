import { applyArrival } from './assignmentStore.js';
import type { AssignmentStore } from './assignmentStore.js';
import type { NoticeAnswer } from '@volant/shared/routes/linkRoutes';
import type { AssignmentFact } from '@volant/domain/transitions/assignmentHistory';
import type { ClaimQueries } from '../db/claims.js';
import type { LinkQueries } from '../db/link.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';

/**
 * A claim report: the session claims the source's ticket with the assignment `key`, or with `release` gives that assignment back;
 * `assigned` is whether the source still lists the ticket as assigned.
 */
export type ClaimEvent = { type: 'claim'; sessionId: string; source: string; sourceKey: string; ref: string; number?: string; repo: string; title: string; url: string; key: string; release: boolean; assigned: boolean };

/** What a claim report reads and writes: the session and its work item, the ticket and its open work items, the claims, and History's detail. */
export interface ClaimStore extends AssignmentStore {
  work: AssignmentStore['work'] & Pick<WorkQueries, 'workItem' | 'claimedTickets' | 'releaseClaim'>;
  sessions: AssignmentStore['sessions'] & Pick<SessionQueries, 'session'>;
  claims: Pick<ClaimQueries, 'released' | 'claimedBy' | 'owner' | 'claim' | 'environmentOf' | 'claimForEnvironment' | 'drop'>;
  link: Pick<LinkQueries, 'setTicketWork'>;
}

/**
 * A notice from another environment, checked and read (docs/multi-environment.md § The link between servers): `environment` is the sender's ID
 * from its grant, `machine` its name, the ticket as the source's read named it, `key` the assignment the notice is for, and `current` the
 * assignment key the source's read gave now, null for none.
 */
export type EnvironmentClaimEvent = { type: 'environment-claim'; environment: string; machine: string; source: string; sourceKey: string; ref: string; number?: string; repo: string; title: string; url: string; key: string; current: string | null };

/** Statuses of a work item whose start is in flight: queued for a slot, or its session being set up. */
const STARTING = new Set(['queued', 'setup']);

/**
 * Claims another ticket for the current session, replacing that ticket's unstarted work items, or
 * releases it, giving the ticket a work item again when the source still assigns it. Returns the refusal, or null; a repeat changes nothing.
 */
export function applyClaim(store: ClaimStore, event: ClaimEvent, now: number, project: string, creates = true): string | null {
  const session = store.sessions.session(event.sessionId);
  if (session === null) return `Unknown session ${event.sessionId}.`;
  const origin = store.work.workItem(session.workItemId)!;
  if (origin.status === 'done' || store.sessions.sessionsFor(origin.id).at(-1)?.id !== session.id) return 'Only the current session of an open work item can report a claim.';
  let ticket = store.work.findTicket(event.source, event.sourceKey);
  if (ticket?.id === origin.ticketId) return 'The session already works on this ticket.';
  if (event.release) {
    if (ticket === null) return 'This ticket has no claim.';
    if (ticket.claimKey == null && store.claims.released(ticket.id, event.key)) return null;
    if (ticket.claimKey !== event.key) return 'The claim changed; the release was not applied.';
    // A session that held this assignment before cannot release another environment's claim of it.
    if (store.claims.environmentOf(ticket.id, event.key) !== null) return 'Another environment claims this assignment.';
    store.work.updateTicket(ticket.id, { claimKey: null, assigned: event.assigned });
    if (event.assigned) applyArrival(store, ticket.id, now, creates);
    return null;
  }
  if (origin.playbook === null) return 'Claiming an assignment requires a work item with a playbook.';
  if (ticket?.claimKey === event.key) {
    const owner = store.claims.owner(ticket.id, event.key);
    if (owner === null) return store.claims.environmentOf(ticket.id, event.key) !== null ? 'Another environment claims this assignment.' : 'This claim is awaiting release.';
    return owner === origin.id ? null : `This assignment is claimed by work item ${owner}.`;
  }
  const claimed = ticket === null ? null : store.claims.claimedBy(ticket.id, session.id);
  if (claimed !== null && claimed !== event.key) return 'This session claimed an earlier assignment; it cannot claim the returned work.';
  if (ticket !== null && (ticket.claimKey != null || store.claims.released(ticket.id, event.key))) return 'This assignment was already released or another assignment is claimed.';
  const items = ticket === null ? [] : store.work.workItemsForTicket(ticket.id).filter((item) => item.status !== 'done');
  if (items.some((item) => store.sessions.sessionsFor(item.id).length > 0)) return 'This ticket already has started work; resolve it before claiming the assignment.';
  ticket ??= store.work.insertTicket({ project, source: event.source, sourceKey: event.sourceKey, ref: event.ref, number: event.number ?? '', repo: event.repo, title: event.title, url: event.url, sourceId: null, assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
  for (const item of items) store.deleteWorkItem(item.id);
  store.work.updateTicket(ticket.id, { claimKey: event.key });
  store.claims.claim({ ticketId: ticket.id, key: event.key, at: now, sessionId: session.id, workItemId: origin.id, playbook: origin.playbook });
  return null;
}

/**
 * Releases each claim whose reporting work item is done or deleted, and gives a still-assigned ticket a work item, so no ticket stays hidden
 * after its reporting work item ends.
 */
/** `manages`: whether a released ticket of the project, still assigned, gets a new work item, which only the managing environment makes by itself. */
export function releaseUnownedClaims(store: ClaimStore, now: number, manages: (project: string) => boolean = () => true): void {
  for (const ticket of store.work.claimedTickets()) {
    // Another environment's claim ends only when the source's read finds the assignment changed or gone.
    if (store.claims.environmentOf(ticket.id, ticket.claimKey!) !== null) {
      continue;
    }

    const owner = store.claims.owner(ticket.id, ticket.claimKey!);
    const reporter = owner === null ? null : store.work.workItem(owner);

    if (reporter !== null && reporter.status !== 'done') {
      continue;
    }

    store.work.releaseClaim(ticket.id);

    if (ticket.assigned) {
      applyArrival(store, ticket.id, now, manages(ticket.project));
    }
  }
}

/**
 * Another environment's notice, the same claim a session's report makes, held by the environment in place of a session: while the ticket's
 * current assignment is `key`, its work items that never started are deleted and no new one is made, until a poll's read finds the assignment
 * changed or gone. It is refused when the ticket has started work here or another claim holds it, and changes nothing for an assignment that is
 * no longer current. The ticket's last environment is the sender's when it applies or when work here had started.
 */
export function applyEnvironmentClaim(store: ClaimStore, event: EnvironmentClaimEvent, now: number, project: string): { answer: NoticeAnswer; fact: AssignmentFact } {
  const answered = (answer: NoticeAnswer): { answer: NoticeAnswer; fact: AssignmentFact } => ({
    answer,
    fact: { type: 'environment-claimed', machine: event.machine, outcome: answer.answer, reason: answer.answer === 'refused' ? answer.reason : null },
  });

  if (event.current !== event.key) {
    return answered({ answer: 'stale' });
  }

  let ticket = store.work.findTicket(event.source, event.sourceKey);

  if (ticket?.claimKey != null) {
    if (ticket.claimKey === event.key && store.claims.environmentOf(ticket.id, event.key) === event.environment) {
      store.link.setTicketWork(ticket.id, event.environment, now);
      return answered({ answer: 'applied' });
    }

    return answered({ answer: 'refused', reason: "Another claim holds this ticket's assignment." });
  }

  const items = ticket === null ? [] : store.work.workItemsForTicket(ticket.id).filter((item) => item.status !== 'done');

  if (ticket !== null && items.some((item) => STARTING.has(item.status) || store.sessions.sessionsFor(item.id).length > 0)) {
    store.link.setTicketWork(ticket.id, event.environment, now);
    return answered({ answer: 'refused', reason: 'Work on this ticket has started in the managing environment.' });
  }

  ticket ??= store.work.insertTicket({ project, source: event.source, sourceKey: event.sourceKey, ref: event.ref, number: event.number ?? '', repo: event.repo, title: event.title, url: event.url, sourceId: null, assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

  for (const item of items) store.deleteWorkItem(item.id);

  // A claim of this assignment released earlier, as a session's whose work item ended, gives way to the environment's.
  if (store.claims.released(ticket.id, event.key)) store.claims.drop(ticket.id, event.key);

  store.work.updateTicket(ticket.id, { claimKey: event.key });
  store.claims.claimForEnvironment(ticket.id, event.key, event.environment, now);
  store.link.setTicketWork(ticket.id, event.environment, now);
  return answered({ answer: 'applied' });
}
