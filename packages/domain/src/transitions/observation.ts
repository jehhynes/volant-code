import { reviewError } from './approval.js';
import { awaitsRecheck, QUESTION_CARD, waitsOnCard, openReview, usedReview } from '../list/group.js';
import type { Approval, DoneCheck, LimitReading, Session, SessionState, WorkItem } from '../model.js';
import type { IdentityChange, LiveState, ObservedSession, HarnessEvent, HarnessSessionView, SwitchStep } from '../contract/harness.js';
import type { ModelSwitch } from '../contract/conversation.js';
import type { StatusPatch } from './domain.js';
import { backoff, limitFor, SETUP_AT_LIMIT, waitsOnLimit } from './limit.js';
import { turnFailed } from '../sentence.js';
import type { SessionFact, SessionObservation } from './sessionHistory.js';

/**
 * Session observations: what a harness observed of its sessions, and the usage limits their turns ended
 * at. Each harness translates its own signals into these events; each transition takes the records it declares and returns the steps its store
 * module writes, in order.
 */

export type ObservationEvent =
  | HarnessEvent
  /**
   * A read of a harness's sessions: a listed session is alive, an unlisted one has ended. `checked` lists the sessions the read looked
   * for, so a session whose start completed during the read is not ended; all when absent.
   */
  | { type: 'roster'; sessions: ObservedSession[]; checked?: string[]; identities?: IdentityChange[] }
  /** The server typed the continue text into a session waiting on its limit, or could not, with why. */
  | { type: 'limit-attempt'; sessionId: string; error: string | null }
  /** The server did not continue a session waiting on its limit, because the operator acted in its terminal since. */
  | { type: 'limit-skipped'; sessionId: string; reason: string }
  /** A step of a switch of the session's mode, as its harness reports it (`HarnessKind.switchMode`). */
  | { type: 'mode-switch'; sessionId: string; step: SwitchStep }
  /** The session's harness took a switch of its model, effort or speed under `launchId` (`ConversationPorts.modelSwitched`). */
  | { type: 'model-switched'; sessionId: string; launchId: string | null; to: ModelSwitch; resolved: string | null };

/**
 * A switch its harness took, written on the session as its model choice now (`requested`, `launched`, `effort`, `speed`, each only when
 * switched), which every resume and fresh start reads, with its History fact; nothing for a session gone or running under another launch.
 */
export function modelSwitched(session: Session | null, event: Extract<ObservationEvent, { type: 'model-switched' }>): { steps: SessionStep[]; fact: SessionFact | null } {
  if (session === null || (session.launchId ?? null) !== event.launchId) {
    return { steps: [], fact: null };
  }

  const { to } = event;
  const patch = {
    ...(to.model === undefined ? {} : { requested: to.model.requested, launched: to.model.id }),
    ...(to.effort === undefined ? {} : { effort: to.effort }),
    ...(to.speed === undefined ? {} : { speed: to.speed }),
  };

  return {
    steps: [{ type: 'session', sessionId: session.id, patch }],
    fact: { type: 'model-switched', ...(to.model === undefined ? {} : { model: event.resolved ?? to.model.id }), ...(to.effort === undefined ? {} : { effort: to.effort }), ...(to.speed === undefined ? {} : { speed: to.speed }) },
  };
}

/** Whether an observation read from `launchId` is about the launch the session runs under now; one without a launch is. */
export function ofLaunch(session: Pick<Session, 'launchId'>, launchId: string | undefined): boolean {
  return launchId === undefined || (session.launchId ?? null) === launchId;
}

/**
 * Why a switch step no longer applies, or null: the session must still run under the step's expected launch with the record the harness built
 * the step on, so a step of a switch that recovery or another operation moved on changes nothing (G-S).
 */
export function switchStale(session: Session | null, step: SwitchStep): string | null {
  if (session === null) {
    return 'The session is gone.';
  }

  if ((session.launchId ?? null) !== step.expectedLaunch) {
    return 'The session runs under another launch now.';
  }

  return JSON.stringify(session.harnessRecord ?? null) === JSON.stringify(step.previousRecord) ? null : 'The session changed during the switch.';
}

/**
 * A switch step's writes, once `switchStale` allowed it: each stores the harness's record; `done` also moves the session to its new launch,
 * with a usage-limit wait rebound to it so the server's continue reaches the new process, and drops the old process's tree.
 */
