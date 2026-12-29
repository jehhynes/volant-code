import type { HistoryLine } from './historyLine.js';
import { timeAt } from '@volant/shared/time';
import { t } from '@volant/shared/language/serverTexts';

// The facts of what the server finds on its own, a snooze's end, a worktree found by its branch and a schedule's change or due run, and their
// History entries, kept apart from the flow so History's formatters import no settings or flow code.

/** What the server records in History when it finds a change itself. */
export type ServerFact =
  | { type: 'snooze-ended' }
  | { type: 'worktree-found'; path: string; branch: string }
  | { type: 'schedule-removed' }
  /** `runs`: when the schedule runs now, in words (`scheduleText`). */
  | { type: 'schedule-changed'; runs: string }
  /** `skipped`: the run made no work item, because one is still open. */
  | { type: 'schedule-due'; dueAt: number; skipped: boolean };

/** A server fact's History entry; `now` words a due run's time. */
export function serverLine(fact: ServerFact, now: number): HistoryLine {
  switch (fact.type) {
    case 'snooze-ended':
      return { category: 'ticket', icon: 'bell', text: t('history.snoozeEnded.event'), says: ['snoozed'] };
    case 'worktree-found':
      return { category: 'ticket', icon: 'repo', text: fact.branch ? t('history.worktreeFoundOnBranch.event', { path: fact.path, branch: fact.branch }) : t('history.worktreeFound.event', { path: fact.path }), folder: fact.path, says: ['*'] };
    // A schedule's change, such as of its title, or its removal, has no headline; its lines say it, its timing after the change lines.
    case 'schedule-removed':
      return { category: 'ticket', icon: 'issues', text: '', lines: [t('history.scheduleRemoved.event')] };
    case 'schedule-changed':
      return { category: 'ticket', icon: 'issues', text: '', lines: [t('history.scheduleRuns.event', { schedule: fact.runs })] };
    case 'schedule-due':
      return fact.skipped
        ? { category: 'ticket', icon: 'calendar', text: t('history.scheduleSkipped.event', { time: timeAt(fact.dueAt, now) }), tone: 'warning' }
        : { category: 'ticket', icon: 'calendar', text: t('history.scheduleDue.event', { time: timeAt(fact.dueAt, now) }) };
  }
}
