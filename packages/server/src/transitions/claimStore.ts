import { t } from '@volant/shared/language/serverTexts';
import type { AssignmentStore } from './assignmentStore.js';
import type { NoticeAnswer } from '@volant/shared/routes/linkRoutes';
import type { AssignmentFact } from '@volant/domain/transitions/assignmentHistory';
import type { ClaimQueries } from '../db/claims.js';
import type { LinkQueries } from '../db/link.js';

/** What another environment's claim reads and writes: the ticket and its open work items, the claims, and where the ticket was last worked. */
export interface ClaimStore extends AssignmentStore {
  claims: Pick<ClaimQueries, 'released' | 'environmentOf' | 'claimForEnvironment' | 'drop'>;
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
 * Another environment's notice, a claim that environment holds: while the ticket's current assignment is `key`, its work items that never started
 * are deleted and no new one is made, until a poll's read finds the assignment changed or gone. It is refused when the ticket has started work
 * here or another environment's claim holds it, and changes nothing for an assignment that is no longer current. The ticket's last environment is the sender's when it applies or when work here had started.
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

    return answered({ answer: 'refused', reason: t('work.claim.held.error') });
  }

  const items = ticket === null ? [] : store.work.workItemsForTicket(ticket.id).filter((item) => item.status !== 'done');

  if (ticket !== null && items.some((item) => STARTING.has(item.status) || store.sessions.sessionsFor(item.id).length > 0)) {
    store.link.setTicketWork(ticket.id, event.environment, now);
    return answered({ answer: 'refused', reason: t('work.claim.started.error') });
  }

  ticket ??= store.work.insertTicket({ project, source: event.source, sourceKey: event.sourceKey, ref: event.ref, number: event.number ?? '', repo: event.repo, title: event.title, url: event.url, sourceId: null, assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

  for (const item of items) store.deleteWorkItem(item.id);

  // A claim of this assignment released earlier gives way to this one.
  if (store.claims.released(ticket.id, event.key)) store.claims.drop(ticket.id, event.key);

  store.work.updateTicket(ticket.id, { claimKey: event.key });
  store.claims.claimForEnvironment(ticket.id, event.key, event.environment, now);
  store.link.setTicketWork(ticket.id, event.environment, now);
  return answered({ answer: 'applied' });
}
