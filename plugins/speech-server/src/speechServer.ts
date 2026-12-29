// The connection to sherpa-onnx's streaming WebSocket server, one for each dictation: 32-bit float samples at 16 kHz out, and JSON in, for each
// piece of audio it decoded, with the whole text of a segment so far (`text`, `segment`). `Done` ends the audio; the server gives its last words
// and answers `Done!`. The words settle into phrases here, so the server can run without its own endpoint detection, which starts recognition
// again at each pause and loses the first word after it (docs/research/web-page.md, M207).
import type { Recognizer } from '@volant/dictation/runs';
import { NAME } from './name.js';

/** Words that stayed the same this long, over this many messages, are a phrase that will not change. */
export const PHRASE_MS = 1_200;
export const PHRASE_MESSAGES = 3;
/** How long the server may say nothing while it gets audio, for which it answers even in silence. */
export const STALLED_MS = 8_000;

export const NO_ADDRESS = 'Dictation needs a speech server. Set the address of the speech server in Settings › Plugins › Speech server, on this computer or on another connected computer.';

/** The part of a `WebSocket` the connection uses. */
export type Socket = Pick<WebSocket, 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose' | 'onerror'>;

export interface SpeechServerPorts {
  /** The server's address; '' for none. */
  readonly url: string;
  connect(url: string): Socket;
}

export function speechServer({ url, connect }: SpeechServerPorts): Recognizer {
  return {
    name: NAME,
    down: `Dictation stopped: no speech server answered at ${url}.`,
    unset: () => (url === '' ? NO_ADDRESS : null),
    connect(events) {
      const socket = connect(url);
      /** Each segment's text so far. */
      const segments: string[] = [];
      /** The phrases settled, and how many of the segments' words they hold. */
      const phrases: string[] = [];
      let settled = 0;
      /** When the words last changed, and how many messages since left them the same. */
      let changedAt = 0;
      let same = 0;
      /** Since when the server has had audio and said nothing; null while it answers. */
      let waitingSince: number | null = null;

      const words = (): string[] => segments.join(' ').split(/\s+/).filter(Boolean);
      /** Makes the words not settled yet a phrase. */
      const settle = (): void => {
        const all = words();

        if (all.length > settled) phrases.push(all.slice(settled).join(' '));
        settled = Math.max(settled, all.length);
      };
      /** Whether the server stopped answering, which ends the dictation. */
      const stalled = (): boolean => {
        const gone = waitingSince !== null && Date.now() - waitingSince > STALLED_MS;

        if (gone) events.failed('Dictation stopped: the speech server stopped answering.');
        return gone;
      };

      socket.onopen = () => events.accepted();
      socket.onclose = socket.onerror = () => events.closed();
      socket.onmessage = ({ data }: MessageEvent) => {
        waitingSince = null;

        if (data === 'Done!') {
          settle();
          events.done();
          return;
        }

        const said = parse(data);

        if (said === null || said.segment < segments.length - 1) return;

        if (said.text === (segments[said.segment] ?? '')) {
          if (++same >= PHRASE_MESSAGES && Date.now() - changedAt >= PHRASE_MS) settle();
        } else {
          segments[said.segment] = said.text;
          changedAt = Date.now();
          same = 0;
        }
      };

      return {
        send(audio) {
          if (stalled()) return;
          waitingSince ??= Date.now();
          socket.send(floats(audio));
        },
        end() {
          if (!stalled()) socket.send('Done');
        },
        close: () => socket.close(),
        words: () => ({ closed: [...phrases], open: words().slice(settled).join(' ') }),
      };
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

/** 16-bit little-endian PCM as 32-bit float samples from -1 to 1. */
function floats(pcm: Buffer): ArrayBuffer {
  const samples = new Float32Array(Math.floor(pcm.length / 2));

  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32_768;
  return samples.buffer;
}