export function switchStepped(session: Session, step: SwitchStep, now: number): SessionStep[] {
  if (step.step !== 'done') {
    return [{ type: 'session', sessionId: session.id, patch: { harnessRecord: step.harnessRecord } }];
  }

  const limit = session.rateLimit != null && session.rateLimit.launchId === step.expectedLaunch ? { rateLimit: { ...session.rateLimit, launchId: step.launchId } } : {};
  // A new leg that waits on a prompt before it starts shows that wait until a read of its sessions sees it start, as a start does.
  const waits = step.startPrompt === undefined ? {} : { state: 'waiting' as const, stateDetail: step.startPrompt, stateAt: now };

  return [{ type: 'session', sessionId: session.id, patch: { harnessRecord: step.harnessRecord, launchId: step.launchId, lastTree: null, ...(step.permissionMode === undefined ? {} : { permissionMode: step.permissionMode }), ...limit, ...waits } }];
}

/** What the flow reads of a session's harness view: what the session waits on. */
export type FlowView = Pick<HarnessSessionView, 'waitsOn'>;

export const TURN_ENDED: readonly SessionState[] = ['idle', 'failed'];

export const SETUP_WITHOUT_WORKTREE = 'Setup ended without a worktree.';
export const HOLDER_STOPPED = 'The terminal holder stopped.';

/** Whether a session ended at its start, refused before its first message was taken, rather than after it ran (`sessionStartFailed`). */
export function startFailed(session: Pick<Session, 'outcome' | 'outcomeDetail'>): boolean {
  return session.outcome === 'failed' && session.outcomeDetail !== HOLDER_STOPPED;
}

/**
 * The work item's initial session, the only one that renames a session work item that has a name: its first task session, in the order they
 * were added, that did not fail at its start, so a retried start is the initial session; one that failed after it replied still is. A later
 * task session names the work item only while that session is current and the work item has no name (`conversationTitle`). `replied` says whether a session stored a reply. Undefined
 * before one was added.
 */
export function namingSession<S extends Pick<Session, 'id' | 'kind' | 'startedAt' | 'currents' | 'outcome' | 'outcomeDetail'>>(sessions: readonly S[], replied: (sessionId: string) => boolean): S | undefined {
  // A task session's first entry in `currents` is the time it was added, which rises with each session the work item adds.
  const added = (one: S): number => one.currents?.[0] ?? one.startedAt;

  return sessions
    .filter((one) => one.kind === 'task' && !(startFailed(one) && !replied(one.id)))
    .reduce<S | undefined>((first, one) => (first === undefined || added(one) < added(first) ? one : first), undefined);
}
export const LIMIT_SKIPPED = 'You typed in the session during its usage-limit wait, so Volant Code did not continue it.';
export const LIMIT_TIMED_OUT = 'The usage-limit wait timed out: attempts to continue the session did not start a turn.';

/** A step of the work item a session observation settles, which the flow's status writes apply. */
export type WorkStep =
  | { type: 'status'; patch: StatusPatch; approval?: 'pending' }
  /** Done, because its ticket left the operator. */
  | { type: 'done' }
  /** Done by its session's report, once a second read of the ticket no longer lists it. */
  | { type: 'reported-done' }
  /** A run that ended without a report. */
  | { type: 'end-run'; session: Session }
  /** A setup session's end with its worktree: the task follows. */
  | { type: 'finish-setup'; session: Session }
  /** Fields of the work item other than its status, such as the warning a start shows. */
  | { type: 'patch'; patch: Partial<Omit<WorkItem, 'id'>> };

/** What a session observation writes, in order. */
export type SessionStep =
  | { type: 'session'; sessionId: string; patch: Partial<Omit<Session, 'id'>> }
  /** The end rule of a held session whose turn ended. */
  | { type: 'end-held'; session: Session }
  /** `now`: without waiting for the idle limit. */
  | { type: 'release'; session: Session; now?: true }
  | { type: 'end-done-check'; sessionId: string }
  /** The session's process is gone: decide setup, or settle a task that never reported. */
  | { type: 'ended'; session: Session }
  /** The operator's stop of a session whose process may still run. */
  | { type: 'stop'; session: Session }
  | { type: 'work'; item: WorkItem; step: WorkStep };

