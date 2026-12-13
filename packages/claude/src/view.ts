import { CLAUDE_TERMINAL } from './sessions/terminal.js';
import type { Session } from '@volant/domain/model';
import type { HarnessSessionView, WaitKind } from '@volant/domain/contract/harness';
import { heldOf } from './sessions/record.js';
import { backgroundCounts } from '@volant/domain/list/group';

/** The state detail of a `waiting` session that waits on a prompt before it starts, such as approving the project's MCP servers. */
export const START_PROMPT = 'start-prompt';

/** The state detail of a `waiting` session that waits on a permission prompt for a tool call, not on a question. */
export const PERMISSION_PROMPT = 'permission-prompt';

/** Why a Claude session an earlier server ran outside the terminal holder takes no messages and has no console. */
export const NOT_HELD = 'Volant Code did not hold this session in its terminal host, so it cannot reach it.';

/** Who continues a Claude session after a usage limit Claude Code waits for itself. */
const CONTINUES = 'Claude Code continues on its own';

/**
 * A Claude session as the server shows it. Every session Volant Code starts is held in the terminal holder, where the page's
 * Console shows it, and takes messages once it has ended too; one an earlier server did not hold shows in History and takes nothing here.
 */
export function claudeView(session: Session): HarnessSessionView {
  const record = heldOf(session);
  const held = record !== null;
  // A held session runs without Code Mode when harnesses.claude.codeMode was off at its start.
  const mode = record?.codeMode === true ? 'Code Mode' : null;
  const waitsOn = waitOf(session);

  const structured = record?.mode === 'structured';

  return {
    displayId: session.shortId,
    // A structured leg has no terminal, so no Console tab; Runs as in its model chip switches it to the terminal.
    ...(held && !structured ? { console: { ...CLAUDE_TERMINAL, session: { mode } } } : {}),
    // A message to an ended held session resumes it in the terminal holder first; one its start never gave an ID has nothing to resume.
    messageResumes: held && session.nativeSessionId !== null,
    waitsOn,
    // A structured leg's requests are cards from its stream, not prompts on a screen.
    pending: waitsOn === null || structured ? [] : [{ shape: 'terminal-prompt', title: waitsOn === 'permission' ? 'Claude asks for permission' : 'Claude asks you', asks: asks(waitsOn, mode) }],
    held,
    noMessages: held ? null : NOT_HELD,
    noConsole: held ? null : NOT_HELD,
    modes: { run: 'switch', mode: record?.mode ?? 'terminal', switchRefusal: switchRefusal(session) },
    // A structured leg reports `cli: false` until Claude Code is seen waiting out a limit by itself in `-p` (D2, gate G-L).
    limitContinues: structured ? null : CONTINUES,
  };
}

/**
 * Why the session cannot switch modes now, from what the server stores; null when it may try. `switchMode` checks again with the stream and a
 * fresh `initialize` (§10.1), and background work is asked about only then.
 */
export function switchRefusal(session: Session): string | null {
  const record = heldOf(session);

  if (record === null) {
    return NOT_HELD;
  }

  if (record.switching !== undefined) {
    return 'The session is switching modes.';
  }

  switch (session.state) {
    case 'starting':
      return 'The session is starting.';
    case 'ended':
      return 'The session has ended; send a message or Resume to start it first.';
    case 'running':
      // Only background work runs after a turn: the switch asks whether to end it.
      return backgroundCounts(session) !== null ? null : 'A turn runs; wait for it to end, or interrupt it.';
    case 'waiting':
      return record.mode === 'structured' ? 'Claude waits on a request; answer it first.' : 'Claude waits on a prompt in its terminal; answer it first.';
    default:
      return null;
  }
}

function waitOf(session: Session): WaitKind | null {
  if (session.state !== 'waiting') {
    return null;
  }

  return session.stateDetail === START_PROMPT ? 'start-prompt' : session.stateDetail === PERMISSION_PROMPT ? 'permission' : 'question';
}

/** What a prompt in its terminal asks, naming the session's mode, which the row does not show. */
function asks(waitsOn: WaitKind, mode: string | null): string {
  switch (waitsOn) {
    case 'start-prompt':
      return mode !== null ? `Claude asks before the ${mode} session starts, such as to trust the folder.` : "Claude asks before the session starts, such as to approve the project's MCP servers.";
    case 'permission':
      return `Claude asks to approve a tool call${mode !== null ? ` in the ${mode} session` : ''}.`;
    case 'question':
      return `Claude asks you a question${mode !== null ? ` in the ${mode} session` : ''}.`;
  }
}
