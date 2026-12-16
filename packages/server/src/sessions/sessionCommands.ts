import type { Session } from '@volant/domain/model';
import { shownTitle } from '@volant/domain/model';
import { callerRefusal } from '@volant/domain/transitions/sessionCommands';
import type { SessionVerb } from '@volant/domain/transitions/sessionCommands';
import { SESSION_LIST } from '@volant/shared/routes/controlRoutes';
import type { SessionCaller } from '@volant/shared/routes/controlRoutes';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import type { Activity } from '../activity.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import { callerRefused, COMMAND_WORDS } from './callerCheck.js';
import type { CallerCheckDeps } from './callerCheck.js';

/** How long the caller check may wait for a roster read, inside the session command's 10-second wait. */
export const COMMAND_CHECK_MS = 5_000;

/** What a restart onto a new build names while it waits for a session command. */
const COMMANDING = 'a session command is being handled';

/** What the session commands read. */
export interface SessionCommandsDeps extends CallerCheckDeps {
  sessions: Pick<SessionQueries, 'session' | 'sessionsFor'>;
  work: Pick<WorkQueries, 'workItem' | 'workItems' | 'ticket'>;
  /** A harness's name as the page shows it, such as Claude; its ID for an unknown one. */
  harnessLabel(harness: string): string;
}

/** The commands a session runs through `server.js session <verb>`, each as that session, checked by its credential. */
export class SessionCommands {
  constructor(private readonly deps: SessionCommandsDeps) {}

  /**
   * The live sessions on this environment, one line each: every work item's current session that is not done and started, then the caller's own
   * child sessions. Child sessions of other sessions are left out, since only their parent can message them.
   */
  async list(caller: SessionCaller): Promise<{ lines: string[] } | { refused: string }> {
    const refused = await this.#refused(caller, 'list');

    if (refused !== null) {
      return { refused };
    }

    const { sessions, work } = this.deps;
    const current = work
      .workItems(Number.MAX_SAFE_INTEGER)
      .filter((item) => item.status !== 'done')
      .flatMap((item) => {
        const session = sessions.sessionsFor(item.id).at(-1);

        return session === undefined || session.shortId === null ? [] : [this.#line(session, shownTitle(item, work.ticket(item.ticketId)!), session.id === caller.sessionId ? ' (you)' : '')];
      });
    const own = sessions.session(caller.sessionId)!;
    const children = sessions.sessionsFor(own.workItemId).filter((one) => one.parentId === own.id);

    return { lines: [...current, ...children.map((child) => this.#line(child, 'your child session', ''))] };
  }

  #line(session: Session, title: string, mark: string): string {
    return `${session.id} · ${this.deps.harnessLabel(session.harness)} · ${session.state} · ${title}${mark}`;
  }

  /** Why `caller` may not run `verb`: an unknown session, its credential, or its place among its work item's sessions (`callerRefusal`). */
  async #refused(caller: SessionCaller, verb: SessionVerb): Promise<string | null> {
    const session = this.deps.sessions.session(caller.sessionId);

    if (session === null) {
      return `Volant Code has no session ${caller.sessionId}. Use the session ID in your instructions.`;
    }

    const refused = await callerRefused(this.deps, COMMAND_WORDS, caller.sessionId, caller.credential, caller.environment, this.deps.now() + COMMAND_CHECK_MS);

    return refused ?? callerRefusal(session, this.deps.sessions.sessionsFor(session.workItemId), verb);
  }
}

/** A command's answer: its result, or 409 with why not. */
function replyOf<O>(outcome: O | { refused: string }): RouteReply<O> {
  return typeof outcome === 'object' && outcome !== null && 'refused' in outcome ? { status: 409, body: { error: outcome.refused } } : { status: 200, body: outcome };
}

/** The session commands' control routes, each tracked as activity, so a restart onto a new build waits for it. */
export function sessionCommandRoutes(commands: Pick<SessionCommands, 'list'>, activity: Pick<Activity, 'run'>): RouteHandler[] {
  return [handleRoute(SESSION_LIST, async (caller) => replyOf(await activity.run(COMMANDING, () => commands.list(caller))))];
}
