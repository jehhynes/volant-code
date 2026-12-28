import { openReview } from '../list/group.js';
import { statusChangePatch } from './domain.js';
import type { NewWorkItem, Outcome } from './domain.js';
import type { HistoryLine } from './historyLine.js';
import type { Approval, ApprovalState, Session, SessionKind, WorkItem } from '../model.js';
import type { Playbook, TaskPlaybook } from '../settings/playbook.js';
import type { ConversationMessage } from '../conversation/conversation.js';
import { english } from '@volant/shared/language/texts';

/**
 * A work item's approval: what Approve does, and how a resumed run, a stop, Mark done and Reopen treat it.
 * The review report's transition is its descriptor's (reports.ts). Each transition takes the records it declares and the event, and returns
 * a refusal or the changes the caller writes in the event's transaction.
 */

export type ApproveEvent = { type: 'approve'; workItemId: number };

/** The opening of the operation ID of a message carrying an approved prompt, by which the conversation tells its delivery to the flow. */
export const APPROVED_PROMPT = 'approve-';

/** How an approved prompt failed to reach its session: not sent, or sent without the session's confirmation. */
export type PromptUnsentDelivery = 'not-sent' | 'uncertain' | 'unconfirmed';

/** The conversation's outcome for the message carrying an approved prompt, when it did not surely reach the session. */
export type PromptUnsentEvent = { type: 'prompt-unsent'; workItemId: number; sessionId: string; messageId: string; delivery: PromptUnsentDelivery; error: string };

/** What an approval transition records in History. */
export type ApprovalFact = { type: 'approved' } | { type: 'prompt-unsent'; delivery: PromptUnsentDelivery; error: string };

/** An approval's History entry. */
export function approvalLine(fact: ApprovalFact): HistoryLine {
  switch (fact.type) {
    case 'approved':
      return { category: 'you', icon: 'check', text: english.t('history.youApproved.event'), tone: 'accent' };
    case 'prompt-unsent':
      return { category: 'session', icon: 'warning', text: promptUnsentText(fact.delivery, fact.error), tone: 'warning' };
  }
}

const UNSENT = 'The approved prompt ';

/** Why an approved prompt did not surely reach its session, and what the operator can do: the work item's error and History's line. */
export function promptUnsentText(delivery: PromptUnsentDelivery, error: string): string {
  return delivery === 'not-sent'
    ? `${UNSENT}did not reach the session: ${error} Approve again, reply in the session, or Mark done.`
    : `${UNSENT}may not have reached the session: ${error} Check its conversation before you Approve again.`;
}

/** The error a work item returned to its review shows: why its approved prompt did not arrive, whether the run failed before or after that, else the run's cause. */
export function reviewError(item: Pick<WorkItem, 'error'>, cause: string | null): string | null {
  return item.error?.startsWith(UNSENT) === true ? item.error : cause;
}

/** What Approve reads: the event's work item, or null when it does not exist, its approval, and the playbooks. */
export interface ApproveRecords {
  item: Pick<WorkItem, 'id' | 'status' | 'readyAt' | 'playbook'> | null;
  approval: Approval | null;
  playbooks: GatePlaybooks;
  /**
   * The session that reported the review, which Approve sends the prompt to, or null when it is gone; `refusesMessages` is why it takes no
   * message now, including why its harness cannot resume it.
   */
  session: { id: string; refusesMessages: string | null } | null;
}

/**
 * What Approve writes, which uses the review: the work item leaves Ready for review, running with the prompt sent as the operator's next message
 * to the session that reported the review (`message`), or, where the playbook runs it in a new session, queued with the approval `approved`.
 */
export interface ApproveChanges {
  workItem: { id: number; patch: Partial<NewWorkItem> };
  /** Null when the prompt runs in a new session. */
  message: { sessionId: string; text: string } | null;
}

export const REVIEW_SESSION_GONE = 'The session that reported this review is gone; send the prompt in a reply, or Mark done.';

/**
 * Approve uses a review once: it sends the review's prompt as the operator's next message to the session that reported it, and the work item is In
 * progress, also between turns, until a report, a failure or a question. The approval stays, so a later `done` is accepted. Where the playbook sets
 * `approveInNewSession`, Approve queues a task session that runs the prompt, as every later start of the work item does until it is done. A
 * review without a prompt waits for the operator's reply in the session instead.
 */