/** What a session observation writes, and what it changed for History. */
export interface SessionChanges {
  steps: SessionStep[];
  observations: SessionObservation[];
}

const NONE: SessionChanges = { steps: [], observations: [] };

export const status = (item: WorkItem, patch: StatusPatch, approval?: 'pending'): SessionStep => ({ type: 'work', item, step: { type: 'status', patch, ...(approval === undefined ? {} : { approval }) } });
export const block = (item: WorkItem, cause: string): SessionStep => status(item, { status: 'blocked', error: cause });
export const restoreApproval = (item: WorkItem, cause: string | null): SessionStep => status(item, { status: 'in-review', error: reviewError(item, cause) });

/** A work item a session's end settles; `staysOpen`: a successful end without a report leaves it running, as a session work item (`isSession`), or, once Approve used its review, while its agent has work left (`workLeft`). */
export type SettledItem = WorkItem & { staysOpen: boolean };

/** A session observed in a state, with the records its turn's end or start decides. */
export interface StateRecords {
  session: Session;
  /** What the session waits on, as its harness reads it. */
  waitsOn: HarnessSessionView['waitsOn'];
  /** The session's work item when the session is its latest and it is not done. */
  item: SettledItem | null;
  approval: Pick<Approval, 'state' | 'sending' | 'approved'> | null;
  doneCheck: DoneCheck | null;
  /** The work item's ticket has a worktree. */
  worktree: boolean;
  /** Whether the session's conversation holds a question card no message has answered yet, read only when the turn end needs it. */
  questionCard(): boolean;
  /**
   * For a child session, its work item's current session, whose turn end its own may settle; else null. A child's `item` is its work item while
   * it is not done.
   */
  parent?: Session | null;
  /**
   * Whether the work item's settlement waits on its children: a child other than the session is active (`activeChild`), or a result for the
   * parent is open or waits for delivery. Read only when a turn end would settle the work item.
   */
  deferred?(): boolean;
}

/**
 * Whether a turn of this held task session that ends now would leave a question card unanswered and would otherwise settle its running work item
 * as finished or blocked, or open for a session work item. An unassigned ticket, a pending approval and a report decide as before.
 */
function asksInCard({ session, item, approval, questionCard }: StateRecords): boolean {
  return session.kind === 'task' && session.outcome === null && item !== null && item.status === 'running' && item.unassignedAt === null && approval?.state !== 'pending' && questionCard();
}

/**
 * A live session's new state, from its harness's fast signal or a read of its sessions: the session's turn and the work item it settles. A turn that
 * ends at a limit keeps it until a turn ends without one; a new turn keeps it, so a limit hit again counts the attempts.
 */
