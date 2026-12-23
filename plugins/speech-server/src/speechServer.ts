// The connection to sherpa-onnx's streaming WebSocket server, one for each dictation: 32-bit float samples at 16 kHz out, and JSON in, for each
// piece of audio it decoded, with the whole text of a segment so far (`text`, `segment`). `Done` ends the audio; the server gives its last words
// and answers `Done!`. The words settle into phrases here, so the server can run without its own endpoint detection, which starts recognition
// again at each pause and loses the first word after it (docs/research/web-page.md, M207).
import type { Answer, Heard, Step } from './protocol.js';

/** How long the server may take to accept a connection, and to give its last words, inside the 15 s a plugin's route has. */
export const OPEN_MS = 5_000;
export const LAST_WORDS_MS = 9_000;
/** How long a dictation is kept without a step, longer than the page goes on trying (`GIVE_UP_MS`), so a step sent again still finds its answer. */
export const IDLE_MS = 60_000;

/** Words that stayed the same this long, over this many messages, are a phrase that will not change. */
export const PHRASE_MS = 1_200;
export const PHRASE_MESSAGES = 3;
/** How long the server may say nothing while it gets audio, for which it answers even in silence. */
export const STALLED_MS = 8_000;

export const LOST = 'Dictation stopped: Volant Code lost it.';
export const NO_ADDRESS = 'Dictation needs a speech server. Set its address in Settings › Plugins › Speech server, on this computer or on another connected one.';

/** The part of a `WebSocket` the connection uses. */
export type Socket = Pick<WebSocket, 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose' | 'onerror'>;

export interface RunsPorts {
  /** The server's address; '' for none. */
  readonly url: string;
  connect(url: string): Socket;
}

interface Run {
  readonly socket: Socket;
  /** Settles once the server accepted the connection, or did not. */
  readonly opened: Promise<void>;
  /** Settles once the server gave its last words or the connection failed. */
  readonly finished: Promise<void>;
  /** Each segment's text so far. */
  readonly segments: string[];
  /** The phrases settled, and how many of the segments' words they hold. */
  readonly phrases: string[];
  settled: number;
  /** When the words last changed, and how many messages since left them the same. */
  changedAt: number;
  same: number;
  /** Since when the server has had audio and said nothing; null while it answers. */
  waitingSince: number | null;
  /** Whether the server accepted the connection. */
  live: boolean;
  ended: boolean;
  done: boolean;
  error: string | null;
  /** The last step taken, and its answer, which the same step sent again gets. */
  seq: number;
  answer: Promise<Answer>;
  idle: ReturnType<typeof setTimeout> | undefined;
}

const wordsOf = (run: Run): string[] => run.segments.join(' ').split(/\s+/).filter(Boolean);
/** Makes the words not settled yet a phrase. */
const settle = (run: Run): void => {
  const words = wordsOf(run);

  if (words.length > run.settled) run.phrases.push(words.slice(run.settled).join(' '));
  run.settled = Math.max(run.settled, words.length);
};

export function speechRuns({ url, connect }: RunsPorts) {
  const runs = new Map<string, Run>();

  const drop = (id: string): void => {
    const run = runs.get(id);

    runs.delete(id);
    clearTimeout(run?.idle);
    run?.socket.close();
  };
  const heard = (run: Run): Heard => ({ closed: [...run.phrases], open: wordsOf(run).slice(run.settled).join(' '), done: run.done, ...(run.error === null ? {} : { error: run.error }) });

  const open = (): Run => {
    const socket = connect(url);
    let accepted!: () => void;
    let finish!: () => void;
    const run: Run = {
      socket,
      opened: new Promise((resolve) => (accepted = resolve)),
      finished: new Promise((resolve) => (finish = resolve)),
      segments: [],
      phrases: [],
      settled: 0,
      changedAt: 0,
      same: 0,
      waitingSince: null,
      live: false,
      ended: false,
      done: false,
      error: null,
      seq: -1,
      answer: Promise.reject(new Error('no step yet')),
      idle: undefined,
    };
    const closed = (): void => {
      if (run.done || run.error !== null) return;

      run.error = !run.live
        ? `Dictation stopped: no speech server answered at ${url}.`
        : `Dictation stopped: the speech server ended the connection.${run.ended ? ' The last words may be missing.' : ''}`;
      accepted();
      finish();
    };
    const late = setTimeout(() => {
      if (run.live) return;
      closed();
      socket.close();
    }, OPEN_MS);

    run.answer.catch(() => undefined);
    socket.onopen = () => {
      run.live = true;
      clearTimeout(late);
      accepted();
    };
    socket.onmessage = ({ data }: MessageEvent) => {
      run.waitingSince = null;

      if (data === 'Done!') {
        settle(run);
        run.done = true;
        finish();
        return;
      }

      const said = parse(data);

      if (said === null || said.segment < run.segments.length - 1) return;

      if (said.text === (run.segments[said.segment] ?? '')) {
        if (++run.same >= PHRASE_MESSAGES && Date.now() - run.changedAt >= PHRASE_MS) settle(run);
      } else {
        run.segments[said.segment] = said.text;
        run.changedAt = Date.now();
        run.same = 0;
      }
    };
    socket.onclose = socket.onerror = () => {
      clearTimeout(late);
      closed();
    };
    return run;
  };

  const take = async (run: Run, step: Step): Promise<Answer> => {
    await run.opened;
    // Nothing was heard yet, so another computer that reaches a speech server can take the dictation.
    if (!run.live && run.error !== null) return { error: run.error, why: 'down' };

    if (run.waitingSince !== null && Date.now() - run.waitingSince > STALLED_MS) run.error ??= 'Dictation stopped: the speech server stopped answering.';

    if (run.error === null) {
      if (step.audio !== '') {
        run.waitingSince ??= Date.now();
        run.socket.send(floats(step.audio));
      }

      if (step.end) {
        run.ended = true;
        run.socket.send('Done');

        let late: ReturnType<typeof setTimeout> | undefined;

        await Promise.race([run.finished, new Promise((resolve) => (late = setTimeout(resolve, LAST_WORDS_MS)))]);
        clearTimeout(late);
        if (!run.done) run.error ??= 'Dictation stopped: the speech server did not finish in time. The last words may be missing.';
        run.socket.close();
      }
    }

    return heard(run);
  };

  return {
    async step(step: Step): Promise<Answer> {
      if (url === '') return { error: NO_ADDRESS, why: 'unset' };

      let run = runs.get(step.run);

      if (run === undefined && step.seq === 0) {
        run = open();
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

/** A server's message: a segment's text so far; null for another. */
function parse(data: unknown): { text: string; segment: number } | null {
  try {
    const { text, segment } = JSON.parse(String(data)) as Record<string, unknown>;

    return typeof text === 'string' && Number.isSafeInteger(segment) && (segment as number) >= 0 ? { text, segment: segment as number } : null;
  } catch {
    return null;
  }
}

/** 16-bit little-endian PCM in base64 as 32-bit float samples from -1 to 1. */
function floats(audio: string): ArrayBuffer {
  const pcm = Buffer.from(audio, 'base64');
  const samples = new Float32Array(Math.floor(pcm.length / 2));

  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32_768;
  return samples.buffer;
}
