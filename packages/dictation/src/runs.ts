// The server module's side of the dictations: each step's audio goes to the recognizer's connection for its dictation, and the step is answered
// with the words heard so far. What a connection says and how its words settle is the plugin's (`Recognizer`).
import type { PluginPorts, PluginInstance } from '@volant/core';
import type { Answer, Heard, Step } from './protocol.js';

/** How long the recognizer may take to accept a connection, and to give its last words, inside the 15 s a plugin's route has. */
export const OPEN_MS = 5_000;
export const LAST_WORDS_MS = 9_000;
/** How long a dictation is kept without a step, longer than the page goes on trying (`GIVE_UP_MS`), so a step sent again still finds its answer. */
export const IDLE_MS = 60_000;

export const LOST = 'Dictation stopped: Volant Code lost the connection to the dictation.';

/** What a connection tells its dictation. After the first of `done`, `failed` and `closed`, the rest change nothing. */
export interface ConnectionEvents {
  /** It takes audio. */
  accepted(): void;
  /** It gave its last words. */
  done(): void;
  /** The dictation cannot go on, for this reason, which the operator reads: never an address or a message that may hold a key. */
  failed(said: string): void;
  /** The connection ended by itself. Before `accepted`, another computer may take the dictation. */
  closed(): void;
}

/** One dictation's connection to the recognizer. */
export interface Connection {
  /** Audio: 16-bit little-endian mono PCM at `RATE`. */
  send(audio: Buffer): void;
  /** No more audio comes; `done` follows the last words. */
  end(): void;
  close(): void;
  /** The phrases that will not change, then the words that may. */
  words(): Pick<Heard, 'closed' | 'open'>;
}

export interface Recognizer {
  /** What the messages call it, such as `the speech server`. */
  readonly name: string;
  /** Said when nothing accepted the connection. */
  readonly down: string;
  /** Why it cannot be used here at all, such as an address or a key missing, so another computer is asked; null when it can. */
  unset(): string | null;
  connect(events: ConnectionEvents, options: { language: string | undefined }): Connection;
}

interface Run {
  readonly connection: Connection;
  /** Settles once the recognizer accepted the connection, or did not. */
  readonly opened: Promise<void>;
  /** Settles once it gave its last words or the dictation failed. */
  readonly finished: Promise<void>;
  /** Nothing accepted the connection. */
  down: boolean;
  ended: boolean;
  done: boolean;
  error: string | null;
  /** The last step taken, and its answer, which the same step sent again gets. */
  seq: number;
  answer: Promise<Answer>;
  idle: ReturnType<typeof setTimeout> | undefined;
}

export function dictationRuns(recognizer: Recognizer) {
  const runs = new Map<string, Run>();

  const drop = (id: string): void => {
    const run = runs.get(id);

    runs.delete(id);
    clearTimeout(run?.idle);
    run?.connection.close();
  };
  const heard = (run: Run): Heard => ({ ...run.connection.words(), done: run.done, ...(run.error === null ? {} : { error: run.error }) });

  const open = (language: string | undefined): Run => {
    let accept!: () => void;
    let finish!: () => void;
    let live = false;
    const opened = new Promise<void>((resolve) => (accept = resolve));
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const fail = (said: string): void => {
      if (run.done || run.error !== null) return;
      clearTimeout(late);
      run.error = said;
      accept();
      finish();
    };
    const closed = (): void => {
      if (run.done || run.error !== null) return;
      run.down = !live;
      fail(live ? `Dictation stopped: ${recognizer.name} ended the connection.${run.ended ? ' The last words may be missing.' : ''}` : recognizer.down);
    };
    const connection = recognizer.connect(
      {
        accepted: () => {
          if (run.error !== null) return;
          live = true;
          clearTimeout(late);
          accept();
        },
        done: () => {
          if (run.error !== null) return;
          run.done = true;
          finish();
        },
        failed: fail,
        closed,
      },
      { language },
    );
    const run: Run = { connection, opened, finished, down: false, ended: false, done: false, error: null, seq: -1, answer: Promise.reject(new Error('no step yet')), idle: undefined };
    const late = setTimeout(() => {
      closed();
      connection.close();
    }, OPEN_MS);

    run.answer.catch(() => undefined);
    return run;
  };

  const take = async (run: Run, step: Step): Promise<Answer> => {
    await run.opened;
    // Nothing was heard yet, so another computer that reaches a recognizer can take the dictation.
    if (run.down) return { error: run.error!, why: 'down' };

    if (run.error === null && step.audio !== '') run.connection.send(Buffer.from(step.audio, 'base64'));

    if (run.error === null && step.end) {
      run.ended = true;
      run.connection.end();

      let late: ReturnType<typeof setTimeout> | undefined;

      await Promise.race([run.finished, new Promise((resolve) => (late = setTimeout(resolve, LAST_WORDS_MS)))]);
      clearTimeout(late);
      if (!run.done) run.error ??= `Dictation stopped: ${recognizer.name} did not finish in time. The last words may be missing.`;
      run.connection.close();
    }

    return heard(run);
  };

  return {
    async step(step: Step): Promise<Answer> {
      let run = runs.get(step.run);

      if (run === undefined && step.seq === 0) {
        const unset = recognizer.unset();

        if (unset !== null) return { error: unset, why: 'unset' };
        run = open(step.language);
        runs.set(step.run, run);
      }

      if (run === undefined || (step.seq !== run.seq && step.seq !== run.seq + 1)) {
        return { error: LOST, why: 'lost' };
      }

      clearTimeout(run.idle);
      run.idle = setTimeout(() => drop(step.run), IDLE_MS);

      if (step.seq === run.seq + 1) {
        run.seq = step.seq;
        run.answer = take(run, step);
      }

      return run.answer;
    },
    cancel: drop,
    stop: () => {
      for (const id of [...runs.keys()]) drop(id);
    },
  };
}

const isStep = (input: unknown): input is Step => {
  const step = input as Partial<Step> | null;

  return (
    typeof step === 'object' && step !== null && typeof step.run === 'string' && step.run.length <= 100 && Number.isSafeInteger(step.seq) && typeof step.audio === 'string' && typeof step.end === 'boolean' && (step.language === undefined || (typeof step.language === 'string' && step.language.length <= 100))
  );
};

/** The server module's instance: the routes the page module's dictations call (provider.ts). */
export function dictationServer(recognizer: Recognizer, log: PluginPorts['log']): PluginInstance {
  const runs = dictationRuns(recognizer);

  return {
    routes: {
      step: async (input) => {
        if (!isStep(input)) throw new Error('Expected {run, seq, audio, end}.');
        return runs.step(input);
      },
      cancel: async (input) => {
        const { run, why } = (input ?? {}) as { run?: unknown; why?: unknown };

        if (typeof run === 'string') runs.cancel(run);
        if (typeof why === 'string') log.warn(why.replace(/[^ -~›]/g, '-').slice(0, 500));
        return null;
      },
    },
    stop: runs.stop,
  };
}