export function observeState(records: StateRecords, state: LiveState, given: string | null, limit: LimitReading | null, now: number, started = false): SessionChanges {
  const { session, item, approval } = records;
  // A turn that ends asking lettered questions no message has answered waits on the operator's answer, not finished or blocked.
  const detail = state === 'idle' && given === null && asksInCard(records) ? QUESTION_CARD : given;

  if (session.state === state && session.stateDetail === detail) {
    return NONE;
  }

  // A child idle on a question card stored before children asked their parent: the same turn end, which still settles, so its time, which
  // bounds its result, stays.
  const stateAt = session.kind === 'child' && session.state === state && session.stateDetail === QUESTION_CARD ? session.stateAt : now;

  const reopened = session.outcome === 'opened' ? { outcome: null, outcomeDetail: null } : {};
  // Only the harness's limit reading says a turn stopped at a limit; the state's detail is display text.
  const reading = TURN_ENDED.includes(state) ? limit : undefined;
  const limited = reading === undefined ? {} : { rateLimit: reading === null ? null : limitFor(reading, session.rateLimit, session.launchId ?? null, now) };
  // A prompt shown before the session started, as after a switch of its mode, is no turn: a turn after it begins as one after a turn end.
  const prompted = records.waitsOn === 'start-prompt';
  // A new turn after the last one ended, as one the operator typed in the session's terminal.
  const resumed = (state === 'running' || state === 'waiting') && (session.state === 'ended' || TURN_ENDED.includes(session.state) || prompted);
  const observations: SessionObservation[] = [{ sessionId: session.id, workItemId: session.workItemId, state: [session.state, state], ...(session.stateDetail === detail ? {} : { detail: [session.stateDetail, detail] }) }];

  // Idle at the start after such a prompt ends no turn, so it settles nothing and keeps a usage-limit wait; a turn's own end after it does.
  if (prompted && started && state === 'idle') {
    return { steps: [{ type: 'session', sessionId: session.id, patch: { state, stateAt: now, stateDetail: detail, endedAt: null } }], observations };
  }
  // stateAt must stay the `now` the work item steps below are applied at: limitFound tells a status this turn end wrote by statusAt === stateAt.
  // Only a child's stale card keeps its earlier time.
  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { state, stateAt, stateDetail: detail, endedAt: null, ...(resumed ? { turnAt: now } : {}), ...reopened, ...limited } }];
  const current: Session = { ...session, state, stateDetail: detail, ...reopened, ...limited };
  const atLimit = waitsOnLimit(current);

  // A turn's end decides whether the session is still needed. Its harness's release decides when it ends, and whether a new turn
  // cancels it: a held Claude session's waits until it is idle past the limit again, and a Codex thread's is refused while a turn runs. Only
  // the latest session of an open work item waits on its limit; the end rule ends a replaced one's wait.
  if (TURN_ENDED.includes(state) && (!atLimit || item === null)) {
    steps.push({ type: 'end-held', session: current });
  }

  if (item !== null && current.kind === 'setup') {
    // A setup session stopped at a limit continues after the reset, so its turn end decides nothing.
    if (!atLimit) {
      steps.push(...setupState(records, current, state, resumed));
    }

    return { steps, observations };
  }

  // A child the operator gave a new turn after its work item settled makes it In progress again, as its parent's would; a work item blocked with
  // why, as by its parent's failure or a stop, or waiting on an approval stays so.
  if (item !== null && current.kind === 'child' && resumed && (item.status === 'finished' || (item.status === 'blocked' && item.error === null))) {
    steps.push(status(item, { status: 'running', error: null }));

    return { steps, observations };
  }

  if (item !== null && current.kind === 'child' && TURN_ENDED.includes(state)) {
    steps.push(...childrenSettled({ item, parent: records.parent ?? null, approval, deferred: records.deferred?.() !== false }));

    return { steps, observations };
  }

  if (item === null || current.kind !== 'task') {
    return { steps, observations };
  }

  // Resumed before the recheck of its done report, so that report no longer ends the work item.
  if (resumed && awaitsRecheck(item, current, records.doneCheck)) {
    steps.push({ type: 'session', sessionId: session.id, patch: { outcome: null, outcomeDetail: null } }, { type: 'end-done-check', sessionId: session.id });
  }

  const reopensApproval = openReview(item, approval);

  // A session stopped at a limit continues after the reset, so its turn end leaves its work item running.
  if (TURN_ENDED.includes(state) && current.outcome === null && item.status === 'running' && !atLimit) {
    const cause = state === 'failed' ? turnFailed(detail) : null;

    // A turn that asked in a question card leaves the work item running, waiting on the answer.
    if (cause === null && detail === QUESTION_CARD) {
      return { steps, observations };
    }

    if (item.unassignedAt !== null) {
      steps.push({ type: 'work', item, step: { type: 'done' } });
    } else if (cause === null && records.deferred?.() === true) {
      // While a child works for it, the parent's successful turn end waits, also to return to a held review: the child's result starts its
      // next turn, or the child's end settles it (childrenSettled).
      return { steps, observations };
    } else if (reopensApproval) {
      steps.push(restoreApproval(item, cause));
    } else if (cause === null) {
      if (item.staysOpen) {
        return { steps, observations };
      }

      steps.push({ type: 'work', item, step: { type: 'end-run', session: current } });
    } else {
      steps.push(block(item, cause));
    }
  } else if (resumed && (item.status === 'blocked' || item.status === 'finished')) {
    steps.push({ type: 'session', sessionId: session.id, patch: { outcome: null, outcomeDetail: null } }, { type: 'end-done-check', sessionId: session.id }, status(item, { status: 'running', error: null }));
  } else if (((state === 'running' && detail === null) || (state === 'waiting' && TURN_ENDED.includes(session.state))) && item.status === 'in-review' && approval !== null) {
    // The operator gave the session more work after its review report; the report waits until the run ends.
    // A turn that ends with background tasks stays `running` with a detail, so the next prompt or tool call still counts. A turn can first be
    // seen waiting on a permission prompt; an ended session's wait may be a prompt before it starts, which is no turn.
    steps.push({ type: 'session', sessionId: session.id, patch: { outcome: null, outcomeDetail: null } }, status(item, { status: 'running', error: null }, 'pending'));
  }

  return { steps, observations };
}

