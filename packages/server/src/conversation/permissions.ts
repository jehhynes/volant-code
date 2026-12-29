import { t } from '@volant/shared/language/serverTexts';
import type { ConversationAdapter, HeldInput } from '@volant/domain/contract/conversation';
import type { Session } from '@volant/domain/model';
import { SUPERSEDED } from '@volant/domain/harnesses/sessionWrites';
import { PERMISSION_ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import type { PermissionAnswer } from '@volant/shared/routes/sessionInputRoutes';
import type { SessionScope } from '../access/pageScopes.js';
import { handleSessionRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import { Repeats } from '../routes/repeats.js';
import type { RepeatPorts } from '../routes/repeats.js';

type Reply = ReplyTo<typeof PERMISSION_ANSWER>;

export interface PermissionAnswersDeps {
  session(id: string): Session | null;
  /** The adapter of the session's harness, for one the page can answer; none otherwise. */
  adapter(session: Session): ConversationAdapter | undefined;
  input: Pick<HeldInput, 'reserve'>;
  /** The device that holds a page key, by its label, for the end's note: "this computer" for one with no sign-in. */
  device(key: string): string;
  /** What the page shows of the session changed. */
  changed(): void;
  log(line: string): void;
}

/**
 * The page's answers to permission cards (design §4.3): each takes the session's lane as an answer and is given by the session's harness, which
 * checks it against the request as it has it now and writes it by its own means, each write only while the answer still holds the lane, the page
 * still shows the session and the session runs the launch the page answered.
 */
export class PermissionAnswers {
  constructor(private readonly deps: PermissionAnswersDeps) {}

  /** `permission-answer` (`PERMISSION_ANSWER`); its route answers a repeated `opId` from its durable claim, so it never runs twice. */
  answer(scope: SessionScope, input: PermissionAnswer): Promise<Reply> {
    return this.#answer(scope, input);
  }

  async #answer(scope: SessionScope, { launch, requestId, decision, reason }: PermissionAnswer): Promise<Reply> {
    const refuse = (error: string): Reply => ({ status: 409, body: { error } });
    const session = this.deps.session(scope.sessionId);
    const permissions = session === null ? undefined : this.deps.adapter(session)?.permissions;

    if (session === null || session.state === 'ended') {
      return refuse(t('session.ended.error'));
    }

    if ((session.launchId ?? null) !== launch) {
      return refuse(t('session.restartedWhileTyping.error'));
    }

    if (permissions === undefined) {
      return refuse(t('session.noPermissionPrompts.error'));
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

      // Checked before the harness writes and before each key: the lane is still the answer's, the page still shows the session, and it runs the
      // launch the page answered.
      const check = (): string | null => {
        const now = this.deps.session(session.id);

        return !reservation.current() ? SUPERSEDED : scope.recheck() !== null ? t('session.pageMoved.error') : now === null || now.state === 'ended' ? t('session.ended.error') : (now.launchId ?? null) !== launch ? t('session.restartedWhileTyping.error') : null;
      };
      try {
        await permissions.answer(session, requestId, { decision, ...(reason === undefined || reason.trim() === '' ? {} : { reason }) }, this.deps.device(scope.key), { check });
      } catch (error) {
        return refuse(error instanceof Error ? error.message : String(error));
      }

      this.deps.log(`session ${session.id}: the page answered permission request ${requestId}`);
      return { status: 200, body: { answered: true } };
    } finally {
      reservation.release();
      this.deps.changed();
    }
  }
}

/**
 * The `permission-answer` route, for the page's current session and its work item's child sessions: an earlier session's view shows no permission card. A repeat of an
 * `opId` from the same sign-in gets the first answer, after a reconnect or a server restart too, and is refused for other input or when a restart
 * left the first one's outcome unknown, so an answer is never sent twice.
 */
export function permissionAnswerRoutes(answers: Pick<PermissionAnswers, 'answer'>, ports: RepeatPorts): RouteHandler[] {
  const repeats = new Repeats<{ answered: true }>('permission-answer', ports);

  return [
    handleSessionRoute(PERMISSION_ANSWER, (input, scope) =>
      repeats.run(scope.key, input.opId, [input.sessionId, input.launch, input.requestId, input.decision, input.reason ?? null], () => answers.answer(scope, input)),
      { child: true },
    ),
  ];
}
