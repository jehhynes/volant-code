import { bracketedPaste, screenLines } from '@volant/core/terminal/screenLines';
import { escapeOnce } from '@volant/core/terminal/escape';
import type { InterruptIo } from '@volant/core/terminal/escape';
import type { DeliveryOutcome, Reservation, SendGuard } from '@volant/domain/contract/conversation';
import type { MessageHold } from '@volant/domain/contract/permission';
import { NotWritten, SUPERSEDED, TYPING_PAUSE_MS } from '@volant/domain/harnesses/sessionWrites';
import type { LogLevel } from '@volant/domain/contract/log';
import { readScreen } from './screen.js';
import type { AgyScreen } from './screen.js';

/** How often a waiting message reads the screen again. */
export const GUARD_POLL_MS = 200;
/** The gap between the paste and its Enter, as a paste written with its Enter can lose the Enter. */
export const PASTE_SETTLE_MS = 100;
/** How long after its Enter a message waits for its `USER_INPUT` step. */
export const CONFIRM_MS = 15_000;
/** How long the first message to a launch waits for `agy` to draw its input box, as a resumed process draws it only once it reads input. */
export const INPUT_BOX_WAIT_MS = 60_000;

/** A typed message whose step never showed: it may have reached `agy`, so it is not typed again. */
export const UNCONFIRMED = 'Volant Code could not confirm that Antigravity received the message. Check the Console before sending it again.';

/**
 * The text as it is pasted: line breaks kept, other control characters removed, so no character of it is taken as a key. Bracketed paste keeps
 * its line breaks in one message (AG19).
 */
export function pasteText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .trim();
}

/** Why typing holds back a message for the operator, from the screen: a prompt open, or a draft in the input box; null when neither. */
export function operatorHold(screen: AgyScreen): string | null {
  return screen.waits !== null ? 'a prompt is open in the terminal' : screen.draft !== '' ? "the terminal's input box holds a draft" : null;
}

/** Why typing waits now: a turn runs, or the input box is not ready for a message; null when it may paste. */
export function notReady(screen: AgyScreen, keyAt: number | null, now: number): string | null {
  if (screen.turn) return 'Antigravity is in its turn';
  if (!screen.box || !screen.ready) return 'Antigravity has not shown an empty input box';

  return keyAt !== null && now - keyAt < TYPING_PAUSE_MS ? 'a key was typed in a terminal' : null;
}

export interface AgyInputDeps {
  /** The session's visible screen and its revision; rejects when the holder shows none. */
  snapshot(): Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null } | null>;
  /** With `ifRev`, writes only while the screen is still that revision; rejects with `NotWritten` when nothing was written. */
  write(data: string, ifRev?: number): Promise<{ rev: number }>;
  /** Whether the session's transcript has a message with these words written at or after `since`. */
  confirmed(text: string, since: number): boolean;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(line: string, level?: LogLevel): void;
}

/**
 * One session's typed messages, one at a time in the order they came (plan, guarded delivery). A message waits while a turn runs and until the
 * input box shows; a prompt or a draft hands it back to the server's queue as held; under the server's reservation the screen is read again and
 * the paste written only on that same screen; it is pasted then submitted with `\r`, and counted sent once its `USER_INPUT` step shows. A delivery
 * that wrote anything but was not confirmed settles as uncertain and is never typed again.
 */
export class AgyInput {
  #tail: Promise<void> = Promise.resolve();
  #held = 0;
  #seq = 0;

  constructor(
    readonly sessionId: string,
    private readonly deps: AgyInputDeps,
  ) {}

  send(text: string, done: (outcome: DeliveryOutcome) => void, guard: Pick<SendGuard, 'check' | 'reserve' | 'pasting' | 'blocked'>): Promise<void> {
    const seq = ++this.#seq;
    const run = this.#tail.then(() => this.#type(seq, pasteText(text), guard)).then(done, (error: unknown) => done({ delivery: 'not-sent', error: String(error) }));

    this.#tail = run;

    return run;
  }

  async #read(): Promise<{ screen: AgyScreen; rev: number; keyAt: number | null } | null> {
    const snapshot = await this.deps.snapshot();