/** What settles a work item once its children have: its current session, its approval, and whether a child or a result still holds it. */
export interface ChildrenRecords {
  item: SettledItem;
  parent: Session | null;
  approval: Pick<Approval, 'state' | 'sending' | 'approved'> | null;
  deferred: boolean;
}

/**
 * The work item settles as its parent's turn end did not, deferred while a child worked: once the parent's turn has ended, or the idle release
 * ended it, with no outcome, no child is active and no result for the parent is open or waiting. A result usually starts a parent turn instead,
 * whose own end settles; this settles after a turn the operator gave the child, a stopped child, or a result that never reached the parent.
 */
export function childrenSettled({ item, parent, approval, deferred }: ChildrenRecords): SessionStep[] {
  if (parent === null || parent.kind !== 'task' || (parent.state !== 'idle' && parent.state !== 'ended') || parent.stateDetail !== null || parent.outcome !== null || waitsOnLimit(parent)) {
    return [];
  }

  if (item.status !== 'running' || item.unassignedAt !== null || deferred) {
    return [];
  }

  if (openReview(item, approval)) {
    return [restoreApproval(item, null)];
  }

  return item.staysOpen ? [] : [{ type: 'work', item, step: { type: 'end-run', session: parent } }];
}

/**
 * A held setup session's turn end decides setup. A resume after setup failed because the process was gone, as at a logout, or blocked, as at a
 * usage limit, retries it; a work item failed at a usage limit before such a stop blocked it is retried the same way.
 */
function setupState({ item, worktree }: StateRecords, session: Session, state: LiveState, resumed: boolean): SessionStep[] {
  const setup = item!;

  if (resumed && ((setup.status === 'failed' && (setup.error === SETUP_WITHOUT_WORKTREE || setup.error === SETUP_AT_LIMIT)) || setup.status === 'blocked')) {
    return [status(setup, { status: 'setup', error: null })];
  }

  if (TURN_ENDED.includes(state) && setup.status === 'setup' && (setup.unassignedAt !== null || worktree)) {
    return [{ type: 'work', item: setup, step: { type: 'finish-setup', session } }];
  }

  return [];
}

/**
 * A state from the harness's fast signal sets the state of a live session only, because a killed process can leave its last signal behind. A
 * session waiting on a prompt before it starts leaves that state only when a read of its sessions lists its process.
 */
export function stateObserved(records: StateRecords, event: Extract<ObservationEvent, { type: 'state-observed' }>, now: number): SessionChanges {
  const { session } = records;

  if (session.state === 'starting' || session.state === 'ended' || records.waitsOn === 'start-prompt') {
    return NONE;
  }

  return observeState(records, event.state, event.detail, event.limit ?? null, now);
}

/** A listed held session's process tree when it changed, which the resume guard checks. */
export function treeChange(session: Session | null, entry: ObservedSession): SessionStep | null {
  if (session === null || entry.tree === undefined || entry.tree.length === 0 || JSON.stringify(session.lastTree ?? null) === JSON.stringify(entry.tree)) {
    return null;
  }

  return { type: 'session', sessionId: session.id, patch: { lastTree: entry.tree } };
}

/**
 * A held session's ID change, by `/clear`, `/branch` or `/resume` in its terminal, is its own process, so it is followed at once and the session's
 * earlier ID is retired. Null when nothing changes.
 */
export function adoptIdentity(session: Session | null, change: IdentityChange): SessionChanges | null {
  // A held process can resume an ID it left, such as `/resume` back to the ID before a `/clear`.
  if (session === null || session.state === 'starting' || session.nativeSessionId === null || session.nativeSessionId === change.nativeSessionId) {
    return null;
  }

  return {
    steps: [{ type: 'session', sessionId: session.id, patch: { nativeSessionId: change.nativeSessionId, shortId: change.shortId, retiredIds: [...session.retiredIds.filter((id) => id !== change.nativeSessionId), session.nativeSessionId] } }],
    observations: session.shortId !== null && session.shortId !== change.shortId ? [{ sessionId: session.id, workItemId: session.workItemId, retired: session.shortId, shortId: change.shortId }] : [],
  };
}

