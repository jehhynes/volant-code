// The History view's model, which the web page's History tab draws. Imports only types and browser-safe modules, so a browser
// bundle can import it through `@volant/server/history`. Every event the server stores has a typed fact, worded by the fact's formatter,
// and each change it recorded is worded by `changeLines`.
import { t } from '@volant/shared/language/serverTexts';
import { shownTitle } from '@volant/domain/model';
import type { PlainKey } from '@volant/shared/language/texts';
import type { Change, PlainField } from '../db/changes.js';
import type { HistoryEvent, TicketHistory } from '../db/store.js';
import type { ConversationState } from '@volant/domain/conversation/conversation';
import type { HistoryCategory, HistoryLine } from '@volant/domain/transitions/historyLine';
import type { HistoryFact } from '@volant/domain/transitions/facts';
import type { Session, WorkItemStatus } from '@volant/domain/model';
import type { HarnessSessionView, WaitKind } from '@volant/domain/contract/harness';
import { factLine } from '@volant/domain/transitions/facts';
import { SESSION_STATE_KEYS } from '@volant/domain/transitions/sessionHistory';
import { builtInSource } from '@volant/domain/sources/builtInSources';
import { DONE_KEYS } from '@volant/shared/list/marks';
import { reportTools } from '@volant/domain/reports/reports';
import type { Registry } from '@volant/shared/registry';
import type { ReportTool } from '@volant/domain/reports/reports';
import { timeAt } from '@volant/shared/time';
import { modelName } from '@volant/shared/models';
import { shownKey } from './rows.js';
import type { KeyLabels } from './rows.js';

/** The start of the outcome detail a done report waiting for the second read logged before its done check was a record, and its words. */
const UNCONFIRMED_STORED = 'Waiting to read the ticket again';

/** A session's outcome detail in History's words. */
export function outcomeText(detail: string): string {
  return detail.startsWith(UNCONFIRMED_STORED) ? `${t('history.checkingAssignment.event')}${detail.slice(UNCONFIRMED_STORED.length)}` : detail;
}

/** The filter chips of History. */
export type Category = HistoryCategory;

export const historyCategories = (): { key: Category; label: string; icon: string }[] => [
  { key: 'state', label: t('history.states.label'), icon: 'pulse' },
  { key: 'you', label: t('history.you.label'), icon: 'account' },
  { key: 'session', label: t('history.sessions.label'), icon: 'terminal' },
  { key: 'report', label: t('history.reports.label'), icon: 'comment' },
  { key: 'triage', label: t('history.triage.label'), icon: 'filter' },
  { key: 'ticket', label: t('history.ticket.label'), icon: 'issues' },
];

export type Tone = 'error' | 'warning' | 'success' | 'accent' | null;

/** Something an entry names that the operator can open; `open` is a message the extension's History link handler takes. */
export interface EntryLink {
  label: string;
  icon: string;
  title: string;
  open: { type: string; [key: string]: unknown };
}

export interface Entry {
  key: string;
  at: number;
  category: Category;
  icon: string;
  text: string;
  /** The other rows the event changed, one line each. */
  lines: string[];
  /** Longer text, such as a question or an error, shown under the entry. */
  detail: string | null;
  shortId: string | null;
  links: EntryLink[];
  tone: Tone;
  refused: string | null;
  /** Only a session's live state changed; long runs of these collapse. */
  stateChange: boolean;
  /** For a `state` entry, the state it shows: a reply's, or the one a stage report stored; null otherwise. */
  stateId: string | null;
  /** A stage report's state, whose entry comes from the activity log. */
  stage: boolean;
}

export interface Section {
  key: string;
  workItemId: number | null;
  title: string;
  status: string;
  tone: Tone;
  facts: string[];
  /** The prompt of an ad-hoc or task work item, which no other place shows; null otherwise. */
  prompt: string | null;
  entries: Entry[];
}

export interface HistoryView {
  key: string;
  title: string;
  url: string;
  /** The repository root's folder name; null for a ticket without one. */
  repo: string | null;
  /** The newest work item's status and its tone, or the pool or no work item. */
  status: string;
  tone: Tone;
  /** The newest work item's playbook; null with none. */
  playbook: string | null;
  /** The summary line: arrival time, the time it waited on the operator, work items, sessions and their time, a snooze. */
  facts: string[];
  links: EntryLink[];
  sections: Section[];
}

/** The key of each status's name. */
const STATUS_KEYS: Record<WorkItemStatus, PlainKey> = {
  triaging: 'common.workItem.triaging.status',
  unstarted: 'common.workItem.notStarted.status',
  queued: 'common.workItem.queued.status',
  setup: 'common.workItem.preparingWorktree.status',
  running: 'common.workItem.running.status',
  'in-review': 'common.workItem.inReview.status',
  finished: 'common.workItem.finishedTurn.status',
  blocked: 'common.workItem.blocked.status',
  failed: 'common.workItem.failed.status',
  done: 'common.workItem.done.status',
};