export function approve({ item, approval, playbooks, session }: ApproveRecords, event: ApproveEvent, now: number): Outcome<ApproveChanges, ApprovalFact> {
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

  if (approvesInNewSession(item, playbooks)) {
    return {
      changes: { workItem: { id: item.id, patch: { ...statusChangePatch(item, { status: 'queued', queuedAt: now, error: null }, now), readyAt: null } }, message: null },
      fact: { type: 'approved' },
    };
  }

  if (session === null) {
    return { refused: REVIEW_SESSION_GONE };
  }

  if (session.refusesMessages !== null) {
    return { refused: `The session that reported this review takes no message now: ${session.refusesMessages} Send the prompt in a reply, or Mark done.` };
  }

  return {
    changes: {
      workItem: { id: item.id, patch: { ...statusChangePatch(item, { status: 'running', error: null }, now), readyAt: null } },
      message: { sessionId: session.id, text: approval.prompt },
    },
    fact: { type: 'approved' },
  };
}

/** Whether Approve runs the review's prompt in a new task session: the work item's playbook sets `approveInNewSession`. */
export function approvesInNewSession(item: Pick<WorkItem, 'playbook'>, playbooks: GatePlaybooks): boolean {
  return item.playbook !== null && playbooks.get(item.playbook)?.approveInNewSession === true;
}

/** Whether Approve is offered: the work item is in review with a prompt to approve. */
export function approvable(item: Pick<WorkItem, 'status'>, approval: Pick<Approval, 'prompt'> | null): boolean {
  return item.status === 'in-review' && approval !== null && approval.prompt !== null;
}

/** What a prompt that did not arrive writes: its review is open again (`release`), with the work item's status and approval state unless it is done. */
export interface PromptUnsentOutcome {
  release: boolean;
  status: { patch: Partial<NewWorkItem>; approval: ApprovalState } | null;
  fact: ApprovalFact;
}

/**
 * What an approved prompt that did not surely reach its session changes: History says why; while the review was used for it, the review is the
 * operator's again, with why. While the work item's current session is in a turn, which may be the prompt's, the review stays pending until that turn ends. An
 * older prompt's failure changes no newer approval.
 */
export function promptUnsent(item: Pick<WorkItem, 'status' | 'readyAt'> | null, approval: Pick<Approval, 'sending'> | null, session: Pick<Session, 'state'> | null, event: PromptUnsentEvent, now: number): PromptUnsentOutcome | null {
  if (item === null) {
    return null;
  }

  const release = approval?.sending === event.messageId;
  const inTurn = session?.state === 'running' || session?.state === 'waiting';
  const error = promptUnsentText(event.delivery, event.error);

  return {
    release,
    status: item.status === 'done' || !release ? null : { patch: statusChangePatch(item, { status: inTurn ? 'running' : 'in-review', error }, now), approval: inTurn ? 'pending' : 'none' },
    fact: { type: 'prompt-unsent', delivery: event.delivery, error: event.error },
  };
}

/**
 * Whether a work item becoming done keeps its approval for Reopen: its review was open, or it was approved and not yet started.
 * A done report, settled or awaiting its recheck (`reported`), covers the publication.
 */
export function keptWhenDone(item: Pick<WorkItem, 'status'>, approval: Pick<Approval, 'state' | 'sending' | 'approved'> | null, reported: boolean): boolean {
  return !reported && approval !== null && (openReview(item, approval) || (approval.approved && item.status === 'queued'));
}

/** The playbooks the review gate and Approve read, by name. */
export type GatePlaybooks = ReadonlyMap<string, Pick<Playbook, 'kind'> & Partial<Pick<TaskPlaybook, 'reviewBeforeDone' | 'approveInNewSession'>>>;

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
 * What a session's contract says, read at each start and resume: its review gate, and whether Approve runs a review's prompt in a new session.
 */
export interface ContractTerms {
  gate: ReviewGate;
  approveInNewSession: boolean;
}

/** The session's contract terms as its work item, the playbooks and the approval stand now. */
export function contractTerms(kind: SessionKind, item: Pick<WorkItem, 'playbook'>, playbooks: GatePlaybooks, approval: Pick<Approval, 'state'> | null): ContractTerms {
  return { gate: reviewGate(kind, item, playbooks, approval), approveInNewSession: approvesInNewSession(item, playbooks) };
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
