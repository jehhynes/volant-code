import { SESSION_ENDED, sessionViewOf } from '@volant/domain/harnesses/harness';
import type { HarnessDeclarations, HarnessKind, SessionOps } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import type { SessionQueries } from '../db/sessions.js';
import type { Registry } from '@volant/shared/registry';
import { folderRefusal } from './sessionStarts.js';

/** The operations the session's harness can run on it now; none for a harness that is not registered. */
export function sessionOpsOf(harnesses: Pick<Registry<Pick<HarnessKind, 'session'>>, 'get'>, session: Session): SessionOps {
  return harnesses.get(session.harness)?.session(session) ?? {};
}

/**
 * Resumes the session by its harness's `ops`, first refusing a folder that is gone (`checkFolder`), before the harness makes anything under
 * it, such as its artifacts folder, which would make the folder again; undefined when its harness has no resume.
 */
export function resumeOf(ops: SessionOps, session: Session, checkFolder: (path: string) => string | null): Promise<string | null> | undefined {
  return ops.resume === undefined ? undefined : (async () => checkFolder(session.cwd) ?? ops.resume!())();
}

/** Whether the server follows the session's turns now; a session of a harness not registered is followed. */
export function followsTurns(harnesses: Pick<Registry<Pick<HarnessKind, 'followsTurns'>>, 'get'>, session: Session): boolean {
  return harnesses.get(session.harness)?.followsTurns() ?? true;
}

/** The folders the session's harness keeps its files in, such as its scratchpad; none for a harness not registered or with no such folders. */
export function harnessRoots(harnesses: Pick<Registry<Pick<HarnessKind, 'localRoots'>>, 'get'>, session: Session): Promise<readonly string[]> {
  return harnesses.get(session.harness)?.localRoots?.(session) ?? Promise.resolve([]);
}

/** The registered harnesses, by ID, with the operations and views they give a session. */
type Harnesses = Pick<Registry<HarnessKind>, 'get' | 'all'>;

/**
 * Resumes stored sessions through their harnesses, without a terminal: each answers why not, or null once resumed. A message's
 * resume finds an ended session when its harness has none; the page's Resume says why the harness cannot reach it, as the session's view does.
 * `harnessRefusal` says why the harness's status refuses a resume, which runs its program at once.
 */
export function sessionResumes(
  harnesses: Harnesses,
  sessions: Pick<SessionQueries, 'session'>,
  harnessRefusal: (harness: string) => string | null,
  checkFolder: (path: string) => string | null = folderRefusal,
): { message(sessionId: string): Promise<string | null>; page(sessionId: string): Promise<string | null> } {
  // An ended session resumes only in a harness whose program detection found and a manual start may use; a live one keeps taking messages
  // without a resume.
  const resume = (session: Session | null) => {
    if (session === null) return undefined;

    const ops = sessionOpsOf(harnesses, session);

    if (ops.resume === undefined) return undefined;

    // Checked before the resume runs, so a refused resume never reaches the harness.
    const refused = harnessRefusal(session.harness);

    return refused === null ? resumeOf(ops, session, checkFolder) : Promise.resolve(refused);
  };

  return {
    message: (sessionId) => resume(sessions.session(sessionId)) ?? Promise.resolve(SESSION_ENDED),
    page: (sessionId) => {
      const session = sessions.session(sessionId);

      return resume(session) ?? Promise.resolve(session === null ? SESSION_ENDED : cannotResume(harnesses.all(), session));
    },
  };
}

/** Why the page cannot resume a session its harness has no resume for: the reason its view gives for taking no messages. */
function cannotResume(harnesses: HarnessDeclarations, session: Session): string {
  return sessionViewOf(harnesses, session).noMessages ?? 'Volant Code cannot resume this session from the page.';
}