/** A status in words; one no build has, as it is. */
export const statusWords = (status: WorkItemStatus): string => (status in STATUS_KEYS ? t(STATUS_KEYS[status]) : status);

/** The statuses an earlier server logged, by the status that replaced them. */
const EARLIER_STATUSES: Readonly<Record<string, WorkItemStatus>> = { 'awaiting-approval': 'in-review' };

const currentStatus = (status: WorkItemStatus): WorkItemStatus => EARLIER_STATUSES[status] ?? status;

/** A logged change with the statuses it names as they are now called. */
function currentChange(change: Change): Change {
  return change.type === 'status'
    ? { ...change, from: currentStatus(change.from), to: currentStatus(change.to) }
    : change.type === 'work-item-added'
      ? { ...change, status: currentStatus(change.status) }
      : change;
}

/** Statuses that wait for the operator. */
const NEEDS_YOU: ReadonlySet<string> = new Set(['unstarted', 'in-review', 'finished', 'blocked', 'failed']);

/** What History reads of one recorded change. */
interface Shown {
  /** The store write that made it, counted in the event. */
  write: number;
  entity: Extract<Change, { type: 'field' }>['entity'];
  workItemId: number | null;
  sessionId: string | null;
  /** A work item's status before and after; null when it did not change. */
  status: [unknown, unknown] | null;
  /** A session's state before and after; null when it did not change. */
  state: [unknown, unknown] | null;
  /** Whether it changed a started session's state, its detail or its copy. */
  session: boolean;
  /** A session's short ID before and after; null when it did not change. */
  shortId: [unknown, unknown] | null;
  /** Whether it released a claim because the work item that reported it ended. */
  claimReleased: boolean;
  /** Its lines, without the fields in `skip`, or `*` for all but a session's start. */
  lines: (skip: ReadonlySet<string>) => string[];
}

/** The row each recorded change is of. */
const ENTITIES: Record<Exclude<Change['type'], 'field'>, Shown['entity']> = {
  'ticket-added': 'ticket',
  assigned: 'ticket',
  pool: 'ticket',
  title: 'ticket',
  blockers: 'ticket',
  snoozed: 'ticket',
  claim: 'ticket',
  'source-id': 'ticket',
  'work-item-added': 'workItem',
  status: 'workItem',
  error: 'workItem',
  warning: 'workItem',
  playbook: 'workItem',
  unassigned: 'workItem',
  'task-prompt': 'workItem',
  'session-added': 'session',
  'session-state': 'session',
  outcome: 'session',
  released: 'session',
  'short-id': 'session',
  'triage-added': 'triage',
  'triage-attached': 'triage',
  'triage-chose': 'triage',
  'triage-error': 'triage',
  'triage-discarded': 'triage',
  'worktree-added': 'worktree',
  'worktree-moved': 'worktree',
  'link-added': 'link',
  'link-renamed': 'link',
};

/** When (`timeAt`): `8:44 AM` on `now`'s day, else with the day, `Tue, Nov 24, 8:44 AM`. */
export function timeText(time: number, now = Date.now()): string {
  return timeAt(time, now);
}

/** A duration such as `45s`, `12m`, `2h 5m` or `3d 4h`. */
export function durationText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (minutes < 1) {
    return `${seconds}s`;
  }

  if (hours < 1) {
    return `${minutes}m`;
  }

  return days < 1 ? `${hours}h ${minutes % 60}m` : `${days}d ${hours % 24}h`;
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

/** How History shows a session: as its harness views it, and its harness's name. */
export interface HistoryHarnesses {
  view(session: Session): HarnessSessionView;
  label(harness: string): string;
}

/**
 * What a click on a session opens: the session in its harness, unless it still runs unreleased, its harness cannot resume it, or it has no
 * native ID yet; then null. A session the terminal holder holds opens in every state, by its Volant Code session ID.
 */
export function sessionOpen(session: Session, shown: HarnessSessionView): EntryLink['open'] | null {
  if (shown.console?.session !== undefined) {
    return { type: 'open', sessionId: session.id, cwd: session.cwd, harness: session.harness, session: session.id, workItemId: session.workItemId };
  }

  if (session.state !== 'starting' && session.state !== 'ended' && session.shortId !== null && (!session.released || session.releasing)) {
    return null;
  }

  // A session Volant Code never held opens nowhere.
  return session.nativeSessionId === null || !shown.held ? null : { type: 'open', sessionId: session.nativeSessionId, cwd: session.cwd, harness: session.harness, session: session.id, workItemId: session.workItemId };
}

