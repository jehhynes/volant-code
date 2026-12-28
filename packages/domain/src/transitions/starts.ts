import { holdsSlot, usedReview } from '../list/group.js';
import { isSession } from '../sources/builtInSources.js';
import { harnessLimitUntil } from './limit.js';
import type { Approval, QueueWait, Session, SessionState, Ticket, WorkItem, Harness } from '../model.js';
import { taskPlaybook } from '../settings/playbook.js';
import type { Playbook } from '../settings/playbook.js';
import type { Settings } from '../settings/settings.js';

/**
 * Starts and the queue: what holds a queued work item back, and which one starts next. The rows' wait reasons
 * and the scheduler come from the same function, `queueWaits`, built from the records it declares.
 */

/** States of a session whose turn is in progress; an idle or failed session waits for the operator and holds nothing back. */
export const TURN_IN_PROGRESS: readonly SessionState[] = ['starting', 'running', 'waiting'];

/** A session that has not ended, with its work item and ticket as the queue reads them. */
export type LiveSession = Pick<Session, 'id' | 'kind' | 'shortId' | 'state' | 'harness' | 'rateLimit'> & {
  item: Pick<WorkItem, 'id' | 'ticketId' | 'status' | 'playbook'> & {
    /** The work item's latest session. */
    latest: Pick<Session, 'id' | 'kind' | 'state' | 'outcome' | 'stateDetail'>;
    approval: Pick<Approval, 'sending' | 'approved'> | null;
  };
  ticket: Pick<Ticket, 'snoozed' | 'source'>;
};

/**
 * A queued work item, with its ticket and the harness its next session starts in. `approved` is its approval's: set by Approve and kept until
 * the work item is done, so its next session continues its approved work.
 */
export type QueuedItem = Pick<WorkItem, 'id' | 'ticketId' | 'queuedAt' | 'playbook'> & {
  ticket: Pick<Ticket, 'snoozed' | 'blockers' | 'claimKey'>;
  harness: Harness;
  approved: boolean;
};

export interface QueueRecords {
  /** `sessions.concurrency`. */
  concurrency: number;
  /** The playbooks, whose `concurrency` limits their own sessions. */
  playbooks: ReadonlyMap<string, Playbook>;
  /** Every session that has not ended, in start order. */
  live: readonly LiveSession[];
  /** Why a start in each harness that is not Ready waits, by harness ID. */
  harnessWaits: Readonly<Record<string, string>>;
}

export interface StartRecords extends QueueRecords {
  queued: readonly QueuedItem[];
}

/**
 * Live sessions that hold a slot: each work item's active session, while the work item runs, not waiting on a question, and not snoozed.
 * A session work item, or one whose review Approve used, stays open between turns, so it holds a slot only while its session is in a turn. With `playbook`, only its sessions count.
 */
export function usedSlots(live: readonly LiveSession[], playbook?: string): number {
  return live.filter(
    ({ id, state, item, ticket }) =>
      item.latest.id === id &&
      !ticket.snoozed &&
      holdsSlot({ status: item.status, sessions: [item.latest] }) &&
      (!(isSession(item, ticket) || usedReview(item.approval)) || TURN_IN_PROGRESS.includes(state)) &&
      (playbook === undefined || item.playbook === playbook),
  ).length;
}

/**
 * Everything that keeps a queued work item from starting; the scheduler starts it only when the list is empty. A
 * usage limit of the harness its next session starts in holds it until the reset, and a harness that is not Ready until it is. An approved
 * work item waits for neither limit: its next session continues the work it started, replacing its session rather than adding one.
 */
export function queueWaits({ concurrency, playbooks, live, harnessWaits }: QueueRecords, item: QueuedItem, now: number): QueueWait[] {
  const waits: QueueWait[] = [];

  if (!item.approved) {
    const used = usedSlots(live);

    if (used >= concurrency) {
      waits.push({ kind: 'slot', used, limit: concurrency });
    }

    const limit = taskPlaybook(playbooks, item.playbook)?.concurrency;

    if (limit !== undefined) {
      const own = usedSlots(live, item.playbook!);

      if (own >= limit) {
        waits.push({ kind: 'playbook', playbook: item.playbook!, used: own, limit });
      }
    }
  }

  // Only the work item's own earlier session holds it: both work in one worktree. Another work item's session of the ticket does not, nor a
  // child session, which runs beside its parent's turns.
  for (const session of live.filter((entry) => entry.item.id === item.id && entry.kind !== 'child' && TURN_IN_PROGRESS.includes(entry.state))) {
    waits.push({ kind: 'session', sessionId: session.id, shortId: session.shortId });
  }

  if (item.ticket.snoozed) {
    waits.push({ kind: 'snoozed' });
  }

  if (item.ticket.blockers.length) {
    waits.push({ kind: 'blockers', blockers: item.ticket.blockers });
  }

  const until = harnessLimitUntil(live, item.harness, now);

  if (until !== null) {
    waits.push({ kind: 'limit', harness: item.harness, until });
  }

  const unready = harnessWaits[item.harness];

  if (unready !== undefined) {
    waits.push({ kind: 'harness', harness: item.harness, reason: unready });
  }

  return waits;
}

/**
 * The queued work item to start next, in queue order, or null when none can start: the first with nothing to wait for whose ticket no other
 * environment claims. The caller starts it and asks again with the records that start changed, so a start takes its slot and its turn.
 */
export function nextStart(records: StartRecords, now: number): number | null {
  const order = [...records.queued].sort((a, b) => a.queuedAt! - b.queuedAt! || a.id - b.id);

  return order.find((item) => item.ticket.claimKey == null && queueWaits(records, item, now).length === 0)?.id ?? null;
}

/**
 * The harness a work item's own lasting choice is for: its playbook's, else its own choice while it has none, else `models.default.harness`. Its
 * playbook's or its own model and permission mode apply only to a session in this harness.
 */
export function playbookHarness(settings: Pick<Settings, 'models'>, playbooks: ReadonlyMap<string, Playbook>, item: Pick<WorkItem, 'playbook' | 'harness'>): Harness {
  const playbook = item.playbook === null ? null : (playbooks.get(item.playbook) ?? null);

  return playbook === null ? (item.harness ?? settings.models.default.harness) : ((playbook.kind === 'task' ? playbook.harness : null) ?? settings.models.default.harness);
}

/** The harness a work item's next session starts in: the one Start chose for it, else its lasting choice's (`playbookHarness`). */
export function itemHarness(settings: Pick<Settings, 'models'>, playbooks: ReadonlyMap<string, Playbook>, item: Pick<WorkItem, 'playbook' | 'harness' | 'startChoice'>): Harness {
  return item.startChoice?.harness ?? playbookHarness(settings, playbooks, item);
}
