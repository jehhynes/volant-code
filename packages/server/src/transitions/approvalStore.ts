import { APPROVED_PROMPT, approve, promptUnsent } from '@volant/domain/transitions/approval';
import type { ApprovalFact, ApproveEvent, GatePlaybooks, PromptUnsentEvent } from '@volant/domain/transitions/approval';
import type { FactLog } from '@volant/domain/transitions/historyLine';
import type { Session } from '@volant/domain/model';
import type { ConversationQueries } from '../db/conversation.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import { applyPickSession } from './workItemCommandsStore.js';
import type { PickStore } from './workItemCommandsStore.js';
import type { SettleContext, StatusContext } from './statusStore.js';

/** What Approve reads and writes: a reply's pick of the session that reported the review, and the message carrying the prompt. */
type ApprovalStore = PickStore & {
  work: Pick<WorkQueries, 'workItem' | 'approval' | 'updateWorkItem' | 'setApprovalState' | 'setApproved' | 'setSending'>;
  sessions: Pick<SessionQueries, 'session' | 'sessionsFor' | 'updateSession' | 'endDoneCheck'>;
  conversations: Pick<ConversationQueries, 'addMessage' | 'message'>;
};

/** What Approve reads besides the store, and where it adds the prompt's dispatch. */
export type ApprovalContext = StatusContext & SettleContext & {
  playbooks: GatePlaybooks;
  /** Why the session takes no message now: its harness's view, its conversation's adapter, and for an ended session why it cannot resume. */
  refusesPrompt(session: Session): string | null;
  /** Dispatches the stored message once the event is stored. */
  send(message: { workItemId: number; sessionId: string; messageId: string }): void;
};

/**
 * Loads the records Approve declares, runs it, and writes the changes and the History fact it returns; returns the refusal, or null. A prompt
 * for the session that reported the review goes as a reply typed in that session does: it becomes the work item's session first, if a later one
 * replaced it. The message is stored with the approval in the event's transaction, so a server that stops before typing it settles it as not
 * sent, which the operator sees, and never types it again.
 */
export function applyApprove(store: ApprovalStore, log: FactLog<ApprovalFact>, context: ApprovalContext, event: ApproveEvent): string | null {
  const item = store.work.workItem(event.workItemId);
  const approval = item === null ? null : store.work.approval(item.id);
  const reporter = approval?.sessionId == null ? null : store.sessions.session(approval.sessionId);
  const session = reporter === null ? null : { id: reporter.id, refusesMessages: context.refusesPrompt(reporter) };
  const outcome = approve({ item, approval, playbooks: context.playbooks, session }, event, context.now);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  const { changes } = outcome;

  if (changes.message !== null) {
    const picked = applyPickSession(store, { ...context, refusesMessages: (session) => context.refusesPrompt(session) }, { type: 'pick-session', workItemId: event.workItemId, sessionId: changes.message.sessionId });

    if ('refused' in picked) {
      return picked.refused;
    }

    const id = `m-${APPROVED_PROMPT}${event.workItemId}-${context.now}`;

    store.conversations.addMessage({
      id,
      sessionId: reporter!.id,
      workItemId: event.workItemId,
      at: context.now,
      origin: 'typed',
      text: changes.message.text,
      transcriptUuid: null,
      provisional: true,
      withdrawn: false,
      delivery: 'open',
      error: null,
      opId: `${APPROVED_PROMPT}${event.workItemId}-${context.now}`,
      pastedAt: null,
      launch: reporter!.launchId ?? null,
      answers: [],
    });
    // The review's session starts new work, so its done report from before the review no longer settles the work item, as at a turn's start.
    store.sessions.updateSession(reporter!.id, { outcome: null, outcomeDetail: null });
    store.sessions.endDoneCheck(reporter!.id);
    store.work.updateWorkItem(event.workItemId, changes.workItem.patch);
    store.work.setApprovalState(event.workItemId, 'none');
    store.work.setSending(event.workItemId, id);
    // An event has one fact: History says the operator approved it, not that the reply moved to that session.
    log.recordFact(outcome.fact);
    context.send({ workItemId: event.workItemId, sessionId: reporter!.id, messageId: id });
    return null;
  }

  store.work.updateWorkItem(changes.workItem.id, changes.workItem.patch);
  store.work.setApprovalState(changes.workItem.id, 'none');
  store.work.setApproved(changes.workItem.id, true);
  log.recordFact(outcome.fact);
  return null;
}

/** An approved prompt that did not surely reach its session (`promptUnsent`): its review is open again, and the work item and History say why and what to do. */
export function applyPromptUnsent(store: Pick<ApprovalStore, 'work' | 'sessions'>, log: FactLog<ApprovalFact>, event: PromptUnsentEvent, now: number): void {
  const item = store.work.workItem(event.workItemId);
  const outcome = promptUnsent(item, item === null ? null : store.work.approval(item.id), item === null ? null : (store.sessions.sessionsFor(item.id).at(-1) ?? null), event, now);

  if (outcome === null) {
    return;
  }

  if (outcome.release) {
    store.work.setSending(event.workItemId, null);
  }

  if (outcome.status !== null) {
    store.work.updateWorkItem(event.workItemId, outcome.status.patch);
    store.work.setApprovalState(event.workItemId, outcome.status.approval);
  }

  log.recordFact(outcome.fact);
}