/**
 * A listed session's entry before its state: an ended session found running again under a new launch is held again. Returns the session
 * as its state decides it, or null when its state is not observed.
 */
export function listedSession(session: Session | null, entry: ObservedSession): { steps: SessionStep[]; session: Session } | null {
  if (session === null) {
    return null;
  }

  const steps: SessionStep[] = [];
  let listed = session;

  if (entry.launchId !== undefined && listed.state === 'ended' && (entry.state === 'running' || entry.state === 'waiting')) {
    const patch = { released: false, releasing: false, endedAt: null, launchId: entry.launchId };

    steps.push({ type: 'session', sessionId: listed.id, patch });
    listed = { ...listed, ...patch };
  }

  return listed.state === 'starting' ? null : { steps, session: listed };
}

/** An active session a read of its harness's sessions no longer lists: its process is gone, so a later resume is never released. */
export function unlisted(session: Session, now: number): SessionChanges {
  return {
    steps: [
      { type: 'session', sessionId: session.id, patch: { state: 'ended', stateAt: now, stateDetail: null, endedAt: now, released: true, releasing: false, question: null } },
      { type: 'ended', session: { ...session, state: 'ended' } },
    ],
    observations: [{ sessionId: session.id, workItemId: session.workItemId, state: [session.state, 'ended'], ...(session.stateDetail === null ? {} : { detail: [session.stateDetail, null] }) }],
  };
}

/** A session whose process ended with a cause, with its latest open work item and that item's approval. */
export interface EndRecords {
  session: Session | null;
  item: WorkItem | null;
  approval: Pick<Approval, 'state' | 'sending' | 'approved'> | null;
}

/**
 * The process the server held for the session is gone. Interrupted work blocks its work item with the cause rather than taking the
 * roster's end path, whose `finished` rule would read it as a finished run; a session whose turn had ended leaves its work item as it was. A
 * session the server does not hold ends only through a read of its harness's sessions.
 */
export function sessionEnded({ session, item, approval }: EndRecords, event: Extract<ObservationEvent, { type: 'session-ended' }>, now: number): SessionStep[] {
  if (session === null || session.state === 'ended' || session.state === 'starting') {
    return [];
  }

  const turnEnded = TURN_ENDED.includes(session.state);
  // endedAt must stay the `now` the work item steps below are applied at: limitFound tells a failure this end wrote by statusAt === endedAt.
  const steps: SessionStep[] = [
    {
      type: 'session',
      sessionId: session.id,
      patch: { state: 'ended', stateAt: now, stateDetail: null, endedAt: now, released: true, releasing: false, question: null, ...(turnEnded || session.outcome !== null ? {} : { outcome: 'failed' as const, outcomeDetail: event.cause }) },
    },
  ];

  // A session that reported done ends as its process would, so a done report that waits for its second read still settles. So does
  // one that waited on a question card's answer, whose turn had ended with its work item still running, and a setup session whose turn
  // had ended, as at a usage limit, so its end decides setup, and approved work whose background work would have woken the session.
  if (session.outcome === 'done' || waitsOnCard(session) || (turnEnded && (session.kind === 'setup' || usedReview(approval)))) {
    return [...steps, { type: 'ended', session: { ...session, state: 'ended' } }];
  }

  if (turnEnded || item === null) {
    return steps;
  }

  if (item.unassignedAt !== null) {
    return [...steps, { type: 'work', item, step: { type: 'done' } }];
  }

  return [...steps, openReview(item, approval) ? restoreApproval(item, event.cause) : block(item, event.cause)];
}

/**
 * The idle limit ends a session its harness found idle past it, one whose turn ended; never while the session waits on its usage limit, keeping
 * its process, which may be waiting for the reset itself.
 */
export function idleRelease(session: Session | null): SessionStep[] {
  if (session === null || session.state === 'starting' || session.state === 'ended' || waitsOnLimit(session)) {
    return [];
  }

  return [{ type: 'release', session }];
}

/** A resume of the ended session is about to start: it stores the launch first. */
export function sessionResuming(session: Session | null, event: Extract<ObservationEvent, { type: 'resuming' }>): SessionStep[] {
  return session === null || session.state !== 'ended' ? [] : [{ type: 'session', sessionId: session.id, patch: { launchId: event.launchId } }];
}