/** A link to open a reported URL or file. */
function targetLink(label: string, target: string): EntryLink {
  return { label, icon: /^https?:\/\//i.test(target) ? 'link-external' : 'file', title: target, open: { type: 'openUrl', url: target } };
}

/** Builds the entries of a ticket's History from the server's /history reply. */
class Builder {
  readonly sessions = new Map<string, Session>();
  /** Each session's state as of the event being worded, so a change of the question alone keeps its state. */
  readonly states = new Map<string, string>();
  /** Each session's short ID changes, oldest first, so an entry names the copy the session had then. */
  readonly idChanges = new Map<string, { eventId: number; before: string }[]>();
  /** The event being worded. */
  eventId = 0;
  /** Each stage entry's session, by entry key, to find the state its report stored. */
  readonly stageSessions = new Map<string, string | null>();

  constructor(
    readonly history: TicketHistory,
    readonly reports: Registry<ReportTool>,
    readonly harnesses: HistoryHarnesses,
    readonly labels: KeyLabels,
  ) {
    for (const item of history.workItems) {
      for (const session of item.sessions) {
        this.sessions.set(session.id, session);
      }
    }

    for (const event of history.events) {
      for (const change of this.shown(event)) {
        const before = change.shortId?.[0];

        if (change.entity === 'session' && change.sessionId !== null && typeof before === 'string') {
          this.idChanges.set(change.sessionId, [...(this.idChanges.get(change.sessionId) ?? []), { eventId: event.id, before }]);
        }
      }
    }
  }

  /** What History reads of the changes the event recorded. */
  shown(event: HistoryEvent): Shown[] {
    return event.changes.flatMap((changes, write) => changes.map((change) => this.recorded(change, write)));
  }

  recorded(logged: Change, write: number): Shown {
    const change = currentChange(logged);
    const entity = change.type === 'field' ? change.entity : ENTITIES[change.type];

    return {
      write,
      entity,
      workItemId: change.workItemId,
      sessionId: change.sessionId,
      status: change.type === 'status' ? [change.from, change.to] : change.type === 'work-item-added' ? [null, change.status] : null,
      state: change.type === 'session-state' ? change.state : change.type === 'session-added' ? [null, change.state] : null,
      session: change.type === 'session-state' || change.type === 'short-id',
      shortId: change.type === 'short-id' ? [change.from, change.to] : null,
      claimReleased: change.type === 'claim' && change.released === true,
      lines: (skip) => this.changeLines(change, skip),
    };
  }

  /** The short ID the session had at the event being worded, as its harness shows it. */
  shortId(sessionId: string | null): string | null {
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);
    const later = sessionId === null ? undefined : this.idChanges.get(sessionId)?.find((change) => change.eventId > this.eventId);
    const id = later?.before ?? session?.shortId ?? null;

    return id === null || session === undefined ? id : this.harnesses.view({ ...session, shortId: id }).displayId;
  }

  /** The mode the session runs in, such as Code Mode; null for none. */
  sessionMode(sessionId: string | null): string | null {
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);

    return session === undefined ? null : (this.harnesses.view(session).console?.session?.mode ?? null);
  }

  /** What the session waited on with `detail`, as its harness reads it. */
  waitsOn(sessionId: string, detail: string | null): WaitKind | null {
    const session = this.sessions.get(sessionId);

    return session === undefined ? null : this.harnesses.view({ ...session, state: 'waiting', stateDetail: detail }).waitsOn;
  }

  /** Who continues the session after a usage limit its CLI waits for, in its harness's words. */
  limitContinues(sessionId: string | null): string | null {
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);

    return session === undefined ? null : this.harnesses.view(session).limitContinues;
  }

  /** `session abc12345`, or `the session` before it has a short ID. */
  sessionName(sessionId: string | null): string {
    const id = this.shortId(sessionId);
    const parentId = sessionId === null ? null : (this.sessions.get(sessionId)?.parentId ?? null);
    const parent = parentId === null ? null : this.shortId(parentId);

    return id === null ? t('history.unnamedSession.label') : parent === null ? t('history.session.label', { session: id }) : t('history.childSession.label', { session: id, parent });
  }

  sessionLink(sessionId: string | null): EntryLink[] {
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);
    const shown = session === undefined ? null : this.harnesses.view(session);
    const open = session === undefined || shown === null ? null : sessionOpen(session, shown);

    if (session === undefined || shown === null || open === null) {
      return [];
    }

    const name = this.harnesses.label(session.harness);
    const sessionName = this.sessionName(sessionId);
    const mode = this.sessionMode(sessionId);

    return shown.console?.session !== undefined
      ? [{ label: t('history.showSession.label'), icon: 'terminal', title: capital(mode === null ? sessionName : t('history.sessionInMode.label', { session: sessionName, mode })), open }]
      : [{ label: t('history.openInHarness.label', { harness: name }), icon: 'comment-discussion', title: t('history.openInHarness.tip', { session: sessionName, harness: name }), open }];
  }

  /** A recorded change's lines, in plain words; fields in `skip` are already in the entry's text, and `*` says all but a session's start. */
  changeLines(change: Change, skip: ReadonlySet<string>): string[] {
    const all = skip.has('*');
    const says = (field: string) => all || skip.has(field);

    switch (change.type) {
      case 'ticket-added':
        return all ? [] : [change.assigned ? t('history.ticketSeenAssigned.event') : change.pool ? t('history.ticketSeenInPool.event') : t('history.ticketSeen.event'), ...blockerLines([], change.blockers)];
      case 'work-item-added':
        return all ? [] : [change.playbook ? t('history.workItemCreatedAs.event', { status: statusWords(change.status), playbook: change.playbook }) : t('history.workItemCreated.event', { status: statusWords(change.status) })];
      case 'session-added':
        return [change.kind === 'setup' ? t('history.setupStarting.event', { folder: change.cwd }) : change.kind === 'child' ? t('history.childStarting.event', { folder: change.cwd }) : t('history.taskStarting.event', { folder: change.cwd })];
      case 'triage-added':
        return all ? [] : [change.workItemId === null ? t('history.poolTriageStarted.event') : t('history.triageStarted.event')];
      case 'worktree-added':
        return all ? [] : [change.branch ? t('history.worktreeLinkedOnBranch.event', { path: change.path, branch: change.branch }) : t('history.worktreeLinked.event', { path: change.path })];
      case 'link-added':
        return all ? [] : [t('history.linkAdded.event', { link: change.label })];
      case 'triage-discarded':
        return [t('history.poolTriageDiscarded.event')];
      case 'claim':
        return says('claimKey') ? [] : [change.key === null ? t('history.claimReleased.event') : t('history.claimedByAnother.event')];
      case 'status':
        return says('status') ? [] : [change.to === 'done' ? t('history.workItemDone.event', { reason: change.doneReason === null || !(change.doneReason in DONE_KEYS) ? t('history.doneNoReason.event') : t(DONE_KEYS[change.doneReason]).toLowerCase() }) : t('history.statusChanged.event', { from: statusWords(change.from), to: statusWords(change.to) })];
      case 'error':
        return says('error') || change.error === null ? [] : [t('history.workItemError.event', { error: oneLine(change.error) })];
      case 'warning':
        return says('warning') || change.warning === null ? [] : [t('history.workItemWarning.event', { warning: oneLine(change.warning) })];
      case 'playbook':
        return says('playbook') ? [] : [change.from === null ? t('history.playbookSet.event', { playbook: str(change.to) }) : t('history.playbookChanged.event', { from: change.from, to: str(change.to) })];
      case 'unassigned':
        return says('unassignedAt') ? [] : [change.unassigned ? t('history.unassignedWhileActive.event') : t('history.assignedAgain.event')];
      case 'task-prompt':
        return says('taskPrompt') || !change.written ? [] : [t('history.promptWritten.event')];
      case 'session-state': {
        const detail = change.detail !== null && !skip.has('stateDetail') ? change.detail[1] : null;

        return says('state') || change.state === null ? [] : [detail ? t('history.sessionStateChangedWith.event', { session: this.sessionName(change.sessionId), from: t(SESSION_STATE_KEYS[change.state[0]]), to: t(SESSION_STATE_KEYS[change.state[1]]), detail: oneLine(detail) }) : t('history.sessionStateChanged.event', { session: this.sessionName(change.sessionId), from: t(SESSION_STATE_KEYS[change.state[0]]), to: t(SESSION_STATE_KEYS[change.state[1]]) })];
      }
      case 'outcome': {
        const detail = skip.has('outcomeDetail') ? null : change.detail;

        return says('outcome') || change.outcome?.[1] == null ? [] : [detail ? t('history.outcomeWith.event', { outcome: change.outcome[1], detail: oneLine(outcomeText(detail)) }) : t('history.outcome.event', { outcome: change.outcome[1] })];
      }
      case 'released':
        return says('released') ? [] : [change.released ? t('history.processReleased.event') : t('history.processHeld.event')];
      case 'triage-attached':
        return says('workItemId') ? [] : [t('history.poolTriageAttached.event')];
      case 'triage-chose':
        return says('playbook') ? [] : [t('history.triageChose.event', { playbook: str(change.playbook) })];
      case 'triage-error':
        return says('error') || change.error === null ? [] : [t('history.triageError.event', { error: oneLine(change.error) })];
      case 'assigned':
        return says('assigned') ? [] : [change.assigned ? t('history.assigned.event') : t('history.unassigned.event')];
      case 'pool':
        return says('pool') ? [] : [change.pool ? t('history.poolEntered.event') : t('history.poolLeft.event')];
      case 'title':
        return says('title') ? [] : [t('history.titleChanged.event', { from: change.from, to: change.to })];
      case 'blockers':
        return says('blockers') ? [] : blockerLines(change.from, change.to);
      case 'snoozed':
        return says('snoozed') || change.snoozed === null ? [] : [change.snoozed ? (change.until === null ? t('history.snoozedIndefinitely.event') : t('history.snoozedUntil.event', { time: timeText(change.until) })) : t('history.snoozeEnded.event')];
      case 'worktree-moved':
        return says('path') ? [] : [t('history.worktreeMoved.event', { path: change.path })];
      case 'link-renamed':
        return says('label') ? [] : [t('history.linkRenamed.event', { from: change.from, to: change.to })];
      case 'field':
        return says(change.field) ? [] : [fieldLine(change.field, change.from, change.to)];
      // Shown with the start, fact or event they belong to.
      case 'short-id':
      case 'source-id':
        return [];
    }
  }

  /**
   * The entry for an event's changes to one work item, or to the ticket when `workItemId` is null; null when neither its fact, a change nor a
   * refusal says anything there, such as an event of a deleted work item that changed nothing on the ticket.
   */
  entry(event: HistoryEvent, changes: Shown[], workItemId: number | null): Entry | null {
    this.eventId = event.id;
    const base: Entry = {
      key: `${event.id}:${workItemId ?? 't'}`,
      at: event.at,
      category: 'ticket',
      icon: 'circle-small',
      text: '',
      lines: [],
      detail: null,
      shortId: this.shortId(event.sessionId ?? changes.find((change) => change.sessionId !== null)?.sessionId ?? null),
      links: [],
      tone: null,
      refused: event.refused,
      stateChange: false,
      stateId: null,
      stage: false,
    };
    const skip = new Set<string>();
    const sessionChange = changes.find((change) => change.session);
    // The session's other changes in the same write: its state, and its copy.
    const sessionChanges = sessionChange === undefined ? [] : changes.filter((change) => change.write === sessionChange.write);
    const forked = sessionChanges.some((change) => change.shortId !== null);
    // A question changed alone keeps the session's state: the last one seen.
    const state = sessionChange === undefined ? undefined : str(sessionChanges.find((change) => change.state !== null)?.state?.[1] ?? this.states.get(sessionChange.sessionId!));
    const status = changes.find((change) => change.status !== null)?.status?.[1];
    // Work another work item's or ticket's event caused, such as a session the queue started when one ended, is worded from its own changes.
    const other = event.workItemId !== null ? event.workItemId !== workItemId : event.ticketId !== null && event.ticketId !== this.history.ticket.id;
    // The event that ended the reporting work item is about another ticket, so this ticket's entry names only the release.
    const ended = workItemId === null && changes.some((change) => change.claimReleased);
    // A follow-up's ticket words the report that queued it.
    const child = event.fact.type === 'report' ? event.fact.report['childTicketId'] : undefined;
    const foreign = other && child !== this.history.ticket.id && !ended;
    const headline = ended ? this.claimReleasedHeadline(skip) : foreign ? { refused: null } : this.fact(event, event.fact, workItemId, skip);
    const entry = { ...base, ...headline };
    // The change lines, then any lines the headline added after them.
    const lines = [...changes.flatMap((change) => change.lines(skip)), ...entry.lines];

    for (const change of changes) {
      if (change.entity === 'session' && change.sessionId !== null && change.state !== null) {
        this.states.set(change.sessionId, str(change.state[1]));
      }
    }

    if (entry.text === '') {
      const first = lines.shift();

      // A refusal is kept even with nothing else to say, such as a stage report refused for its missing headline.
      if (first === undefined && entry.refused === null) {
        return null;
      }

      entry.text = first ?? t('history.refused.event');
      entry.category = this.categoryOf(event, changes);
      entry.icon = entry.category === 'session' ? 'terminal' : entry.category === 'triage' ? 'filter' : 'issues';
    }

    entry.lines = lines;

    if (entry.stage) {
      this.stageSessions.set(entry.key, event.sessionId);
    }

    entry.stateChange = (event.type === 'marker' || event.type === 'state-observed' || event.type === 'roster') && sessionChange !== undefined && changes.length === sessionChanges.length && state !== 'ended' && !forked;
    entry.tone =
      entry.refused !== null || status === 'failed' || (state === 'failed' && entry.tone !== 'warning')
        ? 'error'
        : (entry.tone ?? (status === 'blocked' || state === 'waiting' ? 'warning' : status === 'done' ? 'success' : status === 'in-review' || status === 'finished' ? 'accent' : null));

    // Only a session's start and its questions link to it, so the timeline does not repeat the same button.
    if (entry.links.length === 0 && entry.shortId !== null && (event.type === 'session-started' || state === 'waiting')) {
      entry.links = this.sessionLink(event.sessionId ?? sessionChange?.sessionId ?? null);
    }

    return entry;
  }

  /** A source's changes belong to the ticket; the server's go with the row they changed, such as a session it started from the queue. */
  categoryOf(event: HistoryEvent, changes: Shown[]): Category {
    const entity = changes[0]?.entity;

    if (event.actor === 'source') {
      return 'ticket';
    }

    return entity === 'triage' ? 'triage' : entity === 'session' || entity === 'workItem' ? 'session' : 'ticket';
  }

  claimReleasedHeadline(skip: Set<string>): Partial<Entry> {
    skip.add('claimKey');
    return { category: 'ticket', icon: 'issues', text: t('history.claimReleasedAtEnd.event') };
  }

  /** The fact's headline; none for a fact of a type this build does not know, so its first change heads the entry, and with none there is no entry. */
  fact(event: HistoryEvent, fact: HistoryFact, workItemId: number | null, skip: Set<string>): Partial<Entry> {
    const line = factLine(fact, {
      ticketId: this.history.ticket.id,
      workItemId,
      // Against the clock, as `timeText` words other times.
      now: Date.now(),
      reports: this.reports,
      session: { name: this.sessionName(event.sessionId), mode: this.sessionMode(event.sessionId), continues: this.limitContinues(event.sessionId) },
      sessions: { name: (sessionId) => this.sessionName(sessionId), waitsOn: (sessionId, detail) => this.waitsOn(sessionId, detail), continues: (sessionId) => this.limitContinues(sessionId) },
      key: (ticket) => shownKey(ticket, { labels: this.labels }),
    });

    if (line === null || line === undefined) {
      return {};
    }

    const entry = this.line(line, skip);

    // A child session's own entries carry the child mark.
    return event.sessionId !== null && this.sessions.get(event.sessionId)?.kind === 'child' && entry.category === 'session' ? { ...entry, icon: 'type-hierarchy-sub' } : entry;
  }

  /** An entry's headline from a History line; the fields the line says go in `skip`. */
  line(line: HistoryLine, skip: Set<string>): Partial<Entry> {
    for (const field of line.says ?? []) {
      skip.add(field);
    }

    if (line.text === '') {
      return { lines: [...(line.lines ?? [])] };
    }

    const links = [
      ...(line.folder === undefined ? [] : [{ label: t('history.openFolder.label'), icon: 'folder-opened', title: line.folder, open: { type: 'openFolder', path: line.folder } }]),
      ...(line.links ?? []).map((link) => targetLink(link.label, link.target)),
    ];

    return {
      category: line.category,
      icon: line.icon,
      text: line.text,
      ...(line.stage === true ? { stage: true } : {}),
      ...(line.tone === undefined ? {} : { tone: line.tone }),
      ...(line.detail === undefined ? {} : { detail: line.detail }),
      ...(links.length === 0 ? {} : { links }),
      ...(line.lines === undefined ? {} : { lines: [...line.lines] }),
    };
  }
}

