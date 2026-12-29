// The connection to Google's Gemini live transcription, one for each dictation (docs/research/web-page.md, M208): a setup message, answered by
// `setupComplete`; audio as base64 PCM in JSON; and back, the words of the phrase being said, whole each time, then that phrase as it stays.
// `voiceActivity` says where Google heard each phrase start and end.
//
// The address holds the API key, so nothing here passes on an error, an address or a reason from Google: each becomes one of the messages below.
import { RATE } from '@volant/dictation/protocol';
import type { Recognizer } from '@volant/dictation/runs';
import { NAME } from './name.js';

const ADDRESS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const MODEL = 'models/gemini-transcribe-live-1';

/** The most terms Google takes. */
export const TERMS_MAX = 1_000;
/** How long after Google got through the audio, with no phrase open, more words may still come. */
export const SETTLE_MS = 800;
/** How many times faster than speech Google gets through audio that waited, as after a slow connection; it was measured at 4. */
export const CATCH_UP = 3;
/** A phrase that ends this near the audio's end is the last one. */
export const TAIL_MS = 500;

export const NO_KEY = 'Dictation needs a Google API key. Enter the key in Settings › Plugins › Gemini dictation, on this computer or on another connected computer.';
export const DOWN = 'Dictation stopped: Google did not answer.';
export const BAD_KEY = 'Dictation stopped: Google refused the API key. Enter the key again in Settings › Plugins › Gemini dictation.';
export const LIMIT = "Dictation stopped: the API key's limit at Google is reached. Try again later.";
export const TOO_LONG = 'Dictation stopped: Google ends a dictation after 10 minutes. To continue, tap the mic.';
export const REFUSED = 'Dictation stopped: Google refused the dictation.';

/** The part of a `WebSocket` the connection uses. */
export type Socket = Pick<WebSocket, 'send' | 'close' | 'binaryType' | 'onopen' | 'onmessage' | 'onclose' | 'onerror'>;

export interface GeminiPorts {
  /** The operator's API key as it is now; null for none. */
  key(): string | null;
  readonly terms: readonly string[];
  connect(address: string): Socket;
}

/** The parts of Google's messages read here. */
interface Message {
  setupComplete?: unknown;
  goAway?: unknown;
  serverContent?: { interimInputTranscription?: { text?: string }; inputTranscription?: { text?: string } };
  voiceActivity?: { type?: string; audioOffset?: string };
}

/** What a close says, by its code and Google's reason, whose codes each cover several causes; null for a connection that only ended. */
function meaning(code: number, reason: string): string | null {
  if (/api key/i.test(reason)) return BAD_KEY;
  if (/quota|resource_exhausted|rate limit/i.test(reason)) return LIMIT;
  return code === 1007 || code === 1008 ? REFUSED : null;
}

export function gemini({ key, terms, connect }: GeminiPorts): Recognizer {
  return {
    name: NAME,
    down: DOWN,
    unset: () => (key() === null ? NO_KEY : null),
    connect(events, { language }) {
      const socket = opened(connect, key() ?? '');
      const phrases: string[] = [];
      /** The words of the phrase being said. */
      let open = '';
      /** Whether Google hears a phrase that has not ended. */
      let speaking = false;
      /** The milliseconds of audio sent. */
      let sent = 0;
      /** When Google has got through the audio sent. */
      let through = 0;
      let ended = false;
      /** Google is about to end the session, at its longest. */
      let leaving = false;
      let quiet: ReturnType<typeof setTimeout> | undefined;

      const say = (message: unknown): void => socket.send(JSON.stringify(message));
      const settle = (words: string): void => {
        if (words.trim() !== '') phrases.push(words.trim());
        open = '';
      };
      /** After the audio's end, done once no more words can come: now where the last phrase ended with the audio, else after a quiet moment. */
      const finish = (last: boolean): void => {
        clearTimeout(quiet);
        if (!ended || speaking) return;
        if (last) events.done();
        else quiet = setTimeout(() => events.done(), Math.max(0, through - Date.now()) + SETTLE_MS);
      };

      const take = ({ setupComplete, goAway, serverContent, voiceActivity }: Message): void => {
        if (setupComplete !== undefined) events.accepted();
        if (goAway !== undefined) leaving = true;

        const interim = serverContent?.interimInputTranscription?.text;
        const final = serverContent?.inputTranscription?.text;

        if (interim !== undefined) open = interim;
        if (final !== undefined) settle(final);

        if (voiceActivity?.type === 'ACTIVITY_START') {
          speaking = true;
          clearTimeout(quiet);
        } else if (voiceActivity?.type === 'ACTIVITY_END') {
          speaking = false;
          // Google ends some phrases with no final text, so the last words heard stay.
          settle(open);
          finish(Number.parseFloat(voiceActivity.audioOffset ?? '') * 1_000 >= sent - TAIL_MS);
        } else if (interim !== undefined || final !== undefined) {
          finish(false);
        }
      };

      socket.binaryType = 'arraybuffer';
      socket.onopen = () =>
        say({ setup: { model: MODEL, generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: { ...(language === undefined ? {} : { languageCodes: [language] }), ...(terms.length === 0 ? {} : { customVocabulary: terms }) } } });
      socket.onmessage = ({ data }: MessageEvent) => {
        const message = parse(data);

        if (message !== null) take(message);
      };
      socket.onclose = ({ code, reason }) => {
        const said = leaving ? TOO_LONG : meaning(code, reason);

        clearTimeout(quiet);
        if (said === null) events.closed();
        else events.failed(said);
      };
      // A close follows, which says more.
      socket.onerror = () => undefined;

      return {
        send(audio) {
          const length = (audio.length / 2 / RATE) * 1_000;

          sent += length;
          through = Math.max(through, Date.now()) + length / CATCH_UP;
          say({ realtimeInput: { audio: { data: audio.toString('base64'), mimeType: `audio/pcm;rate=${RATE}` } } });
        },
        end() {
          ended = true;
          say({ realtimeInput: { audioStreamEnd: true } });
          finish(false);
        },
        close() {
          clearTimeout(quiet);
          socket.close();
        },
        words: () => ({ closed: [...phrases], open: open.trim() }),
      };
    },
  };
}

/** The connection made with `key`; an error in making it may name the address, so it is replaced. */
function opened(connect: GeminiPorts['connect'], key: string): Socket {
  try {
    return connect(`${ADDRESS}?key=${encodeURIComponent(key)}`);
  } catch {
    throw new Error(DOWN);
  }
}

/** Google's message, in a text or a binary frame; null for one that is not an object. */
function parse(data: unknown): Message | null {
  try {
    const message: unknown = JSON.parse(typeof data === 'string' ? data : Buffer.from(data as ArrayBuffer).toString('utf8'));

    return typeof message === 'object' && message !== null ? (message as Message) : null;
  } catch {
    return null;
  }
}
