import type { AssignmentEvent, WorktreeFoundEvent } from '@volant/domain/transitions/assignment';
import { applyPick, applyPoll, applyRetriagePool, applyWorktreeFound } from '../transitions/assignmentStore.js';
import type { StartKind } from '@volant/domain/harnesses/detection';
import { applyChildStart, permissionStartRefusal, scheduleStarts, sessionNewPlace, startSession } from '../transitions/startsStore.js';
import type { StartSession, StartEvent } from '@volant/domain/transitions/sessionStart';
import type { StartConfig } from '../transitions/startsStore.js';
import { SETUP_AT_LIMIT } from '@volant/domain/transitions/limit';
import { applyRunSchedule, applySchedules } from '../transitions/scheduleStore.js';
import type { RunScheduleEvent } from '@volant/domain/transitions/schedule';
import type { Harness, Session } from '@volant/domain/model';
import { Refusal } from '@volant/domain/transitions/domain';
import type { Applied, Made } from '@volant/domain/transitions/domain';
import type { ApproveEvent, PromptUnsentEvent } from '@volant/domain/transitions/approval';
import type { HistoryFact } from '@volant/domain/transitions/facts';
import { HOLDER_STOPPED, LIMIT_TIMED_OUT, LIMIT_SKIPPED, SETUP_WITHOUT_WORKTREE } from '@volant/domain/transitions/observation';
import type { FlowView, ObservationEvent } from '@volant/domain/transitions/observation';
import { isStartEvent } from '@volant/domain/transitions/sessionStart';
import { applyDoneChecked, applyLimitsDue, applyModeSwitch, applyModelSwitched, applyObservation, applyStart, applyStop, applyStopResult, settleAfterChildren } from '../transitions/observationStore.js';
import type { ObservationContext } from '../transitions/observationStore.js';
import { SESSION_ENDED_MESSAGE, SESSION_ENDED_WITHOUT_REVIEW, TURN_ENDED_WITHOUT_REVIEW } from '../transitions/statusStore.js';
import { STOPPED } from '@volant/domain/transitions/sessionStop';
import type { StopEvent, StopResultEvent, StopSession } from '@volant/domain/transitions/sessionStop';
import { DONE_STILL_ASSIGNED } from '@volant/domain/transitions/doneCheck';
import type { DoneCheckedEvent } from '@volant/domain/transitions/doneCheck';
import { applyApprove, applyPromptUnsent, settleApprovedPrompt } from '../transitions/approvalStore.js';
import type { OperatorActionEvent } from '@volant/domain/transitions/operatorActions';
import { applyOperatorAction, wakeSnoozes } from '../transitions/operatorActionsStore.js';
import { applyDelete } from '../transitions/deletionStore.js';
import type { DeleteEvent } from '@volant/domain/transitions/deletion';
import type { StopTarget } from '@volant/domain/contract/harness';
import { applySessionReport } from '../reports/reportsStore.js';
import { applyClaim, applyEnvironmentClaim, releaseUnownedClaims } from '../transitions/claimStore.js';
import type { ClaimEvent, EnvironmentClaimEvent } from '../transitions/claimStore.js';
import type { StartTicketEvent } from '@volant/domain/transitions/startTicket';
import { applyStartTicket } from '../transitions/startTicketStore.js';
import type { NoticeAnswer } from '@volant/shared/routes/linkRoutes';
import type { ConversationTitleEvent, NewSessionEvent } from '@volant/domain/transitions/adhoc';
import { applyConversationTitle, applyNewSession } from '../transitions/adhocStore.js';
import type { Store } from '../db/store.js';
import { autoStartOf, manages, soleProject, sourceProject } from '@volant/domain/settings/settings';
import { NO_TASK_PLAYBOOKS, NOTHING_NEW } from '@volant/domain/transitions/triage';
import type { TriageAction, TriageEvent } from '@volant/domain/transitions/triage';
import { applyTriageEnd, scheduleTriages } from '../transitions/triageStore.js';
import { redactCredentials } from '@volant/domain/reports/credential';
import { alwaysLogged, eventRecord, factOf, recordFact, recordRequest, requestFact } from './eventLog.js';
import { applyChangeStart, applyItemSession, applyMarkDone, applyPickSession, applyReopen, applyRetry, applyStart as applyStartCommand } from '../transitions/workItemCommandsStore.js';
import type { WorkItemCommandEvent } from '@volant/domain/transitions/workItemCommands';
import type { ChildStartEvent, ChildrenSettledEvent, SessionMessagedEvent } from '@volant/domain/transitions/sessionCommands';