/**
 * Time each work item spent waiting for the operator, from its logged changes: a status that needs them, or a session waiting for an answer.
 * Overlapping waits count once; an open wait runs to `now`. Waits before the log began are unknown.
 */
function waitingTimes(history: TicketHistory, builder: Builder, now: number): Map<number, number> {
  const spans = new Map<number, [number, number][]>();
  const open = new Map<string, { workItemId: number; start: number }>();

  for (const event of history.events) {
    for (const { workItemId, sessionId, status, state } of builder.shown(event)) {
      if (workItemId === null || (status === null && state === null)) {
        continue;
      }

      const key = status === null ? `s${sessionId}` : `w${workItemId}`;
      const waiting = status === null ? state![1] === 'waiting' : NEEDS_YOU.has(str(status[1]));
      const started = open.get(key);

      if (started !== undefined && !waiting) {
        spans.set(started.workItemId, [...(spans.get(started.workItemId) ?? []), [started.start, event.at]]);
        open.delete(key);
      } else if (started === undefined && waiting) {
        open.set(key, { workItemId, start: event.at });
      }
    }
  }

  for (const { workItemId, start } of open.values()) {
    spans.set(workItemId, [...(spans.get(workItemId) ?? []), [start, now]]);
  }

  const waiting = new Map<number, number>();

  for (const [workItemId, list] of spans) {
    let total = 0;
    let reached = -Infinity;

    for (const [start, end] of list.sort((a, b) => a[0] - b[0])) {
      total += Math.max(0, end - Math.max(start, reached));
      reached = Math.max(reached, end);
    }

    waiting.set(workItemId, total);
  }

  return waiting;
}

