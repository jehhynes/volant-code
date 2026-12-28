import type { HistoryLine } from './historyLine.js';
import { MARK_ICONS } from '@volant/shared/list/marks';
import type { WaitKind } from '../contract/harness.js';
import type { LimitReading, SessionMode, SessionState } from '../model.js';
import { timeAt } from '@volant/shared/time';
import { modelName } from '@volant/shared/models';
import { english } from '@volant/shared/language/texts';

// The facts a session's start, stop, usage limit and observed state record and their History entries, kept apart from the flow so History's
// formatters import no settings or flow code.

/** A usage limit as History keeps it: its reset, and whether the session's CLI waits for it itself. */
export interface LimitFact {
  resetsAt: number | null;
  cli: boolean;
}

/** What History keeps of a limit reading. */
export function limitFact(reading: LimitReading): LimitFact {
  return { resetsAt: reading.resetsAt, cli: reading.cli };
}

/** What a session's start, stop or usage limit records in History. */
export type SessionFact =
  | { type: 'session-started' }
  | { type: 'session-start-failed'; message: string }
  /** `message`: why the server could not confirm the start, which the work item shows as its error. */
  | { type: 'session-start-unconfirmed'; message: string }
  /** `release`: Volant Code ended the session after its turn; `operator`: the operator's stop. */
  | { type: 'stopped'; reason: 'operator' | 'release' }
  | { type: 'stop-failed'; reason: 'operator' | 'release'; message: string }
  | { type: 'held-resumed' }
  | { type: 'limit-found'; limit: LimitFact }
  /** `error`: why the server could not type the continue text; null when it did. */
  | { type: 'limit-attempted'; attempt: number; error: string | null }
  | { type: 'limit-skipped' }
  /** The operator's switch of the session's mode ran: it now runs in `to`. */
  | { type: 'mode-switched'; to: SessionMode }
  /** A switch to `to` failed, with why. */
  | { type: 'mode-switch-failed'; to: SessionMode; message: string }
  /**
   * The operator switched the session's model, effort or speed, from its next turn: the model ID its harness answered, else the one sent (null
   * in an older build's record of the harness's own); a null effort or speed is none. Absent fields stayed as they were.
   */
  | { type: 'model-switched'; model?: string | null; effort?: string | null; speed?: string | null }
  /** The session started child session `child` in `harness` (its label) on `model`, the ID passed, null for none. */
  | { type: 'child-started'; harness: string; child: string; model: string | null }
  /** The session sent a message to the session `other` names, of the work item `title`, or got one from it. */
  | { type: 'message-sent' | 'message-got'; other: string; title: string };

/**
 * What a marker or roster read changed in one session of the work item `workItemId`: its state, before and after, with its detail, such as what
 * a waiting session waits on, only when that changed; or its copy, which a new ID replaced.
 */
export type SessionObservation =
  | { sessionId: string; workItemId: number; state: [SessionState, SessionState]; detail?: [string | null, string | null] }
  /** `retired`: the short ID of the copy a new ID retired; `shortId`: the new one. */
  | { sessionId: string; workItemId: number; retired: string; shortId: string };

/**
 * The sessions a hook marker or a roster read changed, in the order it changed them. `limit`: the usage limit a marker's turn ended at, from its
 * harness's limit reading (`storedObserved` reads one that an older build recorded only as a failed `rate_limit` turn).
 */
export interface ObservedFact {
  type: 'observed';
  from: 'marker' | 'roster';
  limit: LimitFact | null;
  /** Recorded by a build whose harnesses report every limit as a reading, so a `null` limit is none; absent on an older build's fact. */
  readings?: true;
  sessions: SessionObservation[];
}

/**
 * How the entry names the event's session: `session abc12345`, or `the session` before it has a short ID, and its mode, such as `Code Mode`, or null for none;
 * and who continues it after a usage limit its CLI waits for, in its harness's words (`HarnessSessionView.limitContinues`).
 */
export interface SessionNames {
  name: string;
  mode: string | null;
  continues: string | null;
}

