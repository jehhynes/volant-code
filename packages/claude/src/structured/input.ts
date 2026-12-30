import { t } from '@volant/shared/language/serverTexts';
import { HolderError } from '@volant/holder';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { DeliveryOutcome, InterruptGuard, ModelSwitch, ResolveGuard, SendGuard } from '@volant/domain/contract/conversation';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Session } from '@volant/domain/model';
import { endSentence } from '@volant/domain/sentence';
import { isQuestion } from './requests.js';
import { initializeAnswer } from './stream.js';

/** The background work of a session, such as `2 background tasks run and 1 wakeup is scheduled`. */
export function backgroundWords(tasks: number, crons: number): string {
  const parts = [...(tasks > 0 ? [t('claude.work.tasks.status', { count: tasks })] : []), ...(crons > 0 ? [t('claude.work.wakeups.status', { count: crons })] : [])];

  return parts.length < 2 ? parts.join('') : t('common.namesAnd.label', { first: parts[0]!, last: parts[1]! });
}

/** A control request's error answer as the chip shows it: its explanation and its code, such as "Unable to validate model (check_failed)". */
const refusal = (answer: Record<string, unknown>): string =>
  [answer['error'], answer['error_code']].filter((one) => typeof one === 'string' && one !== '').map((one, index) => (index === 0 ? one : `(${String(one)})`)).join(' ') || t('claude.noReason.error');

/** A JSON object's fields, or none for anything else. */
const object = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
import { userLine } from './runner.js';
import { CONTROL_MS, SETTLE_MS } from './live.js';
import type { Live, StructuredSessions } from './live.js';
import type { ToolRequest } from './stream.js';
import type { PermissionEnd } from '@volant/domain/contract/permission';
import { permissionModeName } from '../settings.js';

/** How long a structured send waits for the CLI to queue or start its message before its delivery is uncertain (§6). */
export const ACCEPT_MS = 10_000;

/** The UUID a message's line carries: its Volant Code ID without the `m-` prefix (§6, revision 9). */
export function messageUuid(messageId: string): string {
  return messageId.replace(/^m-/, '');
}

/** The message a line's UUID names (`messageUuid`). */
const messageId = (uuid: string): string => `m-${uuid}`;

export interface StructuredInputPorts {
  sessions: StructuredSessions;
  session(id: string): Session | null;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/**
 * Messages, answers and interrupts written to structured legs through the holder (§6, §8). Nothing is ever written twice: a message whose write
 * or acceptance is not confirmed is `uncertain`, an interrupt past its deadline has an unknown outcome, and only the operator's answer writes a
 * `control_response`.
 */
export class StructuredInput {
  constructor(private readonly ports: StructuredInputPorts) {}

  /** The followed launch the session runs under now, or null. */
  #live(session: Pick<Session, 'id' | 'launchId'>): Live | null {
    const live = this.ports.sessions.live(session.id);

    return live !== undefined && live.launch === session.launchId && live.tail !== null && live.exited === null ? live : null;
  }

  async send(session: Session, message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: SendGuard): Promise<void> {
    const reservation = await guard.reserve();

    if ('refused' in reservation) {
      done({ delivery: 'not-sent', error: reservation.refused });
      return;
    }

    try {
      const why = guard.check();
      const current = this.ports.session(session.id) ?? session;
      const live = why === null ? this.#live(current) : null;

      if (why !== null || live === null) {
        done({ delivery: 'not-sent', error: why ?? t('claude.notFollowedSend.error') });
        return;
      }

      // An open permission prompt holds the message, which Claude would otherwise queue behind it.
      const hold = guard.blocked?.() ?? null;

      if (hold !== null) {
        done({ delivery: 'held', hold });
        return;
      }

      const uuid = messageUuid(message.id);

      // Stored before the write, so a restart during it leaves a message `resolve` settles as uncertain, never one it may send again.
      guard.pasting?.(this.ports.now());

      try {
        await this.ports.sessions.write(live, userLine(uuid, text));
      } catch (error) {
        const unwritten = error instanceof HolderError && (error.refused || error.notSent);

        done(unwritten ? { delivery: 'not-sent', error: error.message } : { delivery: 'uncertain', error: `${endSentence(t('claude.messageUnconfirmed.error', { why: (error as Error).message }))} ${t('claude.checkMessage.note')}` });
        return;
      }

      const accepted = await this.ports.sessions.accepted(live, uuid, ACCEPT_MS);

      done(accepted === null ? { delivery: 'uncertain', error: t('claude.messageSlow.error', { seconds: String(ACCEPT_MS / 1000) }) } : { delivery: 'sent' });
    } finally {
      reservation.release();
    }
  }