function sessionTime(sessions: readonly Session[], now: number): number {
  return sessions.reduce((total, session) => total + (session.endedAt ?? now) - session.startedAt, 0);
}

/**
 * The page model of a ticket's History: a header, then a section per work item, newest first, and one for the ticket; `labels` name
 * the sources in its keys.
 */
export function historyView(history: TicketHistory, now: number, harnesses: HistoryHarnesses, labels: KeyLabels, reports: Registry<ReportTool> = reportTools()): HistoryView {
  const builder = new Builder(history, reports, harnesses, labels);
  const { ticket } = history;
  const items = new Set(history.workItems.map((item) => item.id));
  const byItem = new Map<number | null, Entry[]>();

  for (const event of history.events) {
    const groups = new Map<number | null, Shown[]>();
    const owner = (id: number | null) => (id !== null && items.has(id) ? id : null);

    for (const change of builder.shown(event)) {
      const key = owner(change.workItemId ?? event.workItemId);
      groups.set(key, [...(groups.get(key) ?? []), change]);
    }

    if (groups.size === 0) {
      groups.set(owner(event.workItemId), []);
    }

    for (const [workItemId, changes] of groups) {
      const entry = builder.entry(event, changes, workItemId);

      if (entry !== null) {
        byItem.set(workItemId, [...(byItem.get(workItemId) ?? []), entry]);
      }
    }
  }

  for (const item of history.workItems) {
    byItem.set(item.id, withStates(byItem.get(item.id) ?? [], item.states, builder));
  }

  const waiting = waitingTimes(history, builder, now);
  const sections: Section[] = history.workItems.map((item) => {
    // A moved ticket's ad-hoc work item is its first, because an ad-hoc ticket has one.
    const playbook = item.playbook ?? (builtInSource(ticket.source)?.sessions === true || (ticket.adhocKey !== null && item.id === Math.min(...history.workItems.map((other) => other.id))) ? t('history.adhocSession.label') : t('history.noPlaybook.label'));
    const facts = [t('history.created.status', { time: timeText(item.createdAt, now) })];

    if (item.doneAt !== null) {
      facts.push(t('history.doneAt.status', { time: timeText(item.doneAt, now) }));
    }

    if (item.sessions.length > 0) {
      facts.push(t('history.sessionsTime.status', { count: item.sessions.length, duration: durationText(sessionTime(item.sessions, now)) }));
    }

    if ((waiting.get(item.id) ?? 0) > 0) {
      facts.push(t('history.waitedLogged.status', { duration: durationText(waiting.get(item.id)!) }));
    }

    return {
      key: `w${item.id}`,
      workItemId: item.id,
      title: playbook,
      status: item.status === 'done' && item.doneReason !== null ? t(DONE_KEYS[item.doneReason]) : statusWords(item.status),
      tone: statusTone(item.status),
      facts,
      prompt: item.prompt,
      entries: byItem.get(item.id) ?? [],
    };
  });
  const ticketEntries = byItem.get(null) ?? [];

  if (ticketEntries.length > 0 || sections.length === 0) {
    sections.push({ key: 'ticket', workItemId: null, title: t('history.ticket.label'), status: '', tone: null, facts: [t('history.ticketGroup.note')], prompt: null, entries: ticketEntries });
  }

  const latest = history.workItems[0];
  const allSessions = history.workItems.flatMap((item) => item.sessions);
  const facts: string[] = [];

  if (ticket.arrivedAt !== null) {
    facts.push(ticket.pool ? t('history.inPoolSince.status', { time: timeText(ticket.arrivedAt, now) }) : t('history.inQueueSince.status', { time: timeText(ticket.arrivedAt, now) }));
  }

  const waited = [...waiting.values()].reduce((total, time) => total + time, 0);

  if (waited > 0) {
    facts.push(t('history.waited.status', { duration: durationText(waited) }));
  }

  facts.push(
    [
      t('history.workItems.status', { count: history.workItems.length }),
      allSessions.length === 0 ? t('history.noSessions.status') : t('history.sessionsTime.status', { count: allSessions.length, duration: durationText(sessionTime(allSessions, now)) }),
    ].join(', '),
  );

  if (ticket.snoozed) {
    facts.push(ticket.snoozedUntil === null ? t('history.snoozedIndefinitely.status') : t('history.snoozedUntil.status', { time: timeText(ticket.snoozedUntil, now) }));
  }

  const links: EntryLink[] = [];

  if (ticket.url !== '') {
    links.push({ label: t('history.openTicket.label'), icon: 'link-external', title: ticket.url, open: { type: 'openUrl', url: ticket.url } });
  }

  links.push(...history.worktrees.map((worktree) => ({ label: worktree.branch ?? t('history.worktree.label'), icon: 'repo', title: worktree.path, open: { type: 'openFolder', path: worktree.path } })));

  links.push(...history.links.map((link) => targetLink(link.label, link.target)));

  return {
    key: shownKey(ticket, { labels }),
    title: oneLine(latest === undefined ? ticket.title : shownTitle(latest, ticket)),
    url: ticket.url,
    repo: ticket.repoRoot === null || ticket.repoRoot === undefined || ticket.repoRoot === '' ? null : (ticket.repoRoot.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) ?? null),
    status: latest === undefined ? (ticket.pool ? t('history.inPool.status') : t('history.noWorkItem.status')) : latest.status === 'done' && latest.doneReason !== null ? t(DONE_KEYS[latest.doneReason]) : statusWords(latest.status),
    tone: latest === undefined ? null : statusTone(latest.status),
    playbook: latest?.playbook ?? null,
    facts,
    links,
    sections,
  };
}

