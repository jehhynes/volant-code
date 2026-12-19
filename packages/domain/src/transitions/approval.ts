import { statusChangePatch } from './domain.js';
import type { NewWorkItem, Outcome } from './domain.js';
import type { HistoryLine } from './historyLine.js';
import type { Approval, ApprovalState, Session, SessionKind, WorkItem } from '../model.js';
import type { Playbook, TaskPlaybook } from '../settings/playbook.js';

/**
 * A work item's approval: what Approve does, and how a resumed run, a stop, Mark done and Reopen treat it.
 * The review report's transition is its descriptor's (reports.ts). Each transition takes the records it declares and the event, and returns
 * a refusal or the changes the caller writes in the event's transaction.
 */

export type ApproveEvent = { type: 'approve'; workItemId: number };

/** What an approval transition records in History. */
export type ApprovalFact = { type: 'approved' };

/** An approval's History entry. */
export function approvalLine(fact: ApprovalFact): HistoryLine {
  switch (fact.type) {
    case 'approved':
      return { category: 'you', icon: 'check', text: 'You approved it', tone: 'accent' };
  }
}

/** What Approve reads: the event's work item, or null when it does not exist, and its approval. */
export interface ApproveRecords {
  item: Pick<WorkItem, 'id' | 'status' | 'readyAt'> | null;
  approval: Approval | null;
}

/** What Approve writes: the new status with the times that change with it, and the approval, approved and held by no run. */
export interface ApproveChanges {
  workItem: { id: number; patch: Partial<NewWorkItem> };
  approvalState: ApprovalState;
  approved: boolean;
}

/**
 * Approve queues a task session that runs the approved prompt, as every later start of the work item does until it is done. A review without a
 * prompt waits for the operator's reply in the session instead.
 */
export function approve({ item, approval }: ApproveRecords, event: ApproveEvent, now: number): Outcome<ApproveChanges, ApprovalFact> {
  if (item === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  if (item.status === 'done') {
    return { refused: 'The work item is done.' };
  }

  if (item.status !== 'in-review' || approval === null) {
    return { refused: 'The work item is not awaiting approval.' };
  }

  if (approval.prompt === null) {
    return { refused: 'This review has no prompt to approve; reply in the session.' };
  }

  return {
    changes: { workItem: { id: item.id, patch: statusChangePatch(item, { status: 'queued', queuedAt: now, error: null }, now) }, approvalState: 'none', approved: true },
    fact: { type: 'approved' },
  };
}

/** Whether Approve is offered: the work item is in review with a prompt to approve. */
export function approvable(item: Pick<WorkItem, 'status'>, approval: Pick<Approval, 'prompt'> | null): boolean {
  return item.status === 'in-review' && approval !== null && approval.prompt !== null;
}

/**
 * Whether the end of a run of the work item, or its stop, returns it to its approval: the approval stayed pending during the run, or the work
 * item still waits on it. A stop is not a decision on the approval, so Approve stays offered.
 */
export function returnsToApproval(item: Pick<WorkItem, 'status'>, approval: Pick<Approval, 'state'> | null): boolean {
  return approval !== null && (item.status === 'in-review' || approval.state === 'pending');
}

/**
 * Whether a work item becoming done keeps its approval for Reopen: it waited, it stayed pending during a run, or it was approved and not yet started.
 * A done report, settled or awaiting its recheck (`reported`), covers the publication.
 */
export function keptWhenDone(item: Pick<WorkItem, 'status'>, approval: Pick<Approval, 'state' | 'approved'> | null, reported: boolean): boolean {
  return !reported && approval !== null && (returnsToApproval(item, approval) || (approval.approved && item.status === 'queued'));
}

/** The playbooks the review gate reads, by name. */
export type GatePlaybooks = ReadonlyMap<string, Pick<Playbook, 'kind'> & Partial<Pick<TaskPlaybook, 'reviewBeforeDone'>>>;

/** A session's review gate: `off` where `done` needs no review, else `closed` until the work item has a review and `open` after. */
export type ReviewGate = 'off' | 'closed' | 'open';

export const REVIEW_FIRST = "Report `review` first; `done` follows the operator's review.";

export const REVIEW_NOT_OFFERED = "`done` needs a `review` report first, which this session's contract does not offer; Mark done instead.";

/**
 * A task session's `done` waits for a review report since the work item was last started or reopened when the work item has no playbook, or its
 * current playbook sets `reviewBeforeDone`; setup and child sessions are never gated. The work item's approval is that review: Approve's
 * follow-up and a Retry keep it, and the run reset drops it.
 */
export function reviewGate(kind: SessionKind, item: Pick<WorkItem, 'playbook'>, playbooks: GatePlaybooks, approval: Pick<Approval, 'state'> | null): ReviewGate {
  if (kind !== 'task' || (item.playbook !== null && playbooks.get(item.playbook)?.reviewBeforeDone !== true)) {
    return 'off';
  }

  return approval === null ? 'closed' : 'open';
}

/**
 * Why a session's done report is refused by its review gate, or null; a done work item has no gate, and a contract without done refuses the
 * report as it refuses any it does not offer.
 */
export function reviewGateRefusal(session: Pick<Session, 'kind' | 'reports'>, item: Pick<WorkItem, 'playbook' | 'status'>, playbooks: GatePlaybooks, approval: Pick<Approval, 'state'> | null): string | null {
  if (item.status === 'done' || !session.reports.includes('done') || reviewGate(session.kind, item, playbooks, approval) !== 'closed') {
    return null;
  }

  return session.reports.includes('review') ? REVIEW_FIRST : REVIEW_NOT_OFFERED;
}

/** What a run reset reads: the work item, the playbooks, its approval and its latest task session. */
export interface RunResetRecords {
  item: Pick<WorkItem, 'playbook'>;
  playbooks: GatePlaybooks;
  approval: Pick<Approval, 'state'> | null;
  task: Pick<Session, 'id' | 'reports'> | null;
}

/** What a run reset writes: whether the approval goes, and the reports the latest task session is offered from now on, or null for no change. */
export interface RunResetChanges {
  dropApproval: boolean;
  reports: { sessionId: string; reports: string[] } | null;
}

/**
 * Reopen and a new session in a done work item start a new run, which needs a new review before `done`: the approval goes unless the reopen
 * restores it (`restored`). A closed gate needs the latest task session to offer `review` where it offers `done`, so an approved follow-up,
 * which was offered no review, can report one when resumed.
 */
export function runReset({ item, playbooks, approval, task }: RunResetRecords, restored: boolean): RunResetChanges {
  const dropApproval = approval !== null && !restored;
  const closed = reviewGate('task', item, playbooks, dropApproval ? null : approval) === 'closed';
  const reports = closed && task !== null && task.reports.includes('done') && !task.reports.includes('review') ? { sessionId: task.id, reports: [...task.reports, 'review'] } : null;

  return { dropApproval, reports };
}
