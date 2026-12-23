// The connection to sherpa-onnx's streaming WebSocket server, one for each dictation: 32-bit float samples at 16 kHz out, and JSON in with the
// whole text of a segment so far (`text`, `segment`, `is_final`). `Done` ends the audio; the server gives its last words and answers `Done!`.
import type { Answer, Heard, Step } from './protocol.js';

/** How long the server may take to accept a connection, and to give its last words, inside the 15 s a plugin's route has. */
export const OPEN_MS = 5_000;
export const LAST_WORDS_MS = 9_000;
/** How long a dictation is kept without a step, so a step sent again still finds its answer. */
export const IDLE_MS = 30_000;

export const LOST = 'Dictation stopped: Volant Code restarted, or the dictation was idle too long. Tap the mic to start again.';
export const NO_ADDRESS = 'Dictation needs a speech server. Set its address in Settings › Plugins › Speech server.';

/** The part of a `WebSocket` the connection uses. */
export type Socket = Pick<WebSocket, 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose' | 'onerror'>;

export interface RunsPorts {
  /** The server's address; '' for none. */
  readonly url: string;
  connect(url: string): Socket;
  log(text: string): void;
}

interface Run {
  readonly socket: Socket;
  /** Settles once the server accepted the connection, or did not. */
  readonly opened: Promise<void>;
  /** Settles once the server gave its last words or the connection failed. */
  readonly finished: Promise<void>;
  /** Each segment's text so far; those before the last are closed, as is the last once `final`. */
  readonly segments: string[];
  final: boolean;
  ended: boolean;
  done: boolean;
  error: string | null;
  /** The last step taken, and its answer, which the same step sent again gets. */
  seq: number;
  answer: Promise<Heard>;
  idle: ReturnType<typeof setTimeout> | undefined;
}

export function speechRuns({ url, connect, log }: RunsPorts) {
  const runs = new Map<string, Run>();

  const drop = (id: string): void => {
    const run = runs.get(id);

    runs.delete(id);
    clearTimeout(run?.idle);
    run?.socket.close();
  };
  const heard = (run: Run): Heard => {
    const closed = run.final ? run.segments.length : Math.max(0, run.segments.length - 1);

    return { closed: Array.from(run.segments.slice(0, closed), (text) => text ?? ''), open: run.segments[closed] ?? '', done: run.done, ...(run.error === null ? {} : { error: run.error }) };
  };

  const open = (): Run => {
    const socket = connect(url);
    let accepted!: () => void;
    let finish!: () => void;
    const run: Run = {
      socket,
      opened: new Promise((resolve) => (accepted = resolve)),
      finished: new Promise((resolve) => (finish = resolve)),
      segments: [],
      final: false,
      ended: false,
      done: false,
      error: null,
      seq: -1,
      answer: Promise.reject(new Error('no step yet')),
      idle: undefined,
    };
    let live = false;
    const closed = (): void => {
      if (run.done || run.error !== null) return;

      run.error = !live
        ? `Dictation stopped: no speech server answered at ${url}.`
        : `Dictation stopped: the speech server ended the connection.${run.ended ? ' The last words may be missing.' : ''}`;
      log(run.error);
      accepted();
      finish();
    };
    const late = setTimeout(() => {
      if (live) return;
      closed();
      socket.close();
    }, OPEN_MS);

    run.answer.catch(() => undefined);
    socket.onopen = () => {
      live = true;
      clearTimeout(late);
      accepted();
    };
    socket.onmessage = ({ data }: MessageEvent) => {
      if (data === 'Done!') {
        run.done = true;
        finish();
        return;
      }

      const said = parse(data);

      if (said !== null && said.segment >= run.segments.length - 1) {
        run.segments[said.segment] = said.text;
        run.final = said.final;
      }
    };
    socket.onclose = socket.onerror = () => {
      clearTimeout(late);
      closed();
    };
    return run;
  };

  const take = async (run: Run, step: Step): Promise<Heard> => {
    await run.opened;

    if (run.error === null) {
      if (step.audio !== '') run.socket.send(floats(step.audio));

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
      if (url === '') return { error: NO_ADDRESS };

      let run = runs.get(step.run);

      if (run === undefined && step.seq === 0) {
        run = open();
        runs.set(step.run, run);
      }

      if (run === undefined || (step.seq !== run.seq && step.seq !== run.seq + 1)) {
        return { error: LOST };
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

/** A server's message: a segment's text so far, and whether the segment is closed; null for another. */
function parse(data: unknown): { text: string; segment: number; final: boolean } | null {
  try {
    const { text, segment, is_final: final } = JSON.parse(String(data)) as Record<string, unknown>;

    return typeof text === 'string' && Number.isSafeInteger(segment) && (segment as number) >= 0 ? { text, segment: segment as number, final: final === true } : null;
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