  /**
   * A message a stopped server left open: sent when the stream shows the CLI took it, else uncertain, since it may have; never written again. One
   * the server never started writing was not sent.
   */
  resolve(message: ConversationMessage, done: (outcome: DeliveryOutcome) => void): void {
    if (message.pastedAt === null) {
      done({ delivery: 'not-sent', error: t('claude.restartedUnsent.error') });
      return;
    }

    const live = this.ports.sessions.live(message.sessionId);

    done(live?.reader.commands.has(messageUuid(message.id)) === true ? { delivery: 'sent' } : { delivery: 'uncertain', error: t('claude.restarted.error') });
  }

  /**
   * Writes the operator's answer to an open request, the `control_response` that `line` makes of it, under the server's `answer` reservation of
   * the session's input, which the caller holds; returns the request, with the end Claude's own evidence gave it during the write, as a cancel
   * does, or throws why not. Only this writes a `control_response` for a request (§8), and never twice: a write whose outcome is unknown leaves the
   * request unanswerable.
   */
  async answer(session: Session, id: string, line: (request: ToolRequest) => object): Promise<{ request: ToolRequest; superseded: PermissionEnd | null }> {
    const live = this.#live(this.ports.session(session.id) ?? session);
    const request = live?.reader.requests.get(id);

    if (live === null || request === undefined || request.settled || request.answered) {
      throw new Error(t('claude.requestGone.error'));
    }

    const why = request.unknown ?? live.uncertain;

    if (why !== null) {
      throw new Error(why);
    }

    const answer = line(request);

    // Claude may read the answer and run the tool before the write returns: an end read meanwhile waits for the write's outcome.
    request.answering = true;

    try {
      await this.ports.sessions.write(live, answer);
    } catch (error) {
      if (!(error instanceof HolderError && (error.refused || error.notSent))) {
        request.unknown = t('claude.answerUnknown.error', { why: (error as Error).message });
      }

      this.ports.sessions.answered(live, request, false);
      this.ports.sessions.changed(live);
      throw error;
    }

    live.reader.answer(id);

    const superseded = this.ports.sessions.answered(live, request, true);

    this.ports.sessions.changed(live);
    return { request, superseded };
  }

  /**
   * Interrupt (§6, D3): ends the running turn. The operator's queued messages are canceled first, each alone, since `cancel_queued` would drop
   * other sessions' too; one canceled is `dropped`, and one Claude cannot cancel still runs. Resolves once the interrupt's answer, the turn's
   * `result` and its command's `cancelled` have all arrived. Past a deadline the outcome is unknown and shown, never retried.
   */
  async interrupt(session: Session, guard: InterruptGuard): Promise<string | null> {
    const reservation = await guard.reserve();

    if ('refused' in reservation) {
      return reservation.refused;
    }

    try {
      const why = guard.check();
      const live = why === null ? this.#live(this.ports.session(session.id) ?? session) : null;

      if (why !== null || live === null) {
        return why ?? t('claude.notFollowedSend.error');
      }

      // An interrupt also withdraws a background agent's open request, after the main turn ended.
      if (!live.reader.inTurn && live.reader.open().length === 0) {
        return t('session.noTurnRuns.error');
      }

      if (live.reader.interrupt !== null) {
        return t('claude.interruptComing.error');
      }

      try {
        for (const [uuid, command] of live.reader.unfinished()) {
          if (command.consumed || guard.returns?.(messageId(uuid)) !== true) continue;
          await this.ports.sessions.control(live, { subtype: 'cancel_async_message', message_uuid: uuid }, CONTROL_MS).catch((error: Error) => this.ports.log(`session ${session.id}: a queued message was not canceled: ${error.message}`, 'warn'));
        }

        const answer = object((await this.ports.sessions.control(live, { subtype: 'interrupt' }, CONTROL_MS, (requestId) => live.reader.interrupting(requestId)))['response']);
        await this.ports.sessions.until(live, () => live.reader.settled(), SETTLE_MS, t('claude.interruptSlow.error', { seconds: String(SETTLE_MS / 1000) }));

        const queued = object(answer['response'])['still_queued'];

        if (Array.isArray(queued) && queued.some((uuid) => guard.returns?.(messageId(String(uuid))) === true)) return t('claude.interruptKept.error');
      } catch (error) {
        return (error as Error).message;
      } finally {
        live.reader.clearInterrupt();
        this.ports.sessions.changed(live);
      }

      return null;
    } finally {
      reservation.release();
    }
  }

  permissionMode(session: Session): string | null {
    const mode = this.#live(session)?.reader.permissionMode ?? null;
    return mode === null ? null : permissionModeName(mode);
  }