function statusTone(status: WorkItemStatus): Tone {
  return status === 'failed' ? 'error' : status === 'blocked' ? 'warning' : status === 'done' ? 'success' : NEEDS_YOU.has(status) ? 'accent' : null;
}

/**
 * A work item's entries with its states. A stage entry names the state its report stored: `stage-<session>-<time>`,
 * written at the report's own time; a refused report stored none. Each reply state becomes an entry. Oldest first: by time, a state before a log event at the same time, else in
 * the log's and the states' own order, so the page, which draws newest first, puts a log event first.
 */
function withStates(entries: Entry[], states: readonly ConversationState[], builder: Builder): Entry[] {
  const byId = new Map(states.map((state) => [state.id, state]));

  for (const entry of entries) {
    if (!entry.stage || entry.refused !== null) {
      continue;
    }

    const sessionId = builder.stageSessions.get(entry.key) ?? null;
    const state = sessionId === null ? undefined : byId.get(`stage-${sessionId}-${entry.at}`);

    if (state !== undefined && state.replyId === null && state.headline === entry.text) {
      entry.stateId = state.id;
    }
  }

  const replies = states
    .filter((state) => state.replyId !== null)
    .map(
      (state): Entry => ({
        key: `state:${state.id}`,
        at: state.at,
        category: 'state',
        icon: 'pulse',
        text: state.headline,
        lines: [],
        detail: null,
        shortId: builder.shortId(state.sessionId),
        links: [],
        tone: null,
        refused: null,
        stateChange: false,
        stateId: state.id,
        stage: false,
      }),
    );

  const ranked = [...replies.map((entry, index) => ({ entry, rank: 0, index })), ...entries.map((entry, index) => ({ entry, rank: 1, index }))];

  return ranked.sort((a, b) => a.entry.at - b.entry.at || a.rank - b.rank || a.index - b.index).map(({ entry }) => entry);
}

