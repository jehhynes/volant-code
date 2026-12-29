import { t } from '@volant/shared/language/serverTexts';
import { CLAUDE_TERMINAL } from './sessions/terminal.js';
import type { Session } from '@volant/domain/model';
import type { HarnessSessionView, WaitKind } from '@volant/domain/contract/harness';
import { heldOf } from './sessions/record.js';

/** The state detail of a `waiting` session that waits on a prompt before it starts, such as approving the project's MCP servers. */
export const START_PROMPT = 'start-prompt';

/** The state detail of a `waiting` session that waits on a permission prompt for a tool call, not on a question. */
export const PERMISSION_PROMPT = 'permission-prompt';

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
    // A structured leg has no terminal, so no Console tab.
    ...(held && !structured ? { console: { ...CLAUDE_TERMINAL, session: { mode } } } : {}),
    // A message to an ended held session resumes it in the terminal holder first; one its start never gave an ID has nothing to resume.
    messageResumes: held && session.nativeSessionId !== null,
    waitsOn,
    // A structured leg's requests are cards from its stream, not prompts on a screen.
    pending: waitsOn === null || structured ? [] : [{ shape: 'terminal-prompt', title: waitsOn === 'permission' ? t('claude.asksPermission.label') : t('claude.asks.label'), asks: asks(waitsOn, mode) }],
    held,
    noMessages: held ? null : t('harness.notHeld.note'),
    noConsole: held ? null : t('harness.notHeld.note'),
    modes: { run: 'switch', mode: record?.mode ?? 'terminal', switchRefusal: switchRefusal(session) },
    // A structured leg reports `cli: false` until Claude Code is seen waiting out a limit by itself in `-p` (D2, gate G-L).
    limitContinues: structured ? null : t('claude.continuesItself.note'),
  };
}

/**
 * Why the session cannot switch modes now, from what the server stores; null when it may try. `switchMode` checks again with the stream and a
 * fresh `initialize` (§10.1), refusing a turn or background work the operator did not agree to end.
 */
export function switchRefusal(session: Session): string | null {
  const record = heldOf(session);

  if (record === null) {
    return t('harness.notHeld.note');
  }

  if (record.switching !== undefined) {
    return t('claude.switching.note');
  }

  switch (session.state) {
    case 'starting':
      return t('claude.starting.note');
    case 'ended':
      return t('harness.endedSendFirst.error');
    case 'running':
      // The page asks before a switch ends the running turn or the background work after it.
      return null;
    case 'waiting':
      return record.mode === 'structured' ? t('claude.requestFirst.error') : t('claude.promptFirst.error');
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
      return mode !== null ? t('claude.asksStartMode.note', { mode }) : t('claude.asksStart.note');
    case 'permission':
      return mode === null ? t('claude.asksTool.note') : t('claude.asksToolMode.note', { mode });
    case 'question':
      return mode === null ? t('claude.asksQuestion.note') : t('claude.asksQuestionMode.note', { mode });
  }
}