export const MESSAGES = {
  stopped: STOPPED,
  setupWithoutWorktree: SETUP_WITHOUT_WORKTREE,
  setupAtLimit: SETUP_AT_LIMIT,
  limitSkipped: LIMIT_SKIPPED,
  limitTimedOut: LIMIT_TIMED_OUT,
  sessionEnded: SESSION_ENDED_MESSAGE,
  turnEndedWithoutReview: TURN_ENDED_WITHOUT_REVIEW,
  sessionEndedWithoutReview: SESSION_ENDED_WITHOUT_REVIEW,
  noTaskPlaybooks: NO_TASK_PLAYBOOKS,
  doneStillAssigned: DONE_STILL_ASSIGNED,
  nothingNew: NOTHING_NEW,
  holderStopped: HOLDER_STOPPED,
} as const;

/** A report tool's input with its kind, as the server parsed and checked it (reports.ts). */
export type ReportInput = { kind: string } & Record<string, unknown>;

export type FlowEvent =
  | AssignmentEvent
  | ClaimEvent
  | EnvironmentClaimEvent
  | { type: 'poll-failed'; source: string; error: string }
  | TriageEvent
  | StartEvent
  | ObservationEvent
  | { type: 'release-canceled'; sessionId: string }
  /** A report tool's input, by its kind (reports.ts). */
  | { type: 'report'; sessionId: string; report: ReportInput }
  | DoneCheckedEvent
  | StopResultEvent
  | WorktreeFoundEvent
  | (NewSessionEvent & { attachPrompt?: (workItemId: number) => string })
  | ConversationTitleEvent
  | RunScheduleEvent
  | WorkItemCommandEvent
  | ChildStartEvent
  | SessionMessagedEvent
  | ChildrenSettledEvent
  | DeleteEvent
  | ApproveEvent
  | PromptUnsentEvent
  | StopEvent
  | OperatorActionEvent
  | StartTicketEvent
  | { type: 'tick' };

/** Approve's prompt, stored as the operator's next message to the session that reported the review, which the server then types. */
export type SendPrompt = { type: 'send-prompt'; workItemId: number; sessionId: string; messageId: string };

export type FlowAction = TriageAction | StartSession | StopSession | SendPrompt;

export interface FlowContext extends StartConfig {
  now: number;
  /** This environment's ID, which decides whether it manages the project (`manages`); left out, it manages it. */
  environment?: string;
  /**
   * Why a start of `kind` (manual unless named) in `harness` is refused: one that is not registered, or whose status that kind of start does
   * not take, such as Not found; null when it may start.
   */
  harnessRefusal(harness: Harness, kind?: StartKind): string | null;
  /** How the session's harness holds it and what the session waits on (HarnessKind.view). */
  view(session: Session): FlowView;
  /** What stops `session`, from its harness (HarnessKind.stopTarget); null for none or an unknown harness. */
  stopTarget(session: Session): StopTarget | null;
  /** Why the session takes no message from the page, from its harness's view; null when it takes one. */
  refusesMessages?(session: Session): string | null;
  /** Why the session takes no approved prompt now: `refusesMessages`, its conversation's adapter, and for an ended session its harness's resume; null when it takes one. */
  refusesPrompt?(session: Session): string | null;
  /** Whether the session's conversation holds a question card no message has answered yet; none without it. */
  questionCard?(sessionId: string): boolean;
  /** Whether the server is resuming the ended session now, so Stop ends what the resume starts; none without it. */
  resuming?(sessionId: string): boolean;
  /** Whether the resume guard last found processes the ended session's last run left, which Stop ends; none without it. */
  guarded?(sessionId: string): boolean;
}

