/** Why nothing more was written for an operation that no longer holds its session's lane. */
export const SUPERSEDED = 'The session was stopped or changed meanwhile, so nothing more was written to it.';

/** No key is written to a session while a key was typed in an attached terminal this recently. */
export const TYPING_PAUSE_MS = 1_500;

/** Thrown by a write to a held session when the holder refused it, so nothing of it reached the session. */
export class NotWritten extends Error {}

/** How long a staged write waits, reading only, for the screen to show a step took. */
export const STEP_TOOK_MS = 1_000;
/** How often it reads the screen meanwhile. */
const STEP_READ_MS = 50;

/** One write of a staged terminal answer, and how the screen must look after it before the next. */
export interface StagedStep {
  /** The bytes to write: a key, or words as one bracketed paste. */
  data: string;
  /** Whether the screen shows the step took; 'ambiguous' when it cannot tell, such as two options with the same label. */
  took(rows: readonly string[]): boolean | 'ambiguous';
}

/** What became of a staged write: nothing written, some written or unknown, or every step seen to take. */
export type StagedOutcome = 'none' | 'partial' | 'confirmed';

/** A screen read for a staged write: its rows, its revision, and when a terminal attached to the session last typed a key. */
export interface StagedScreen {
  rows: readonly string[];
  rev: number;
  keyAt: number | null;
}

/** What a staged write reads and writes: the session's screen, a write the holder takes only at a revision, the caller's checks and its clock. */
export interface StagedPorts<S extends StagedScreen> {
  read(): Promise<S | null>;
  /** Rejects with `NotWritten` when nothing was written. */
  write(data: string, rev: number): Promise<unknown>;
  /** Why nothing more may be written, such as that the operation lost the session's lane; null while it may. */
  check(): string | null;
  now(): number;
  sleep?(ms: number): Promise<void>;
}

/**
 * Writes a staged terminal answer's steps (design §6.2). The first goes only to a screen `ready` accepts; each later one only to the very screen on
 * which the step before was seen to take, by its revision, so a screen that changed in between refuses it. Before each, `check` holds and no key
 * was typed in a terminal in the last `TYPING_PAUSE_MS` or since the write began. After each, it reads the screen, without writing, until the step's
 * `took` says it took, for up to `STEP_TOOK_MS`. Any other result, an unreadable screen too, stops for good.
 */
export async function writeSteps<S extends StagedScreen>(ready: (screen: S) => boolean, steps: readonly StagedStep[], ports: StagedPorts<S>): Promise<StagedOutcome> {
  const began = ports.now();
  const typed = (read: StagedScreen) => read.keyAt !== null && (read.keyAt >= began || ports.now() - read.keyAt < TYPING_PAUSE_MS);
  let written = 0;
  let shown: S | null = await ports.read().catch(() => null);

  if (shown === null || !ready(shown)) {
    return 'none';
  }

  for (const step of steps) {
    if (ports.check() !== null || typed(shown)) {
      break;
    }

    try {
      await ports.write(step.data, shown.rev);
    } catch (error) {
      // A write the holder refused wrote nothing; any other failure may have written it.
      written += error instanceof NotWritten ? 0 : 1;
      break;
    }

    written++;
    shown = await tookOn(step, ports, typed);

    if (shown === null) {
      break;
    }

    if (written === steps.length) {
      return 'confirmed';
    }
  }

  return written === 0 ? 'none' : 'partial';
}

/** The screen on which a step is seen to take, read within `STEP_TOOK_MS` without writing; null once a read fails, shows a typed key or cannot tell, or the time runs out. */
async function tookOn<S extends StagedScreen>(step: StagedStep, ports: StagedPorts<S>, typed: (read: StagedScreen) => boolean): Promise<S | null> {
  const until = ports.now() + STEP_TOOK_MS;

  for (;;) {
    const read = await ports.read().catch(() => null);

    if (read === null || typed(read)) {
      return null;
    }

    let result: boolean | 'ambiguous';

    try {
      result = step.took(read.rows);
    } catch {
      return null;
    }

    if (result !== false) {
      return result === true ? read : null;
    }

    if (ports.now() >= until) {
      return null;
    }

    await (ports.sleep?.(STEP_READ_MS) ?? new Promise((resolve) => setTimeout(resolve, STEP_READ_MS)));
  }
}