/** How an observed fact's entry reads a session: its name as it was at the event, and its harness's view with a state detail it gave. */
export interface ObservedSessions {
  name(sessionId: string): string;
  /** What the session waited on with `detail`; null when its harness is not known. */
  waitsOn(sessionId: string, detail: string | null): WaitKind | null;
  /** `HarnessSessionView.limitContinues`; null when its harness is not known. */
  continues(sessionId: string): string | null;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** A usage limit's reset, and `continues`, who continues the session when its CLI waits for it itself, worded against `now`. */
export function limitText(limit: Partial<LimitFact>, continues: string | null, now: number): string {
  const reset = typeof limit.resetsAt === 'number' ? english.t('history.limitResets.event', { time: timeAt(limit.resetsAt, now) }) : english.t('history.limitNoReset.event');

  return limit.cli === true && continues !== null ? english.t('history.limitContinues.event', { reset, continues }) : reset;
}

/** A model switch's fields as History words them, such as "Sonnet 5.5, effort medium". */
function switchedText(fact: Extract<SessionFact, { type: 'model-switched' }>): string {
  const parts = [
    ...(fact.model == null ? [] : [modelName(fact.model)]),
    ...(fact.effort == null ? [] : [english.t('history.switchedEffort.event', { effort: fact.effort })]),
    ...(fact.speed == null ? [] : [english.t('history.switchedSpeed.event', { speed: fact.speed })]),
  ];

  return parts.join(', ');
}

/** A session fact's History entry; `now` words a limit's reset. */
export function sessionLine(fact: SessionFact, session: SessionNames, now: number): HistoryLine {
  const { name } = session;
  // The name as it starts a sentence.
  const subject = capital(name);

  switch (fact.type) {
    case 'session-started':
      return { category: 'session', icon: 'terminal', text: session.mode === null ? english.t('history.sessionStarted.event', { session: subject }) : english.t('history.sessionStartedInMode.event', { session: subject, mode: session.mode }), says: ['state', 'nativeSessionId', 'shortId'] };
    case 'session-start-failed':
      return { category: 'session', icon: 'error', text: english.t('history.sessionStartFailed.event'), detail: fact.message, tone: 'error', says: ['state', 'outcome', 'outcomeDetail', 'released'] };
    case 'session-start-unconfirmed':
      return { category: 'session', icon: 'warning', text: english.t('history.sessionStartUnconfirmed.event'), detail: fact.message, tone: 'warning', says: ['error'] };
    case 'stopped':
      return fact.reason === 'release'
        ? { category: 'session', icon: 'debug-disconnect', text: english.t('history.sessionReleased.event', { session: name }), says: ['state', 'released'] }
        : { category: 'session', icon: 'debug-stop', text: english.t('history.sessionStopped.event', { session: subject }), says: ['state', 'released'] };
    case 'stop-failed':
      return { category: 'session', icon: 'error', text: fact.reason === 'release' ? english.t('history.sessionReleaseFailed.event') : english.t('history.sessionStopFailed.event'), detail: fact.message, tone: 'error', says: ['error'] };
    case 'held-resumed':
      return { category: 'session', icon: 'terminal', text: english.t('history.sessionResumed.event', { session: subject }), says: ['state', 'released', 'endedAt'] };
    case 'limit-found':
      return { category: 'session', icon: MARK_ICONS.limited, text: english.t('history.sessionLimited.event', { session: subject }), detail: limitText(fact.limit, session.continues, now), tone: 'warning' };
    case 'limit-attempted':
      return fact.error === null
        ? { category: 'session', icon: 'debug-continue', text: english.t('history.limitContinued.event', { session: name }), detail: english.t('history.limitAttempt.event', { attempt: fact.attempt }) }
        : { category: 'session', icon: 'warning', text: english.t('history.limitContinueFailed.event', { session: name }), detail: fact.error, tone: 'warning' };
    case 'limit-skipped':
      return { category: 'session', icon: 'circle-slash', text: english.t('history.limitNotContinued.event', { session: name }), says: ['status', 'error'] };
    case 'mode-switched':
      return { category: 'session', icon: 'arrow-swap', text: fact.to === 'terminal' ? english.t('history.runsInTerminal.event', { session: subject }) : english.t('history.runsStructured.event', { session: subject }), says: ['launchId', 'harnessRecord'] };
    case 'mode-switch-failed':
      return { category: 'session', icon: 'error', text: fact.to === 'terminal' ? english.t('history.terminalSwitchFailed.event', { session: name }) : english.t('history.structuredSwitchFailed.event', { session: name }), detail: fact.message, tone: 'error' };
    case 'child-started':
      return { category: 'session', icon: 'type-hierarchy-sub', text: fact.model === null ? english.t('history.childStarted.event', { session: subject, harness: fact.harness, child: fact.child }) : english.t('history.childStartedOnModel.event', { session: subject, harness: fact.harness, child: fact.child, model: modelName(fact.model) }) };
    case 'message-sent':
      return { category: 'session', icon: 'comment', text: english.t('history.messageSent.event', { session: subject, other: fact.other, title: fact.title }) };
    case 'message-got':
      return { category: 'session', icon: 'comment', text: english.t('history.messageGot.event', { session: subject, other: fact.other, title: fact.title }) };
    case 'model-switched':
      return { category: 'session', icon: 'arrow-swap', text: english.t('history.modelSwitched.event', { session: subject, model: switchedText(fact) }), says: ['requested', 'launched', 'effort', 'speed'] };
  }
}

/** Each state in words, after a session's name. */
export const SESSION_STATE_WORDS: Record<SessionState, string> = {
  starting: english.t('history.sessionIsStarting.status'),
  running: english.t('history.sessionIsWorking.status'),
  waiting: english.t('history.sessionIsWaiting.status'),
  idle: english.t('history.sessionIsIdle.status'),
  failed: english.t('history.sessionIsFailed.status'),
  ended: english.t('history.sessionIsEnded.status'),
};

/** Each state's entry. */
const STATE_TEXTS: Partial<Record<SessionState, { text(session: string): string; icon: string }>> = {
  running: { text: (session) => english.t('history.sessionWorking.event', { session }), icon: 'play-circle' },
  waiting: { text: (session) => english.t('history.sessionWaiting.event', { session }), icon: 'question' },
  idle: { text: (session) => english.t('history.turnFinished.event', { session }), icon: 'debug-pause' },
  failed: { text: (session) => english.t('history.turnFailed.event', { session }), icon: 'error' },
  ended: { text: (session) => english.t('history.sessionEnded.event', { session }), icon: 'circle-slash' },
};

/**
 * The entry of an observed fact for the work item `workItemId`, from the first session of it the fact changed, or null when it changed none;
 * `sessions` reads a session, and `now` words a limit's reset.
 */
export function observedLine(fact: ObservedFact, workItemId: number | null, sessions: ObservedSessions, now: number): HistoryLine | null {
  const seen = fact.sessions.find((session) => session.workItemId === workItemId);

  if (seen === undefined) {
    return null;
  }

  // The session continues under a new ID, as a held process does after `/clear`; the state it took shows as a line.
  if ('retired' in seen) {
    return { category: 'session', icon: 'repo-forked', text: english.t('history.sessionReplaced.event', { session: seen.shortId }), detail: english.t('history.sessionRetired.event', { session: seen.retired }), says: ['nativeSessionId', 'shortId'] };
  }

  const name = capital(sessions.name(seen.sessionId));
  const state = seen.state[1];
  // The detail the session gave with its state, when it changed.
  const said = seen.detail?.[1] ?? null;
  const says = ['state', 'stateDetail'];

  // A waiting session's detail names what it waits on, not text to show.
  const waits = state === 'waiting' ? sessions.waitsOn(seen.sessionId, said) : null;

  if (waits === 'start-prompt') {
    return { category: 'session', icon: 'question', text: english.t('history.waitsOnStartPrompt.event', { session: name }), detail: null, says };
  }

  if (waits === 'permission') {
    return { category: 'session', icon: 'shield', text: english.t('history.waitsOnPermission.event', { session: name }), detail: null, says };
  }

  // A turn that ended at a usage or rate limit waits for its reset, so it is a warning, not a failure.
  if (fact.from === 'marker' && fact.limit !== null) {
    return { category: 'session', icon: MARK_ICONS.limited, text: english.t('history.sessionLimited.event', { session: name }), detail: limitText(fact.limit, sessions.continues(seen.sessionId), now), tone: 'warning', says };
  }

  const known = STATE_TEXTS[state];

  return { category: 'session', icon: known?.icon ?? 'terminal', text: known === undefined ? english.t('history.sessionState.event', { session: name, state: SESSION_STATE_WORDS[state] }) : known.text(name), detail: said || null, says };
}

/**
 * A History fact as stored: a marker's observed fact an older build recorded with no limit for a turn that failed with Claude's `rate_limit`, as
 * its builds then read a limit from that text, reads as a limit with no reset time, as the harness now reports one.
 */
export function storedObserved(fact: ObservedFact): ObservedFact {
  const limited = fact.readings !== true && fact.from === 'marker' && fact.limit === null && fact.sessions.some((one) => 'state' in one && one.state[1] === 'failed' && one.detail?.[1] === 'rate_limit');

  return limited ? { ...fact, limit: { resetsAt: null, cli: false } } : fact;
}