    return snapshot === null ? null : { screen: readScreen((await screenLines(snapshot)).drawn), rev: snapshot.rev, keyAt: snapshot.keyAt };
  }

  async #type(seq: number, text: string, guard: Pick<SendGuard, 'check' | 'reserve' | 'pasting' | 'blocked'>): Promise<DeliveryOutcome> {
    // A message queued behind one handed back goes back too, so the server's queue keeps their order.
    if (seq <= this.#held) return { delivery: 'held', hold: { on: 'queue' } };

    const hold = (reason: MessageHold): DeliveryOutcome => ((this.#held = this.#seq), { delivery: 'held', hold: reason });
    const since = this.deps.now();
    let logged: string | null = null;

    for (;;) {
      const why = guard.check();

      if (why !== null) return { delivery: 'not-sent', error: why };

      const read = await this.#read().catch(() => null);

      if (read === null) return { delivery: 'not-sent', error: 'The terminal host did not show the screen, so the message was not typed.' };

      const operator = operatorHold(read.screen);

      if (operator !== null) return hold({ on: 'session', reason: operator });

      // A turn holds the message back for the server's queue, which sends it again; mid-turn typing is not measured yet.
      if (read.screen.turn) return hold({ on: 'session', reason: 'Antigravity is in its turn' });

      const waits = notReady(read.screen, read.keyAt, this.deps.now());

      if (waits === null) {
        const reservation = await guard.reserve();

        if ('refused' in reservation) return { delivery: 'not-sent', error: reservation.refused };

        try {
          const outcome = await this.#under(reservation, text, guard);

          if (outcome !== null) return outcome;
        } finally {
          reservation.release();
        }
      } else {
        if (waits !== logged) this.deps.log(`session ${this.sessionId}: your message waits: ${waits}`);
        logged = waits;

        if (this.deps.now() - since >= INPUT_BOX_WAIT_MS) {
          return { delivery: 'not-sent', error: `Antigravity did not show an empty input box within ${INPUT_BOX_WAIT_MS / 1000} seconds, so the message was not sent. Check the Console and send it again.` };
        }
      }

      await this.deps.sleep(GUARD_POLL_MS);
    }
  }

  /** Under the reservation: reads the screen again and pastes only on it; null to wait again, when the screen changed or holds back the message. */
  async #under(reservation: Exclude<Reservation, { refused: string }>, text: string, guard: Pick<SendGuard, 'check' | 'pasting' | 'blocked'>): Promise<DeliveryOutcome | null> {
    const check = () => (reservation.current() ? guard.check() : SUPERSEDED);
    const read = await this.#read().catch(() => null);
    const why = check();

    if (why !== null) return { delivery: 'not-sent', error: why };
    if (read === null || notReady(read.screen, read.keyAt, this.deps.now()) !== null || operatorHold(read.screen) !== null) return null;

    const blocked = guard.blocked?.() ?? null;

    if (blocked !== null) return { delivery: 'held', hold: blocked };

    const pastedAt = this.deps.now();

    try {
      guard.pasting?.(pastedAt);
      await this.deps.write(bracketedPaste(text), read.rev);
    } catch (error) {
      if (error instanceof NotWritten) return null;

      return { delivery: 'uncertain', error: `${UNCONFIRMED} ${(error as Error).message}` };
    }

    try {
      await this.deps.sleep(PASTE_SETTLE_MS);

      const after = check();

      // The paste is in the input box but the session can no longer take it; it is not submitted.
      if (after !== null) return { delivery: 'uncertain', error: `${UNCONFIRMED} ${after}` };

      await this.deps.write('\r');
    } catch (error) {
      return { delivery: 'uncertain', error: `${UNCONFIRMED} ${(error as Error).message}` };
    }

    for (const until = this.deps.now() + CONFIRM_MS; this.deps.now() < until; ) {
      if (this.deps.confirmed(text, pastedAt)) return { delivery: 'sent' };

      await this.deps.sleep(GUARD_POLL_MS);
    }

    if (this.deps.confirmed(text, pastedAt)) return { delivery: 'sent' };

    this.deps.log(`session ${this.sessionId}: a typed message has no USER_INPUT step after ${CONFIRM_MS / 1000} seconds`, 'warn');

    return { delivery: 'uncertain', error: UNCONFIRMED };
  }
}

/**
 * Ends the session's turn with one Esc, as in its Console (AG19): only while the status line says "esc to cancel" and no prompt or draft would take
 * the Esc instead, and never a second, which on an empty box opens Rewind.
 */
export function interruptAgy(io: InterruptIo): Promise<string | null> {
  return escapeOnce(io, {
    program: 'Antigravity',
    runningText: 'esc to cancel',
    read: async (snapshot) => readScreen((await screenLines(snapshot)).drawn),
    refusal: (screen) => (screen.waits !== null ? 'Antigravity shows a prompt. Answer it, or press Esc in the Console.' : !screen.turn ? 'No turn runs.' : null),
    running: (screen) => screen.turn && screen.waits === null,
  });
}
