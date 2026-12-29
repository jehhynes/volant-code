import { t } from '@volant/shared/language/serverTexts';
import { CODEX_TERMINAL } from './sessions/terminal.js';
import type { Session } from '@volant/domain/model';
import type { HarnessSessionView } from '@volant/domain/contract/harness';
import { threadOf } from './sessions/record.js';

/** The state detail of a `waiting` thread that waits on an approval, which the page's card answers. */
export const PERMISSION_PROMPT = 'permission-prompt';

/**
 * Whether a Codex session is a thread of the server's app-server; one an earlier server ran outside it shows in History and takes
 * nothing here.
 */
export function isThread(session: Pick<Session, 'harness' | 'harnessRecord'>): boolean {
  return threadOf(session) !== null;
}

/**
 * A Codex session as the server shows it: a thread of the server's app-server, whose terminal is Codex's terminal app on the thread once it
 * has one. One an earlier server ran outside the app-server shows in History and takes nothing here.
 */
export function codexView(session: Session): HarnessSessionView {
  const appServer = isThread(session);
  const thread = appServer && session.nativeSessionId !== null;

  return {
    // A Codex session's short ID is its whole thread ID, so the page shows its last 8 characters.
    displayId: session.shortId === null ? null : session.shortId.slice(-8),
    // Its terminal is Codex's own terminal app on the thread, which the page's Console shows.
    ...(thread ? { console: CODEX_TERMINAL } : {}),
    messageResumes: thread,
    waitsOn: session.state !== 'waiting' ? null : session.stateDetail === PERMISSION_PROMPT ? 'permission' : 'question',
    // The page's cards answer its approvals and questions.
    pending: [],
    held: appServer,
    noMessages: appServer ? null : t('codex.notThread.note'),
    noConsole: thread ? null : appServer ? t('codex.noConsole.note') : t('codex.notThread.note'),
    // The app-server drives every thread, and its console is a second client of it.
    modes: { run: 'together' },
    limitContinues: null,
  };
}