export interface FlowResult {
  actions: FlowAction[];
  /** Why an operator action or report was refused, or null. */
  refused: string | null;
  /** What the event made: the work item of a prompt, New session or Run now, or the session New session in this work item… started. */
  made?: Made;
  /** What another environment's notice did. */
  notice?: NoticeAnswer;
}

/** Decides what one event changes and which actions the server runs. Call it inside one store transaction. */
export function handle(store: Store, given: FlowEvent, context: FlowContext): FlowResult {
  const flow = new Flow(store, context);
  // A session's event can carry text from outside, such as a failed start's output or a report's fields, which never keeps a report credential.
  const text = 'sessionId' in given ? JSON.stringify(given) : '';
  const event = text.includes('vsc_') ? (JSON.parse(redactCredentials(text)) as FlowEvent) : given;

  try {
    store.beginEvent({ at: context.now, type: 'wake', actor: 'server', ticketId: null, workItemId: null, sessionId: null, triageId: null });
    wakeSnoozes(store.work, context.now);

    if (store.eventLogged()) {
      store.recordFact({ type: 'snooze-ended' });
    }

    // The server ticks every minute, so a schedule's run starts within a minute of its time; only a project's managing environment runs its schedules.
    if (event.type === 'tick') {
      applySchedules(store, { schedules: context.settings.schedules, repos: context.settings.repos, playbooks: context.playbooks, autoStart: (project) => autoStartOf(context.settings, project), manages: (project) => managesProject(context, project) }, context.now);
    }

    const record = eventRecord(store, event, context.now);
    const known = factOf(store, event);

    store.beginEvent(record, { logWithoutChanges: alwaysLogged(event) && record.ticketId !== null });

    try {
      flow.apply(event);
    } catch (error) {
      if (error instanceof Refusal) {
        store.refuseEvent(error.message);
        recordRequest(store, known ?? requestFact(event));
        return { actions: [], refused: error.message };
      }

      throw error;
    }

    promoteCredentials(store, event);
    settleApprovedPrompts(store, event);
    releaseUnownedClaims(store, context.now, (project) => managesProject(context, project));
    scheduleTriages(store, { playbooks: context.playbooks, sources: context.settings.sources, triage: context.settings.triage, manages: (project) => managesProject(context, project) }, flow.actions, context.now);
    scheduleStarts(store, flow.writes);

    // The managing environment remembers that it worked a ticket last once a session of it started, so a later return defaults here and starts by itself.
    if (context.environment !== undefined && event.type === 'session-started') {
      const session = store.sessions.session(event.sessionId);
      const item = session === null ? null : store.work.workItem(session.workItemId);
      const ticket = item === null ? null : store.work.ticket(item.ticketId);

      if (ticket !== null && managesProject(context, ticket.project)) store.link.setTicketWork(ticket.id, context.environment, context.now);
    }

    // A transition that writes through the store, such as a poll's claim release, records its fact itself.
    const fact = known ?? flow.fact ?? (store.factRecorded() ? null : recordFact(event));

    // An event that changed nothing and is not always logged has no entry to word.
    if (fact !== null && store.eventLogged()) {
      store.recordFact(fact);
    }

    return { actions: flow.actions, refused: null, ...(flow.made === null ? {} : { made: flow.made }), ...(flow.notice === null ? {} : { notice: flow.notice }) };
  } finally {
    store.endEvent();
  }
}

/** Sends each event to its area's transition, collecting the actions the areas ask for, what the event made and a fact known once applied. */
class Flow {
  readonly actions: FlowAction[] = [];
  /** The History fact of a transition whose fact is known only once applied, such as what a marker changed. */
  fact: HistoryFact | null = null;
  /** What the event made, for the command that sent it. */
  made: Made | null = null;
  /** What another environment's notice did, for the route that received it. */
  notice: NoticeAnswer | null = null;
  /** What the areas' writes read besides the store, adding the actions they ask for to this event's. */
  readonly writes: ObservationContext;

