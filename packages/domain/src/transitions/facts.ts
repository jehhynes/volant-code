import { approvalLine } from './approval.js';
import type { ApprovalFact } from './approval.js';
import { assignmentLine } from './assignmentHistory.js';
import type { AssignmentFact, TicketKey } from './assignmentHistory.js';
import { commandLine } from './commandHistory.js';
import type { CommandFact } from './commandHistory.js';
import type { HistoryLine } from './historyLine.js';
import { serverLine } from './serverHistory.js';
import type { ServerFact } from './serverHistory.js';
import { operatorActionLine } from './operatorActions.js';
import type { OperatorActionFact } from './operatorActions.js';
import type { Registry } from '@volant/shared/registry';
import { canonicalReport } from '@volant/shared/reports/reportArgs';
import { reportLine } from '../reports/reports.js';
import type { ReportFact, ReportTool } from '../reports/reports.js';
import { observedLine, sessionLine } from './sessionHistory.js';
export { limitText } from './sessionHistory.js';
import { storedObserved } from './sessionHistory.js';
import type { ObservedFact, ObservedSessions, SessionFact, SessionNames } from './sessionHistory.js';
export type { LimitFact, SessionObservation } from './sessionHistory.js';
import { triageLine } from './triage.js';
import type { TriageFact } from './triage.js';
import { english } from '@volant/shared/language/texts';

/**
 * The fact of an event whose changes are its whole record, naming what the event was and what it read: its entry has no headline of its
 * own, so its first change heads it, as for a poll, a session's end or a work item's next start from the queue.
 */
export type RecordFact =
  | { type: 'polled'; source: string }
  | { type: 'poll-failed'; source: string; error: string }
  | { type: 'ticked' }
  | { type: 'schedule-checked' }
  | { type: 'session-end-read'; cause: string }
  | { type: 'roster-read' }
  | { type: 'state-read' }
  | { type: 'idle-released' }
  | { type: 'resume-launched' }
  | { type: 'release-canceled' }
  /** A done report's second read: whether the ticket is `assigned`, or why the lookup `failed`. */
  | { type: 'done-check-read'; attempt: number; assigned?: boolean; failed?: string }
  /** A session work item made; `by`: the paired environment's session that asked for it, as `Claude session s-9 on laptop (<its work item>)`. */
  | { type: 'session-opened'; by?: string }
  | { type: 'item-session-started' }
  | { type: 'conversation-titled'; title: string }
  /** A step of a switch of a session's mode before its end, whose changes are its record. */
  | { type: 'mode-switch-stepped' }
  /** A triage's result or failure for an attempt that already ended, or whose triage or work item is gone. */
  | { type: 'triage-dropped' }
  /** The fact an event is stored with, until its transition ends; one refused without asking for anything keeps it. */
  | { type: 'changed' };

/** A typed fact the server records with every event it stores, which its area's formatter words for History. */
export type HistoryFact = OperatorActionFact | AssignmentFact | TriageFact | ReportFact | ApprovalFact | CommandFact | SessionFact | ObservedFact | ServerFact | RecordFact;

/** A History fact as read from the store, with what an older build recorded read as this build records it. */
export function storedFact(fact: HistoryFact): HistoryFact {
  return fact.type === 'observed' ? storedObserved(fact) : fact;
}


/**
 * What a formatter reads besides its fact: the ticket whose History shows it and the work item of the entry, null for the ticket's own; the
 * time other times are worded against; the report tools; how the entry names the event's session, and reads any session; and how it names a
 * ticket.
 */
export interface FactContext {
  ticketId: number;
  workItemId: number | null;
  now: number;
  reports: Registry<ReportTool>;
  session: SessionNames;
  sessions: ObservedSessions;
  key: TicketKey;
}

/** A fact's History entry, null for a fact outside this ticket, or undefined for an unrecognized stored type. */
export function factLine(fact: HistoryFact, context: FactContext): HistoryLine | null | undefined {
  switch (fact.type) {
    case 'snoozed':
    case 'unsnoozed':
    case 'commented':
    case 'renamed':
    case 'customized':
    case 'moved':
    case 'position-reset':
      return operatorActionLine(fact, context.now);
    case 'picked':
    case 'pool-retriaged':
    case 'started-here':
    case 'claim-released':
    case 'claim-reported':
    case 'environment-claimed':
    case 'ticket-reported':
      return assignmentLine(fact, context.ticketId, context.key);
    case 'triaged':
    case 'triage-failed':
    case 'triage-canceled':
      return triageLine(fact);
    case 'approved':
    case 'prompt-unsent':
      return approvalLine(fact);
    case 'report':
      // A report an earlier server logged as `approval` reads as the `review` that replaced it.
      return reportLine(context.reports.get(canonicalReport(fact.report.kind)), fact.report, context.ticketId);
    case 'started':
    case 'start-changed':
    case 'retried':
    case 'marked-done':
    case 'reopened':
    case 'stop-asked':
    case 'deleted':
    case 'adhoc-created':
    case 'schedule-run':
    case 'item-session-asked':
    case 'item-session-stopping':
    case 'continued':
    case 'session-picked':
      return commandLine(fact);
    case 'session-started':
    case 'session-start-failed':
    case 'session-start-unconfirmed':
    case 'stopped':
    case 'stop-failed':
    case 'held-resumed':
    case 'limit-found':
    case 'limit-attempted':
    case 'limit-skipped':
    case 'mode-switched':
    case 'mode-switch-failed':
    case 'model-switched':
    case 'child-started':
    case 'message-sent':
    case 'message-got':
      return sessionLine(fact, context.session, context.now);
    case 'observed':
      return observedLine(fact, context.workItemId, context.sessions, context.now);
    case 'snooze-ended':
    case 'worktree-found':
    case 'schedule-removed':
    case 'schedule-changed':
    case 'schedule-due':
      return serverLine(fact, context.now);
    case 'session-opened':
      // A session work item a paired environment's session asked for names it; one made here has no headline.
      return fact.by === undefined ? { category: 'ticket', icon: 'circle-small', text: '' } : { category: 'session', icon: 'remote', text: english.t('history.madeAtRequest.event', { session: fact.by }) };
    case 'polled':
    case 'poll-failed':
    case 'ticked':
    case 'schedule-checked':
    case 'session-end-read':
    case 'roster-read':
    case 'state-read':
    case 'triage-dropped':
    case 'idle-released':
    case 'resume-launched':
    case 'release-canceled':
    case 'done-check-read':
    case 'item-session-started':
    case 'conversation-titled':
    case 'mode-switch-stepped':
    case 'changed':
      return { category: 'ticket', icon: 'circle-small', text: '' };
  }

  // A fact type with no case fails the typecheck here: History leaves out an entry with no headline, so a missed type would vanish silently.
  // A stored type this build does not know still reaches this line at run time.
  void (fact satisfies never);

  return undefined;
}