/** The key of what History calls each field it words as `name: before → after`. */
const FIELD_KEYS: Record<PlainField, PlainKey> = {
  ref: 'history.reference.label',
  number: 'history.number.label',
  repo: 'history.repository.label',
  url: 'history.url.label',
  repoRoot: 'history.folder.label',
  source: 'history.source.label',
  sourceKey: 'history.key.label',
  adhocKey: 'history.adhocKey.label',
  model: 'history.model.label',
  harness: 'history.harness.label',
  titleOrigin: 'history.titleFrom.label',
  lastHarnessName: 'history.harnessTitle.label',
  name: 'history.name.label',
  icon: 'common.icon.label',
  letter: 'history.letter.label',
  color: 'history.color.label',
  reports: 'history.reportsOffered.label',
  focus: 'history.readFirst.label',
  branch: 'history.branch.label',
  linkedBy: 'history.linkedBy.label',
  mentioned: 'history.namedInTicket.label',
  requested: 'history.modelRequested.label',
  launched: 'history.modelId.label',
  effort: 'history.effort.label',
  speed: 'history.speed.label',
};

/** The keys of the words for the coded values of fields that have them. */
const VALUE_KEYS: Partial<Record<PlainField, Readonly<Record<string, PlainKey>>>> = {
  titleOrigin: { generated: 'history.titleFromMessage.event', 'harness-manual': 'history.titleFromHarnessName.event', 'harness-auto': 'history.titleFromHarness.event', session: 'history.titleFromCreator.event', reply: 'history.titleFromSession.event' },
  linkedBy: { report: 'history.linkedByReport.event', convention: 'history.linkedByBranch.event' },
};

