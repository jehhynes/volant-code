import { statusChangePatch } from './domain.js';
import type { NewWorkItem, Outcome } from './domain.js';
import type { HistoryLine } from './historyLine.js';
import type { Approval, ApprovalState, Session, SessionKind, Ticket, WorkItem } from '../model.js';
import type { Playbook, TaskPlaybook } from '../settings/playbook.js';
import type { ConversationMessage } from '../conversation/conversation.js';
import { isSession } from '../sources/builtInSources.js';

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
      return { category: 'you', icon: 'check', text: 'You approved it', tone: 'accent' };
    case 'prompt-unsent':
      return { category: 'session', icon: 'warning', text: promptUnsentText(fact.delivery, fact.error), tone: 'warning' };
  }
}

/** Why an approved prompt did not surely reach its session, and what the operator can do: the work item's error and History's line. */
export function promptUnsentText(delivery: PromptUnsentDelivery, error: string): string {
  return delivery === 'not-sent'
    ? `The approved prompt did not reach the session: ${error} Approve again, reply in the session, or Mark done.`
    : `The approved prompt may not have reached the session: ${error} Check its conversation before you Approve again.`;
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
 * What Approve writes: the prompt, sent as the operator's next message to the session that reported the review, which leaves the review open;
 * or, where the playbook runs it in a new session, the new status with the times that change with it, and the approval, approved and held by
 * no run.
 */
export type ApproveChanges =
  | { message: { sessionId: string; text: string } }
  | { workItem: { id: number; patch: Partial<NewWorkItem> }; approvalState: ApprovalState; approved: boolean };

export const REVIEW_SESSION_GONE = 'The session that reported this review is gone; send the prompt in a reply, or Mark done.';

export const PROMPT_SENDING = 'The approved prompt is on its way to the session; Approve again once its turn has started or its delivery failed.';

/**
 * Approve sends the review's prompt as the operator's next message to the session that reported it, as a reply does: its turn holds the review,
 * so a later `done` is accepted, and a turn that ends without a report returns the work item to Ready for review. Where the playbook sets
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

  // Its prompt goes once: until the session's turn takes it or its delivery fails.
  if (approval.sending !== null) {
    return { refused: PROMPT_SENDING };
  }

  if (approvesInNewSession(item, playbooks)) {
    return {
      changes: { workItem: { id: item.id, patch: statusChangePatch(item, { status: 'queued', queuedAt: now, error: null }, now) }, approvalState: 'none', approved: true },
      fact: { type: 'approved' },
    };
  }

  if (session === null) {
    return { refused: REVIEW_SESSION_GONE };
  }

  if (session.refusesMessages !== null) {
    return { refused: `The session that reported this review takes no message now: ${session.refusesMessages} Send the prompt in a reply, or Mark done.` };
  }

  return { changes: { message: { sessionId: session.id, text: approval.prompt } }, fact: { type: 'approved' } };
}

/** Whether Approve runs the review's prompt in a new task session: the work item's playbook sets `approveInNewSession`. */
export function approvesInNewSession(item: Pick<WorkItem, 'playbook'>, playbooks: GatePlaybooks): boolean {
  return item.playbook !== null && playbooks.get(item.playbook)?.approveInNewSession === true;
}

/** Whether Approve is offered: the work item is in review with a prompt to approve that is not on its way to the session. */
export function approvable(item: Pick<WorkItem, 'status'>, approval: Pick<Approval, 'prompt' | 'sending'> | null): boolean {
  return item.status === 'in-review' && approval !== null && approval.prompt !== null && approval.sending === null;
}

/** The states of a session in its turn (`TURN_IN_PROGRESS`), which starts.ts holds; importing it here would make an import cycle. */
const IN_TURN: ReadonlySet<Session['state']> = new Set(['starting', 'running', 'waiting']);

/**
 * Whether the session's turn took the approved prompt in `message`, so its hold on Approve ends: a turn started after it was sent and moved the
 * work item out of review, or the agent received it (`provisional` false) and its turn ended since. A turn first seen waiting on a prompt leaves
 * the work item in review, so it holds; a prompt queued behind a running turn stays held through that turn's end; a message that is gone settled
 * through `promptUnsent`.
 */
export function promptTaken(
  message: Pick<ConversationMessage, 'at' | 'delivery' | 'provisional'> | null,
  session: Pick<Session, 'state' | 'stateAt' | 'turnAt'> | null,
  item: Pick<WorkItem, 'status'> | null,
): boolean {
  if (message === null || session === null || item === null) {
    return true;
  }

  if (message.delivery === 'open') {
    return false;
  }

  return ((session.turnAt ?? 0) > message.at && item.status !== 'in-review') || (!message.provisional && !IN_TURN.has(session.state) && session.stateAt > message.at);
}

/**
 * What an approved prompt that did not surely reach its session changes: the hold it still has ends, and History and a work item that is not done
 * say why. One that fails after a turn ended its hold, as a sent prompt its transcript never showed, is still told, and ends no newer hold.
 */
export function promptUnsent(item: Pick<WorkItem, 'status'> | null, approval: Pick<Approval, 'sending'> | null, event: PromptUnsentEvent): { release: boolean; error: string | null; fact: ApprovalFact } | null {
  if (item === null) {
    return null;
  }

  return {
    release: approval?.sending === event.messageId,
    error: item.status === 'done' ? null : promptUnsentText(event.delivery, event.error),
    fact: { type: 'prompt-unsent', delivery: event.delivery, error: event.error },
  };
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
 * What a session's contract says, read at each start and resume: its review gate, whether Approve runs a review's prompt in a new session, and
 * whether it names itself with a `[title: …]` line, as a session work item's task session does.
 */
export interface ContractTerms {
  gate: ReviewGate;
  approveInNewSession: boolean;
  titles: boolean;
}

/** The session's contract terms as its work item and ticket, the playbooks and the approval stand now. */
export function contractTerms(kind: SessionKind, item: Pick<WorkItem, 'playbook'>, ticket: Pick<Ticket, 'source'>, playbooks: GatePlaybooks, approval: Pick<Approval, 'state'> | null): ContractTerms {
  return { gate: reviewGate(kind, item, playbooks, approval), approveInNewSession: approvesInNewSession(item, playbooks), titles: kind === 'task' && isSession(item, ticket) };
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
