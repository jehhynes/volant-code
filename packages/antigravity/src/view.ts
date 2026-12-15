import type { HarnessSessionView, TerminalDescriptor, WaitKind } from '@volant/domain/contract/harness';
import type { HarnessRecord, Session } from '@volant/domain/model';
import { LIGHT_TERMINAL_COLORS } from '@volant/domain/harnesses/terminalColors';

/** The terminal the page's Console shows: `agy` itself, held under the session's ID. */
export const AGY_TERMINAL: TerminalDescriptor = { lightColors: LIGHT_TERMINAL_COLORS, session: { mode: null } };

/** The state details of a `waiting` session, from what its screen shows. */
export const WAITS = {
  /** `agy`'s permission prompt for a command, or a subagent's approval panel. */
  permission: 'permission-prompt',
  /** `agy`'s own question menu (`ask_question`), which the rules ask the agent not to use. */
  question: 'question-menu',
} as const;

/** The state detail of a started session whose `SessionStart` hook has not been read, so its conversation is not known yet. */
export const NO_HOOK = 'session hook not received';

/** Antigravity's record of a session: that Volant Code holds it in the terminal host. Its launch, conversation, model and effort are the session's own fields. */
export interface AgyRecord {
  held: true;
}

const VERSION = 1;

export function agyRecord(): HarnessRecord {
  return { version: VERSION, data: { held: true } satisfies AgyRecord };
}

/** The session's record; null for one of another harness or version. */
export function agyOf(session: Pick<Session, 'harness' | 'harnessRecord'>, harness: string): AgyRecord | null {
  const record = session.harness === harness ? session.harnessRecord : null;
  const data = record?.version === VERSION ? (record.data as Partial<AgyRecord> | null) : null;

  return data?.held === true ? { held: true } : null;
}

function waitOf(session: Pick<Session, 'state' | 'stateDetail'>): WaitKind | null {
  return session.state !== 'waiting' ? null : session.stateDetail === WAITS.permission ? 'permission' : 'question';
}

/** An Antigravity session as the server shows it: held in the terminal host, whose Console shows `agy`; its waits are answered there. */
export function agyView(session: Session, harness: string): HarnessSessionView {
  const held = agyOf(session, harness) !== null;
  const waitsOn = waitOf(session);
  const noHold = 'Volant Code did not hold this session in its terminal host, so it cannot reach it.';

  return {
    displayId: session.shortId,
    ...(held ? { console: AGY_TERMINAL } : {}),
    // A session whose conversation was never reported has nothing to resume.
    messageResumes: held && session.nativeSessionId !== null,
    waitsOn,
    pending:
      waitsOn === null
        ? []
        : [{ shape: 'terminal-prompt', title: waitsOn === 'permission' ? 'Antigravity asks for permission' : 'Antigravity asks you', asks: waitsOn === 'permission' ? 'Antigravity asks to approve a command; answer it in the Console.' : 'Antigravity asks you a question; answer it in the Console.' }],
    held,
    noMessages: held ? null : noHold,
    noConsole: held ? null : noHold,
    modes: { run: 'only', mode: 'terminal' },
    limitContinues: null,
  };
}