  constructor(
    private readonly store: Store,
    private readonly context: FlowContext,
  ) {
    // Each port is called on `context`, so a context whose ports are methods keeps its `this`.
    this.writes = {
      now: context.now,
      harnessWaits: context.harnessWaits,
      settings: context.settings,
      playbooks: context.playbooks,
      report: context.report,
      reports: context.reports,
      newSessionId: () => context.newSessionId(),
      prepare: (harness, mode) => context.prepare(harness, mode),
      modes: (harness) => context.modes(harness),
      harnessSettings: (harness) => context.harnessSettings(harness),
      modelList: (harness) => context.modelList(harness),
      isFolder: (path) => context.isFolder(path),
      stopTarget: (session) => context.stopTarget(session),
      view: (session) => context.view(session),
      questionCard: (sessionId) => context.questionCard?.(sessionId) === true,
      actions: this.actions,
    };
  }

  apply(event: FlowEvent): void {
    const { store, context, writes } = this;
    const now = context.now;
    // The project the event acts in, where it names one: its source's, its schedule's or its pool ticket's.
    const project = eventProject(store, context, event);
    const manages = managesProject(context, project);

    // Schedules and the pool are the managing environment's alone (multi-environment.md § Managing a project).
    if (!manages && (event.type === 'run-schedule' || event.type === 'pick' || event.type === 'retriage-pool')) {
      const name = context.settings.projects[project ?? '']?.name ?? project;

      throw new Refusal(event.type === 'run-schedule' ? `Run schedules of ${name} in the environment that manages it; this one does not.` : `Work the pool of ${name} in the environment that manages it; this one does not.`);
    }

    switch (event.type) {
      case 'run-schedule':
        return this.applied(applyRunSchedule(store, { schedules: context.settings.schedules, repos: context.settings.repos, playbooks: context.playbooks }, event, now));
      case 'poll':
        return applyPoll(store, event, writes, sourceProject(context.settings, event.source), manages);
      case 'claim':
        return refuseWith(applyClaim(store, event, now, sourceProject(context.settings, event.source), manages));
      case 'environment-claim': {
        const { answer, fact } = applyEnvironmentClaim(store, event, now, sourceProject(context.settings, event.source));

        this.notice = answer;
        this.fact = fact;
        return;
      }
      case 'poll-failed':
        return;
      case 'start-ticket': {
        if (manages) throw new Refusal(`This environment manages ${context.settings.projects[event.project]?.name ?? event.project}, so Start runs the ticket in it, not through Start in another environment.`);
        // A chosen harness that cannot run here refuses the start, as a local Start's does; an inherited one queues and waits.
        const refusal = event.choice?.harness === undefined ? null : context.harnessRefusal(event.choice.harness);
        if (refusal !== null) throw new Refusal(refusal);
        const started = applyStartTicket(store, event, now, context.playbooks);
        if ('refused' in started) throw new Refusal(started.refused);
        this.made = started.made;
        return;
      }
      case 'tick':
        return applyLimitsDue(store, writes, now);
      case 'triage-succeeded':
      case 'triage-failed':
      case 'triage-canceled':
        return applyTriageEnd(store, { playbooks: context.playbooks, sources: context.settings.sources, autoStart: (project) => autoStartOf(context.settings, project), manages: (project) => managesProject(context, project), heldFor: (ticketId) => heldFor(store, context, ticketId) }, event, now);
      case 'session-started':
      case 'session-start-pending':
      case 'session-start-unconfirmed':
      case 'session-start-failed':
      case 'roster':
      case 'state-observed':
      case 'limit-found':
      case 'limit-attempt':
      case 'limit-skipped':
      case 'session-ended':
      case 'idle-release':
      case 'resuming':
      case 'resumed':
        return this.observation(event);
      case 'mode-switch': {
        const result = applyModeSwitch(store, writes, event, now);

        if ('refused' in result) throw new Refusal(result.refused);
        this.fact = result.fact;
        return;
      }
      case 'model-switched':
        this.fact = applyModelSwitched(store, writes, event).fact;
        return;
      case 'report': {
        const session = store.sessions.session(event.sessionId);
        if (session === null) throw new Refusal(`Unknown session ${event.sessionId}.`);
        return refuseWith(applySessionReport(store, { playbooks: context.playbooks }, context.reports, session, event.report, writes));
      }
      case 'done-checked':
        return applyDoneChecked(store, writes, event);
      case 'stop-succeeded':
      case 'stop-failed':
        return refuseWith(applyStopResult(store, writes, event, now));
      case 'release-canceled':
        if (store.sessions.session(event.sessionId) !== null) store.sessions.updateSession(event.sessionId, { releasing: false });
        return;
      case 'worktree-found':
        return applyWorktreeFound(store.work, event, now);
      case 'new-session': {
        const harness = event.harness ?? context.settings.models.default.harness;
        // A session's `session new` makes its work item in its own work item's project and folders, in a Ready harness.
        const place = event.by === undefined ? null : sessionNewPlace(store, { ...writes, harnessRefusal: (one, kind) => context.harnessRefusal(one, kind) }, event.by, event.repoRoot, harness);

        if (place !== null && 'refused' in place) {
          throw new Refusal(place.refused);
        }

        this.applied(applyNewSession(store, event, place?.project ?? event.project ?? soleProject(context.settings.projects) ?? '', context.harnessRefusal(harness) ?? permissionStartRefusal(writes, harness, event.permissionMode), now));
        const item = this.made!.workItemId;

        if (event.attachPrompt !== undefined) store.work.updateWorkItem(item, { taskPrompt: event.attachPrompt(item) });
        const sessionId = startSession(store, writes, store.work.workItem(item)!);

        if (sessionId !== null) this.made = { workItemId: item, sessionId };
        return;
      }
      case 'item-session':
        return this.applied(
          applyItemSession(
            store,
            {
              ...writes,
              harnessRefusal: (harness, kind) => context.harnessRefusal(harness, kind),
              stop: (stop) => applyStop(store, writes, stop, { resuming: (sessionId) => context.resuming?.(sessionId) === true, guarded: (sessionId) => context.guarded?.(sessionId) === true }),
            },
            event,
          ),
        );
      case 'child-start':
        return this.applied(applyChildStart(store, { ...writes, harnessRefusal: (harness, kind) => context.harnessRefusal(harness, kind) }, event));
      case 'session-messaged':
        return;
      case 'children-settled':
        return settleAfterChildren(store, writes, event.workItemId);
      case 'pick-session':
        return this.applied(applyPickSession(store, { ...writes, refusesMessages: (session) => context.refusesMessages?.(session) ?? null }, event));
      case 'conversation-title':
        return applyConversationTitle(store.work, store.sessions, (sessionId) => store.conversations.answered(sessionId), event);
      case 'start':
        return refuseWith(event.choice?.harness === undefined ? applyStartCommand(store, writes, event) : (context.harnessRefusal(event.choice.harness) ?? applyStartCommand(store, writes, event)));
      case 'change-start': {
        // A chosen harness passes the manual start's rule, as Start's does.
        const refused = event.choice?.harness === undefined ? null : context.harnessRefusal(event.choice.harness);

        if (refused !== null) throw new Refusal(refused);
        return this.applied(applyChangeStart(store, writes, event));
      }
      case 'approve':
        return refuseWith(
          applyApprove(
            store,
            store,
            {
              ...writes,
              playbooks: context.playbooks,
              refusesPrompt: (session) => (context.refusesPrompt === undefined ? (context.refusesMessages?.(session) ?? null) : context.refusesPrompt(session)),
              send: (message) => this.actions.push({ type: 'send-prompt', ...message }),
            },
            event,
          ),
        );
      case 'prompt-unsent':
        return applyPromptUnsent(store, store, event);
      case 'mark-done':
        return refuseWith(applyMarkDone(store, writes, event));
      case 'reopen':
        return refuseWith(applyReopen(store, writes, event));
      case 'retry':
        return refuseWith(applyRetry(store, { ...writes, harnessRefusal: (harness) => context.harnessRefusal(harness) }, event));
      case 'stop':
        return refuseWith(applyStop(store, writes, event, { resuming: (sessionId) => context.resuming?.(sessionId) === true, guarded: (sessionId) => context.guarded?.(sessionId) === true }));
      case 'delete': {
        const deleted = applyDelete(store, store, (session) => context.stopTarget(session), event);
        if ('refused' in deleted) throw new Refusal(deleted.refused);
        for (const target of deleted.stops) this.actions.push({ type: 'stop-session', ...target, reason: 'operator' });
        return;
      }
      case 'pick':
        return refuseWith((event.choice?.harness === undefined ? null : context.harnessRefusal(event.choice.harness)) ?? applyPick(store, event, now, context.playbooks));
      case 'retriage-pool':
        return refuseWith(applyRetriagePool(store, event));
      case 'snooze':
      case 'comment':
      case 'customize':
      case 'restore':
        return refuseWith(applyOperatorAction(store.work, store, event, now));
    }
  }

