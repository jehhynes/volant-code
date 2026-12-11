import type { SessionView } from '@volant/shared/routes/sessionRoutes';


/**
 * Why the Console tab shows no console for the session, or null when the terminal holder may hold it: a session the
 * page cannot talk to runs outside the holder. A Code Mode session and a Codex app-server session have one; the server says why when it cannot open.
 */
/** Whether the Console tab has a console to show: an active session, not ended, in terminal mode, that the terminal holder may hold. */
export function hasConsole(session: SessionView | null): boolean {
  return session !== null && session.state !== 'ended' && session.modes.active.includes('terminal') && consoleNote(session) === null;
}

/**
 * Whether the Console tab offers Open in terminal instead of a console: the session runs structured, of a provider whose modes switch, so its
 * console is seen by switching it to the terminal.
 */
export function offersTerminal(session: SessionView | null): boolean {
  return session !== null && session.conversation !== 'none' && session.modes.switchTo === 'terminal' && !session.modes.active.includes('terminal');
}

/** What the Console tab of a structured session says (§12 of the structured-mode design). */
export const STRUCTURED_NOTE = 'This session runs structured, so it has no console. Open in terminal ends its process and resumes the session in the terminal.';

export function consoleNote(session: SessionView | null): string | null {
  if (session === null) {
    return 'No session has started yet.';
  }

  // The server says why, such as for a session whose start failed.
  return session.conversation === 'none' ? (session.reason ?? 'No console is available for this session.') : null;
}
