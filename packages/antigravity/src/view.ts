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

/** A restart on another model or effort under way: the launch it ends and the launch it starts. */
export interface AgyRestarting {
  permissionMode?: string | undefined;
  from: string;
  next: string;
}

/**
 * Antigravity's record of a session: that Volant Code holds it in the terminal host, and a restart under way, which a stopped server's next
 * read settles. Its launch, conversation, model and effort are the session's own fields.
 */
export interface AgyRecord {
  held: true;
  structured?: true;
  restarting?: AgyRestarting;
}

const VERSION = 1;

export function agyRecord(restarting?: AgyRestarting, structured = false): HarnessRecord {
  return { version: VERSION, data: { held: true, ...(structured ? { structured: true } : {}), ...(restarting === undefined ? {} : { restarting }) } satisfies AgyRecord };
}

/** The session's record; null for one of another harness or version. */
export function agyOf(session: Pick<Session, 'harness' | 'harnessRecord'>, harness: string): AgyRecord | null {
  const record = session.harness === harness ? session.harnessRecord : null;
  const data = record?.version === VERSION ? (record.data as Partial<AgyRecord> | null) : null;
  const restarting = data?.restarting;

  if (data?.held !== true) return null;

  const structured = data.structured === true ? { structured: true as const } : {};
  return typeof restarting?.from === 'string' && typeof restarting.next === 'string'
    ? { held: true, ...structured, restarting: { from: restarting.from, next: restarting.next, ...(typeof restarting.permissionMode === 'string' ? { permissionMode: restarting.permissionMode } : {}) } }
    : { held: true, ...structured };
}

function waitOf(session: Pick<Session, 'state' | 'stateDetail'>): WaitKind | null {
  return session.state !== 'waiting' ? null : session.stateDetail === WAITS.permission ? 'permission' : 'question';
}

/** An Antigravity session as the server shows it: held in the terminal host, whose Console shows `agy`; its waits show as cards. */
export function agyView(session: Session, harness: string): HarnessSessionView {
  const record = agyOf(session, harness);
  const held = record !== null;
  const structured = record?.structured === true;
  const waitsOn = waitOf(session);
  const noHold = 'Volant Code did not hold this session in its terminal host, so it cannot reach it.';

  return {
    displayId: session.shortId,
    ...(held && !structured ? { console: AGY_TERMINAL } : {}),
    // A session whose conversation was never reported has nothing to resume.
    messageResumes: held && session.nativeSessionId !== null,
    waitsOn,
    pending:
      waitsOn === null || structured
        ? []
        : [
            {
              shape: 'terminal-prompt',
              title: waitsOn === 'permission' ? 'Antigravity asks for permission' : 'Antigravity asks you',
              asks: waitsOn === 'permission' ? 'Antigravity asks to approve a command.' : 'Antigravity asks you a question.',
            },
          ],
    held,
    noMessages: held ? null : noHold,
    noConsole: held ? null : noHold,
    modes: { run: 'switch', mode: structured ? 'structured' : 'terminal', switchRefusal: record?.restarting ? 'The session is restarting.' : null },
    limitContinues: null,
  };
}
