import type { ConversationAdapter, HeldInput } from '@volant/domain/contract/conversation';
import type { AnswerOut, AnswerScreen, StepsOutcome } from '@volant/domain/contract/permission';
import type { Session } from '@volant/domain/model';
import { NotWritten, SUPERSEDED, TYPING_PAUSE_MS } from '@volant/domain/providers/sessionWrites';
import { PERMISSION_ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import type { PermissionAnswer } from '@volant/shared/routes/sessionInputRoutes';
import type { SessionScope } from '../access/pageScopes.js';
import { handleSessionRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import { SESSION_RELAUNCHED } from '../sessions/heldSessions.js';

/** How long a staged answer waits, reading only, for the screen to show a step took. */
export const STEP_TOOK_MS = 1_000;
/** How often it reads the screen meanwhile. */
const STEP_READ_MS = 50;
const STALLED = "Volant Code's answer stopped partway; finish it in the Console.";
const ELSEWHERE = 'The terminal shows something else now. Answer there, or try again here.';

type Reply = ReplyTo<typeof PERMISSION_ANSWER>;

export interface PermissionAnswersDeps {
  session(id: string): Session | null;
  /** The adapter of the session's provider, for one the page can answer; none otherwise. */
  adapter(session: Session): ConversationAdapter | undefined;
  input: Pick<HeldInput, 'reserve' | 'write'>;
  /** The device that holds a page key, by its label, for the end's note: "this computer" for one with no sign-in. */
  device(key: string): string;
  /** What the page shows of the session changed. */
  changed(): void;
  now(): number;
  sleep?(ms: number): Promise<void>;
  log(line: string): void;
}

/**
 * The page's answers to permission cards (design §4.3, §6.2): each takes the session's lane as an answer, is checked against the request as its
 * provider has it now, and is written by the provider, or pressed by the server one step at a time, each step only while its screen still shows
 * the request's dialog and no key was typed in a terminal, never again after a step did not take.
 */
export class PermissionAnswers {
  /** Each answer, kept from when it starts, by page key and `opId`, so a retried answer is never sent twice. */
  readonly #answers = new Map<string, Promise<Reply>>();
  /** The answers still running, which are never dropped from `#answers` to make room. */
  readonly #running = new Set<string>();

  constructor(private readonly deps: PermissionAnswersDeps) {}

  /** A repeated answer's first result, by its page key and `opId`. */
  answered(key: string, opId: string): Promise<Reply> | undefined {
    return this.#answers.get(`${key} ${opId}`);
  }

  /** Keeps the router's refusal of an answer's scope as the result of its page key's `opId`. */
  remember(key: string, opId: string, reply: Reply): Reply {
    void this.#keep(key, opId, Promise.resolve(reply));
    return reply;
  }

  /** `permission-answer` (`PERMISSION_ANSWER`). */
  answer(scope: SessionScope, input: PermissionAnswer): Promise<Reply> {
    return this.#keep(scope.key, input.opId, this.#answer(scope, input));
  }

  #keep(key: string, opId: string, answer: Promise<Reply>): Promise<Reply> {
    const id = `${key} ${opId}`;

    this.#answers.set(id, answer);
    this.#running.add(id);
    void answer.finally(() => {
      this.#running.delete(id);

      for (const old of [...this.#answers.keys()].filter((one) => !this.#running.has(one)).slice(0, -100)) {
        this.#answers.delete(old);
      }
    });

    return answer;
  }

  async #answer(scope: SessionScope, { launch, requestId, decision, reason }: PermissionAnswer): Promise<Reply> {
    const refuse = (error: string): Reply => ({ status: 409, body: { error } });
    const session = this.deps.session(scope.sessionId);
    const permissions = session === null ? undefined : this.deps.adapter(session)?.permissions;

    if (session === null || session.state === 'ended') {
      return refuse('This session has ended.');
    }

    if ((session.launchId ?? null) !== launch) {
      return refuse(SESSION_RELAUNCHED);
    }

    if (permissions === undefined) {
      return refuse('This session has no permission prompts.');
    }

    const reservation = await this.deps.input.reserve(session.id, launch, 'answer');

    if ('refused' in reservation) {
      return refuse(reservation.refused);
    }

    try {
      const moved = scope.recheck();

      if (moved !== null) {
        return moved;
      }

      // Checked before the provider writes and before each key: the lane is still the answer's, the page still shows the session, and it runs the
      // launch the page answered.
      const check = (): string | null => {
        const now = this.deps.session(session.id);

        return !reservation.current() ? SUPERSEDED : scope.recheck() !== null ? 'The page shows another conversation now.' : now === null || now.state === 'ended' ? 'This session has ended.' : (now.launchId ?? null) !== launch ? SESSION_RELAUNCHED : null;
      };
      // Line breaks become spaces, since a terminal's field would take one as its answer.
      const words = reason?.replace(/\s*\r?\n\s*/g, ' ').trim();
      let out: AnswerOut;

      try {
        out = await permissions.answer(session, requestId, { decision, ...(words === undefined || words === '' ? {} : { reason: words }) }, this.deps.device(scope.key), { check, reserve: async () => reservation });
      } catch (error) {
        return refuse(error instanceof Error ? error.message : String(error));
      }

      if (out.out === 'keys') {
        let outcome: StepsOutcome = 'partial';

        try {
          outcome = await this.#press(session, out, permissions.screen?.bind(permissions), check);
        } finally {
          // Every staged answer reports one outcome, a failed screen check too; unknown counts as partial.
          out.wrote(outcome);
        }

        if (outcome !== 'confirmed') {
          this.deps.log(`session ${session.id}: the page's answer to permission request ${requestId} stopped ${outcome === 'none' ? 'before its first key' : 'partway'}`);
          return refuse(outcome === 'none' ? ELSEWHERE : STALLED);
        }
      }

      this.deps.log(`session ${session.id}: the page answered permission request ${requestId}`);
      return { status: 200, body: { answered: true } };
    } finally {
      reservation.release();
      this.deps.changed();
    }
  }

  /**
   * Writes a staged answer's steps. The first goes only to a screen that shows the request's prompt; each later one only to the very screen on which
   * the step before was seen to take, by its revision, so a screen that changed in between refuses it. Before each, `check` holds and no key was
   * typed in a terminal in the last `TYPING_PAUSE_MS` or since the answer began. After each, it reads the screen, without writing, until the step's
   * `took` says it took, for up to `STEP_TOOK_MS`. Any other result, an unreadable screen too, stops the answer for good.
   */
  async #press(session: Session, out: Extract<AnswerOut, { out: 'keys' }>, screen: ((session: Session) => Promise<AnswerScreen | null>) | undefined, check: () => string | null): Promise<StepsOutcome> {
    const began = this.deps.now();
    const typed = (read: AnswerScreen) => read.keyAt !== null && (read.keyAt >= began || this.deps.now() - read.keyAt < TYPING_PAUSE_MS);
    let written = 0;

    if (screen === undefined) {
      return 'none';
    }

    let shown: AnswerScreen | null = await screen(session).catch(() => null);

    if (shown === null || shown.promptId !== out.promptId) {
      return 'none';
    }

    for (const step of out.steps) {
      if (check() !== null || typed(shown)) {
        break;
      }

      try {
        await this.deps.input.write(session.id, step.data, shown.rev);
      } catch (error) {
        // A write the holder refused wrote nothing; any other failure may have written it.
        written += error instanceof NotWritten ? 0 : 1;
        break;
      }

      written++;
      shown = await this.#took(session, step.took, screen, typed);

      if (shown === null) {
        break;
      }

      if (written === out.steps.length) {
        return 'confirmed';
      }
    }

    return written === 0 ? 'none' : 'partial';
  }

  /**
   * The screen on which the step is seen to take, read within `STEP_TOOK_MS` without writing; null once a read fails, shows a key typed in a
   * terminal or cannot tell, or the time runs out.
   */
  async #took(session: Session, took: (rows: readonly string[]) => boolean | 'ambiguous', screen: (session: Session) => Promise<AnswerScreen | null>, typed: (read: AnswerScreen) => boolean): Promise<AnswerScreen | null> {
    const until = this.deps.now() + STEP_TOOK_MS;

    for (;;) {
      const read = await screen(session).catch(() => null);

      if (read === null || typed(read)) {
        return null;
      }

      let result: boolean | 'ambiguous';

      try {
        result = took(read.rows);
      } catch {
        return null;
      }

      if (result !== false) {
        return result === true ? read : null;
      }

      if (this.deps.now() >= until) {
        return null;
      }

      await (this.deps.sleep?.(STEP_READ_MS) ?? new Promise((resolve) => setTimeout(resolve, STEP_READ_MS)));
    }
  }
}

/** The `permission-answer` route, for the page's current session only: an earlier session's view shows no permission card. */
export function permissionAnswerRoutes(answers: PermissionAnswers): RouteHandler[] {
  return [
    handleSessionRoute(PERMISSION_ANSWER, async (input, scope) => answers.answer(scope, input), {
      before: ({ opId }, { key }) => answers.answered(key, opId),
      refused: (why, { key }, { opId }) => answers.remember(key, opId, why),
    }),
  ];
}