/** A model reference in words: its name (`modelName`), or "the newest <family>". */
function modelWords(ref: Record<string, unknown>): string {
  return typeof ref['id'] === 'string' ? modelName(ref['id']) : typeof ref['follow'] === 'string' ? t('history.newestModel.label', { family: ref['follow'] }) : str(ref);
}

/** A field's change in words, such as `Title from: — → the first message`. */
function fieldLine(field: PlainField, before: unknown, after: unknown): string {
  const value = (value: unknown): string => {
    if (typeof value === 'boolean') {
      return value ? t('history.yes.event') : t('history.no.event');
    }

    // A model as a reference names the model or the family it follows; an earlier change holds the ID as text.
    const text = Array.isArray(value) ? value.join(', ') : typeof value === 'object' && value !== null ? modelWords(value as Record<string, unknown>) : field === 'model' && typeof value === 'string' ? modelName(value) : str(value);

    const word = VALUE_KEYS[field]?.[text];

    return word === undefined ? text || '—' : t(word);
  };

  return t('history.fieldChanged.event', { field: t(FIELD_KEYS[field]), from: value(before), to: value(after) });
}

/** A change to the open issues blocking the ticket, or nothing when it has none before or after. */
function blockerLines(before: unknown, after: unknown): string[] {
  const refs = (value: unknown) => (Array.isArray(value) ? value.map((blocker: { ref?: unknown }) => String(blocker.ref)) : []);
  const now = refs(after);

  if (now.length > 0) {
    return [t('history.blockers.event', { count: now.length, tickets: now.join(', ') })];
  }

  return refs(before).length > 0 ? [t('history.noBlockers.event')] : [];
}
