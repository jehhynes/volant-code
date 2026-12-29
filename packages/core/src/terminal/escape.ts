import { t } from '@volant/shared/language/serverTexts';
import type { Reservation } from '@volant/domain/contract/conversation';
import { NotWritten, TYPING_PAUSE_MS } from '@volant/domain/harnesses/sessionWrites';

/** How long an interrupt waits for the program to show its turn ended after its Esc. */
export const INTERRUPT_WAIT_MS = 10_000;
/** How many fresh screens an interrupt's Esc is tried on, since a program's spinner redraws the screen between a read and a write. */
export const INTERRUPT_TRIES = 10;
/** How often the screen is read again while an interrupt waits. */
const POLL_MS = 200;

/** What an interrupt reads, writes and holds: the session's screen, the holder's revision-checked write and the session's input lane. */
export interface InterruptIo {
  /** The visible screen, or null when the terminal host shows none. */
  snapshot(): Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null } | null>;
  /** Writes only while the screen is still revision `rev`; rejects with `NotWritten` when nothing was written. */
  write(data: string, rev: number): Promise<unknown>;
  check(): string | null;
  reserve(): Promise<Reservation>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** How one terminal program's screen says whether Esc may end its turn. */
export interface EscapeRules<S> {
  /** The program's name in refusals, such as `Claude Code`. */
  program: string;
  /** What its screen shows while Esc ends its turn, such as `esc to interrupt`. */
  runningText: string;
  read(snapshot: { data: string; cols: number; rows: number }): Promise<S>;
  /** Why Esc must not go on this screen, such as a prompt or a draft it would take instead, or `noTurn`; null when it may. */
  refusal(screen: S): string | null;
  /** Whether the screen still shows the turn running. */
  running(screen: S): boolean;
}

/**
 * Ends a terminal session's turn as one Esc in its console does: under the session's input lane, written only on a screen whose `refusal` is null
 * and with no key typed in a terminal in the last `TYPING_PAUSE_MS`. It never sends a second Esc, and holds the lane until the screen no longer
 * shows the turn running, so another interrupt finds no turn. Resolves why not, or null.
 */
export async function escapeOnce<S>(io: InterruptIo, rules: EscapeRules<S>): Promise<string | null> {
  const reservation = await io.reserve();

  if ('refused' in reservation) {
    return reservation.refused;
  }

  const read = async (): Promise<{ refused: string } | { rev: number; keyAt: number | null; screen: S }> => {
    const why = reservation.current() ? io.check() : t('harness.superseded.error');
    const snapshot = why === null ? await io.snapshot() : null;

    return why !== null ? { refused: why } : snapshot === null ? { refused: t('harness.esc.noScreen.error') } : { rev: snapshot.rev, keyAt: snapshot.keyAt, screen: await rules.read(snapshot) };
  };

  try {
    for (let tries = 1; ; tries++) {
      const found = await read();

      if ('refused' in found) {
        return found.refused;
      }

      const why = rules.refusal(found.screen) ?? (found.keyAt !== null && io.now() - found.keyAt < TYPING_PAUSE_MS ? t('session.prompt.keyTyped.error') : null);

      if (why !== null) {
        return why;
      }

      // A Stop may have taken the lane, or the session ended, while the screen was read.
      const now = reservation.current() ? io.check() : t('harness.superseded.error');

      if (now !== null) {
        return now;
      }

      try {
        await io.write('\u001b', found.rev);
        break;
      } catch (error) {
        if (!(error instanceof NotWritten)) {
          return t('harness.esc.unknown.error', { program: rules.program, why: (error as Error).message });
        }

        if (tries >= INTERRUPT_TRIES) {
          return t('harness.esc.redrawing.error', { program: rules.program });
        }
      }
    }

    for (const until = io.now() + INTERRUPT_WAIT_MS; io.now() < until; ) {
      await io.sleep(POLL_MS);

      const found = await read();

      if ('refused' in found) {
        return found.refused;
      }

      if (!rules.running(found.screen)) {
        return null;
      }
    }

    return t('harness.esc.stillRuns.error', { program: rules.program, text: rules.runningText, seconds: String(INTERRUPT_WAIT_MS / 1000) });
  } finally {
    reservation.release();
  }
}