  /** Records what a transition made and its fact, or refuses the event. */
  private applied(result: Applied<HistoryFact>): void {
    if ('refused' in result) {
      throw new Refusal(result.refused);
    }

    this.made = result.made;
    this.fact = result.fact;
  }

  /** A session observation or start, with the History fact of what it changed. */
  private observation(event: ObservationEvent | StartEvent): void {
    const result = isStartEvent(event) ? applyStart(this.store, this.writes, event, this.context.now) : applyObservation(this.store, this.writes, event, this.context.now);

    if ('refused' in result) {
      throw new Refusal(result.refused);
    }

    this.fact = result.fact ?? this.fact;
  }
}

/**
 * Makes current, in the event's transaction, the pending report credential of each session whose launch the event confirmed: a start, a confirmed
 * resume, a switch's or restart's last step, and a roster read that finds a process running under a launch only a deadline held it under.
 */
function promoteCredentials(store: Store, event: FlowEvent): void {
  const confirmed =
    event.type === 'roster' ? event.sessions.map((entry) => entry.sessionId)
    : event.type === 'session-started' || (event.type === 'resumed' && event.confirmed !== false) || (event.type === 'mode-switch' && event.step.step === 'done') ? [event.sessionId]
    : [];

  for (const sessionId of confirmed) {
    const session = store.sessions.session(sessionId);

    if (session?.launchId != null && session.state !== 'ended' && session.state !== 'starting') {
      store.credentials.promote(sessionId, session.launchId, event.type === 'roster');
    }
  }
}

