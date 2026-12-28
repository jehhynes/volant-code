import type { FactLog } from '@volant/domain/transitions/historyLine';
import { activeChild } from '@volant/domain/list/group';
import { keptReport } from '@volant/domain/reports/reports';
import type { ReportChanges, ReportFact, ReportReads, ReportTool } from '@volant/domain/reports/reports';
import type { Session } from '@volant/domain/model';
import type { ConversationQueries } from '../db/conversation.js';
import type { Playbook } from '@volant/domain/settings/playbook';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import type { Registry } from '@volant/shared/registry';
import { markDone } from '../transitions/statusStore.js';
import { applyConversationTitle } from '../transitions/adhocStore.js';
import type { StatusContext } from '../transitions/statusStore.js';

/** The queries a report transition reads and writes, and History's facts. */
export interface ReportStore extends FactLog<ReportFact> {
  work: Pick<WorkQueries, 'workItem' | 'ticket' | 'updateTicket' | 'linkWorktree' | 'addLink' | 'setLinkOwner' | 'updateWorkItem' | 'setApproval' | 'approval' | 'setApprovalState' | 'setApproved' | 'setSending'>;
  sessions: Pick<SessionQueries, 'sessionsFor' | 'updateSession' | 'doneCheck' | 'startDoneCheck' | 'endDoneCheck'>;
  conversations: Pick<ConversationQueries, 'setState' | 'answered'>;
}

/** The records read from the session's work item. */
const ITEM_READS: ReadonlySet<keyof ReportReads> = new Set(['ticketId', 'latest', 'item']);

/** What the server loads a report transition's declared records from, besides the store. */
export interface ReportConfig {
  playbooks: ReadonlyMap<string, Playbook>;
}

/**
 * Authorizes a session's report by its stored contract and applies it with its tool's transition; returns the
 * refusal, or null. `context` as for `applyReport`.
 */
export function applySessionReport(store: ReportStore, config: ReportConfig, tools: Registry<ReportTool>, session: Session, reported: { kind: string } & Record<string, unknown>, context: StatusContext): string | null {
  if (session.state === 'ended' && session.outcome === 'failed' && session.nativeSessionId === null && session.shortId === null) {
    return 'The session failed to start; retry the work item before reporting.';
  }

  const tool = tools.get(reported.kind);

  // A session started before a report was removed still lists it, such as the task report.
  if (!session.reports.includes(reported.kind) || tool === undefined) {
    return `This session's report contract does not offer the ${reported.kind} report.`;
  }

  // A report after Open in Claude or Codex comes from the session the operator resumed, so its question no longer waits.
  if (session.outcome === 'opened') {
    store.sessions.updateSession(session.id, { outcome: null, outcomeDetail: null });
  }


  const { kind, ...input } = reported;

  return applyReport(store, config, kind, tool, session, input, context);
}

/**
 * Why a child of the work item refuses a done or review report, or null: the work item settles only once its children have. The report service
 * asks before its other checks, so this refusal comes first; the report's transition asks again.
 */
export function childRefusal(sessions: Pick<SessionQueries, 'sessionsFor'>, kind: string, workItemId: number): string | null {
  const working = kind === 'done' || kind === 'review' ? activeChild(sessions.sessionsFor(workItemId)) : null;

  return working === null ? null : `Stop ${working.id} or let it finish first.`;
}

/**
 * Loads the records a report transition declares, runs it, and writes the changes it returns with the report's History fact; returns the
 * refusal, or null. The caller has authorized the session's report. A work item a done report makes done ends its
 * held sessions, whose releases go to `context.actions`.
 */
export function applyReport(store: ReportStore, config: ReportConfig, kind: string, tool: ReportTool, session: Session, input: Record<string, unknown>, context: StatusContext): string | null {
  const { now } = context;
  const reads = tool.reads ?? [];
  const working = childRefusal(store.sessions, kind, session.workItemId);

  if (working !== null) {
    return working;
  }

  const records: { session: Session } & Partial<ReportReads> = { session };

  if (reads.some((read) => ITEM_READS.has(read))) {
    const item = store.work.workItem(session.workItemId)!;

    if (reads.includes('ticketId')) {
      records.ticketId = item.ticketId;
    }

    // A child session's reports, its stage and links, apply while its work item is open, though it is never the current session.
    if (reads.includes('latest')) {
      records.latest = item.status !== 'done' && (session.kind === 'child' || store.sessions.sessionsFor(item.id).at(-1)?.id === session.id) ? item : null;
    }

    if (reads.includes('item')) {
      records.item = item;
    }
  }

  if (reads.includes('approval')) {
    records.approval = store.work.approval(session.workItemId);
  }

  if (reads.includes('playbooks')) {
    records.playbooks = config.playbooks;
  }


  if (reads.includes('doneCheck')) {
    records.doneCheck = store.sessions.doneCheck(session.id);
  }

  // Each transition reads only the records it declares, which are loaded above.
  const outcome = tool.apply(records as Parameters<NonNullable<ReportTool['apply']>>[0], input, now);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  write(store, outcome.changes);

  // Another area's status change, written after the report's own changes.
  if (outcome.changes.done !== undefined) {
    markDone(store, context, outcome.changes.done, 'session', null);
  }

  store.recordFact({ type: 'report', report: keptReport({ kind, ...input }) });
  return null;
}

/** Writes a transition's changes. */
function write(store: ReportStore, changes: ReportChanges): void {
  if (changes.state !== undefined) {
    store.conversations.setState(changes.state);
  }

  if (changes.worktree !== undefined) {
    store.work.linkWorktree(changes.worktree);
  }

  if (changes.link !== undefined) {
    store.work.addLink(changes.link);
  }

  if (changes.linkOwner !== undefined) {
    const { ticketId, target, workItemId } = changes.linkOwner;

    store.work.setLinkOwner(ticketId, target, workItemId);
  }

  if (changes.reportedDone !== undefined) {
    store.sessions.updateSession(changes.reportedDone, { outcome: 'done', outcomeDetail: null });
  }

  if (changes.doneCheck !== undefined) {
    store.sessions.startDoneCheck(changes.doneCheck);
  }

  if (changes.doneCheckDropped !== undefined) {
    store.sessions.endDoneCheck(changes.doneCheckDropped);
  }

  if (changes.approval !== undefined) {
    store.work.setApproval(changes.approval);
  }

  if (changes.workItem !== undefined) {
    store.work.updateWorkItem(changes.workItem.id, changes.workItem.patch);
  }


  if (changes.playbook !== undefined) {
    store.work.updateWorkItem(changes.playbook.workItemId, { playbook: changes.playbook.playbook });
  }

  if (changes.sessionTitle !== undefined) {
    const { sessionId, workItemId, title } = changes.sessionTitle;

    store.sessions.updateSession(sessionId, { title });
    // In this transaction, not as a flow event, which would nest one.
    applyConversationTitle(store.work, store.sessions, (id) => store.conversations.answered(id), { type: 'conversation-title', workItemId, text: title, origin: 'reply', sessionId });
  }

}