  async setPermissionMode(session: Session, mode: string): Promise<void> {
    const live = this.#live(session);
    if (live === null) throw new Error(t('claude.notFollowedSend.error'));
    if (live.reader.open().some((request) => !isQuestion(request))) throw new Error(t('session.answerPermissionFirst.error'));
    const answer = object((await this.ports.sessions.control(live, { subtype: 'set_permission_mode', mode }))['response']);
    if (answer['subtype'] !== 'success') throw new Error(t('claude.modeRefused.error', { mode, why: refusal(answer) }));
    live.reader.permissionMode = mode;
  }

  /**
   * Switches the followed launch's model and effort (M192), holding the session's input like an answer: `set_model`, whose error answer is a
   * refusal with its code, then `apply_flag_settings` with the effort (null, for a model that takes none, clears it). Each applies from the next turn, also mid-turn. `switched` hears what Claude took, once, even when the effort then
   * failed; a request past its deadline has an unknown outcome and is never sent again. Throws why not.
   */
  async switchModel(session: Session, to: ModelSwitch, guard: ResolveGuard, switched: (applied: ModelSwitch, resolved: string | null) => void): Promise<void> {
    const reservation = await guard.reserve();

    if ('refused' in reservation) {
      throw new Error(reservation.refused);
    }

    const applied: ModelSwitch = {};
    let resolved: string | null = null;

    try {
      const why = guard.check();
      const current = this.ports.session(session.id) ?? session;
      const live = why === null ? this.#live(current) : null;

      if (why !== null || live === null) {
        throw new Error(why ?? t('claude.notFollowedSend.error'));
      }

      if (to.model !== undefined) {
        const answer = object((await this.ports.sessions.control(live, { subtype: 'set_model', model: to.model.id }))['response']);

        if (answer['subtype'] !== 'success') {
          throw new Error(t('claude.modelRefused.error', { model: to.model.id, why: refusal(answer) }));
        }

        applied.model = to.model;
        resolved = typeof object(answer['response'])['model'] === 'string' ? (object(answer['response'])['model'] as string) : null;
      }

      if (to.effort !== undefined) {
        const recheck = guard.check();

        if (recheck !== null) throw new Error(recheck);

        const answer = object((await this.ports.sessions.control(live, { subtype: 'apply_flag_settings', settings: { effortLevel: to.effort } }))['response']);

        if (answer['subtype'] !== 'success') {
          throw new Error(t('claude.effortRefused.error', { effort: to.effort ?? 'none', why: refusal(answer) }));
        }

        applied.effort = to.effort;
      }
    } finally {
      if (Object.keys(applied).length > 0) switched(applied, resolved);
      reservation.release();
    }
  }

  /**
   * Before a Stop ends the launch: a running turn or queued message gets an interrupt with `cancel_queued`, so queued messages are `cancelled`
   * and become not-sent (§6 Stop); its outcome is only logged. The exit that follows ends nothing.
   */
  async beforeStop(sessionId: string, launch: string): Promise<void> {
    const live = this.ports.sessions.live(sessionId);

    if (live === undefined || live.launch !== launch) {
      return;
    }

    live.expectExit = true;

    if (live.tail === null || live.exited !== null || (!live.reader.inTurn && live.reader.unfinished().length === 0)) {
      return;
    }

    try {
      await this.ports.sessions.control(live, { subtype: 'interrupt', cancel_queued: true }, CONTROL_MS);
    } catch (error) {
      this.ports.log(`session ${sessionId}: the interrupt before its stop failed: ${(error as Error).message}`, 'warn');
    }
  }

  /**
   * Why an idle release must wait; null only when the session's own launch, followed, shows a quiet point and a fresh `initialize` answers idle,
   * nothing pending and no background tasks or wakeups, which ending the process would drop (D4).
   */
  async releaseRefusal(sessionId: string, launch: string): Promise<string | null> {
    const live = this.ports.sessions.live(sessionId);

    if (live === undefined || live.launch !== launch || live.tail === null || live.exited !== null) {
      return t('claude.notFollowedIdle.error');
    }

    const busy = live.reader.busy();

    if (busy !== null) {
      return busy;
    }

    try {
      const answer = initializeAnswer(await this.ports.sessions.control(live, { subtype: 'initialize' }));

      if (answer === null) return t('claude.stateUnknown.error');
      if (answer.state !== 'idle' || answer.pending.length > 0) return t('harness.turnRuns.error');
      return answer.background > 0 || answer.crons > 0 ? backgroundWords(answer.background, answer.crons) : null;
    } catch (error) {
      return (error as Error).message;
    }
  }
}