/** Records an approved prompt whose session the event observed taking it (`settleApprovedPrompt`), which keeps Approve held. */
function settleApprovedPrompts(store: Store, event: FlowEvent): void {
  const sessionIds = event.type === 'roster' ? event.sessions.map((entry) => entry.sessionId) : 'sessionId' in event && typeof event.sessionId === 'string' ? [event.sessionId] : [];

  for (const sessionId of sessionIds) {
    const session = store.sessions.session(sessionId);

    if (session !== null) settleApprovedPrompt(store, session.workItemId);
  }
}

/** The project `event` acts in: a poll's or claim's source's, a schedule run's schedule's, a pool ticket's, a start's own; null for another event. */
function eventProject(store: Pick<Store, 'work'>, context: Pick<FlowContext, 'settings'>, event: FlowEvent): string | null {
  switch (event.type) {
    case 'poll':
    case 'claim':
    case 'environment-claim':
      return sourceProject(context.settings, event.source);
    case 'run-schedule':
      return context.settings.schedules[event.name]?.project ?? null;
    case 'pick':
    case 'retriage-pool':
      return store.work.ticket(event.ticketId)?.project ?? null;
    case 'start-ticket':
      return event.project;
    default:
      return null;
  }
}

/** Whether this environment manages `project`, a ticket's; a context without its ID manages every project. */
function managesProject(context: Pick<FlowContext, 'environment' | 'settings'>, project: string | null): boolean {
  return context.environment === undefined || manages(context.settings.projects, project, context.environment);
}

/**
 * The environment a ticket was last worked in, by its paired machine's name, when that is another environment; null when it is this one or
 * unknown. It holds an automatic start (multi-environment.md § Where a work item runs).
 */
function heldFor(store: Store, context: Pick<FlowContext, 'environment'>, ticketId: number): string | null {
  const own = context.environment;
  const worked = own === undefined ? null : store.link.ticketWork(ticketId);

  if (own === undefined || worked === null || worked === own) {
    return null;
  }

  return store.link.pair(own, worked)?.machine ?? `environment ${worked}`;
}

/** Refuses the event with a transition's refusal, if it has one. */
function refuseWith(refused: string | null): void {
  if (refused !== null) {
    throw new Refusal(refused);
  }
}