/** A resume holds the ended session again under a new launch; its outcome and its work item's status stand until a new turn. */
export function sessionResumed(session: Session | null, event: Extract<ObservationEvent, { type: 'resumed' }>, now: number): SessionStep[] {
  if (session === null || session.state !== 'ended') {
    return [];
  }

  return [{ type: 'session', sessionId: session.id, patch: { state: 'idle', stateAt: now, stateDetail: null, endedAt: null, released: false, releasing: false, launchId: event.launchId, lastTree: null } }];
}

/**
 * A limit read after the turn end's state is kept like one the state carried, and what that turn end settled without it returns to what it would
 * have left: a run runs again, holding its approval when the turn end returned it to that approval, a setup that
 * queued its task stays in setup, and a setup whose session has ended since without a worktree is blocked at the limit instead of failed. A session
 * that is not its open work item's latest, as a setup whose task started, keeps no limit, since nothing continues it.
 */
export function limitFound(session: Session | null, item: WorkItem | null, reading: LimitReading, now: number): SessionStep[] {
  if (session === null || item === null || (!TURN_ENDED.includes(session.state) && session.state !== 'ended')) {
    return [];
  }

  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { rateLimit: limitFor(reading, session.rateLimit, session.launchId ?? null, now) } }];

  if (session.state === 'ended') {
    const failed = session.kind === 'setup' && session.rateLimit == null && item.status === 'failed' && item.error === SETUP_WITHOUT_WORKTREE && item.statusAt === session.endedAt;

    return failed ? [...steps, block(item, SETUP_AT_LIMIT)] : [];
  }

  // Only a status the turn end itself wrote, at the session's state time, is one it settled without the limit.
  if (session.rateLimit != null || item.statusAt !== session.stateAt) {
    return steps;
  }

  if (session.kind === 'setup') {
    return item.status === 'queued' && session.outcome === 'done' ? [...steps, { type: 'session', sessionId: session.id, patch: { outcome: null } }, status(item, { status: 'setup', error: null, queuedAt: null })] : steps;
  }

  if (session.kind !== 'task' || session.outcome !== null) {
    return steps;
  }

  if (item.status === 'in-review') {
    return [...steps, status(item, { status: 'running', error: reviewError(item, null) }, 'pending')];
  }

  return item.status === 'finished' || item.status === 'blocked' ? [...steps, status(item, { status: 'running', error: null })] : steps;
}

/** The server typed the continue text, or could not: the next attempt waits by the backoff in case no turn starts. */
export function limitAttempted(session: Session | null, now: number): SessionStep[] {
  const limit = session?.rateLimit;

  if (session == null || limit == null || !waitsOnLimit(session)) {
    return [];
  }

  return [{ type: 'session', sessionId: session.id, patch: { rateLimit: { ...limit, attempts: limit.attempts + 1, attemptedAt: now, nextAt: now + backoff(limit.attempts) } } }];
}

/** Ends a session's wait on its limit: its work item, when the session is its latest and still runs, waits on the operator with the cause, in its open review if it has one. */
export function stopWaiting(session: Session, item: WorkItem | null, approval: Pick<Approval, 'state' | 'sending' | 'approved'> | null, cause: string): SessionStep[] {
  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { rateLimit: null } }];

  return item !== null && (item.status === 'running' || item.status === 'setup') ? [...steps, openReview(item, approval) ? restoreApproval(item, cause) : block(item, cause)] : steps;
}

/**
 * The server's wait on a session's limit timed out. A held setup session that linked no worktree could no longer continue, so it is released
 * without waiting for the idle limit and its work item offers Retry once it ends; any other session stays for the operator.
 */
export function limitTimeout(session: Session, item: WorkItem | null, approval: Pick<Approval, 'state' | 'sending' | 'approved'> | null, records: { worktree: boolean; held: boolean }): SessionStep[] {
  const ends = session.kind === 'setup' && item?.status === 'setup' && !records.worktree && records.held;
  const steps = stopWaiting(session, item, approval, LIMIT_TIMED_OUT);

  return ends ? [...steps, { type: 'release', session: { ...session, rateLimit: null }, now: true }] : steps;
}
