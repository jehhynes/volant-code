// The microphone's audio as 16 kHz mono PCM: an AudioWorklet that resamples it and posts 20 ms frames. The page module is its own worklet
// script (`addModule(import.meta.url)`), since a plugin serves one page file and the page's Content-Security-Policy allows no blob script.

export const CAPTURE_RATE = 16_000;
export const FRAME_SAMPLES = 320;
/** The low-pass filter's cut-off before resampling: below the 8 kHz Nyquist rate of 16 kHz audio, with room for the filter's roll-off. */
export const CAPTURE_CUTOFF_HZ = 7_000;

/**
 * The microphone's audio at the context's rate (48 kHz on an iPhone, which records badly into a 16 kHz context) as 16 kHz 16-bit frames of
 * {@link FRAME_SAMPLES}: a windowed-sinc low-pass filter evaluated at each output position, interpolated between input samples for a rate
 * that is not a whole multiple.
 */
export class CaptureResampler {
  readonly #taps: Float32Array;
  readonly #half: number;
  readonly #step: number;
  /** Input not yet passed by the filter's window; `#pos` is the next output's position in it, fractional. */
  #buffer: Float32Array;
  #pos: number;
  readonly #frame = new Int16Array(FRAME_SAMPLES);
  #filled = 0;

  constructor(
    inputRate: number,
    private readonly emit: (frame: Int16Array) => void,
  ) {
    this.#step = inputRate / CAPTURE_RATE;
    this.#half = Math.max(8, Math.ceil(8 * this.#step));

    const cutoff = Math.min(CAPTURE_CUTOFF_HZ, 0.45 * inputRate) / inputRate;
    const length = 2 * this.#half + 1;
    const taps = new Float32Array(length);
    let sum = 0;

    for (let index = 0; index < length; index++) {
      const x = index - this.#half;
      const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      // Blackman window.
      const window = 0.42 - 0.5 * Math.cos((2 * Math.PI * index) / (length - 1)) + 0.08 * Math.cos((4 * Math.PI * index) / (length - 1));

      taps[index] = sinc * window;
      sum += taps[index]!;
    }

    for (let index = 0; index < length; index++) {
      taps[index] = taps[index]! / sum;
    }

    this.#taps = taps;
    // Silence before the first sample, so the first output has a whole window.
    this.#buffer = new Float32Array(this.#half);
    this.#pos = this.#half;
  }

  /** Takes one block of input; emits each frame as it fills. */
  push(input: Float32Array): void {
    const buffer = new Float32Array(this.#buffer.length + input.length);

    buffer.set(this.#buffer);
    buffer.set(input, this.#buffer.length);
    this.#buffer = buffer;

    while (Math.floor(this.#pos) + 1 + this.#half < buffer.length) {
      const whole = Math.floor(this.#pos);
      const fraction = this.#pos - whole;
      const at = this.#filter(whole);
      const value = fraction === 0 ? at : at + (this.#filter(whole + 1) - at) * fraction;

      this.#frame[this.#filled++] = Math.round(Math.max(-1, Math.min(1, value)) * 32767);

      if (this.#filled === FRAME_SAMPLES) {
        this.emit(this.#frame.slice());
        this.#filled = 0;
      }

      this.#pos += this.#step;
    }

    const drop = Math.floor(this.#pos) - this.#half;

    if (drop > 0) {
      this.#buffer = buffer.slice(drop);
      this.#pos -= drop;
    }
  }

  #filter(center: number): number {
    let sum = 0;

    for (let index = 0; index < this.#taps.length; index++) {
      sum += this.#taps[index]! * this.#buffer[center - this.#half + index]!;
    }

    return sum;
  }
}

declare const registerProcessor: ((name: string, processor: unknown) => void) | undefined;
declare const sampleRate: number;
declare const AudioWorkletProcessor: { new (): { readonly port: MessagePort } };

const PROCESSOR = 'volant-dictation-capture';

/** Registers the processor where this module runs as a worklet; does nothing in the page. */
export function registerCapture(): void {
  if (typeof registerProcessor !== 'function') return;

  registerProcessor(
    PROCESSOR,
    class extends AudioWorkletProcessor {
      readonly resampler = new CaptureResampler(sampleRate, (frame) => this.port.postMessage(frame, [frame.buffer]));

      process(inputs: Float32Array[][]): boolean {
        const channel = inputs[0]?.[0];

        if (channel !== undefined) this.resampler.push(channel);
        return true;
      }
    },
  );
}

/** A microphone being captured; `stop` lets go of it. */
export interface Capture {
  stop(): void;
}

export interface CaptureEvents {
  /** The microphone gives sound. */
  started(): void;
  /** The microphone or the page's audio stopped, and may come back. */
  interrupted(): void;
  /** 20 ms of audio. */
  frame(samples: Int16Array): void;
  /** The capture ended by itself, as when the browser took the microphone, or never started. */
  failed(cause: string, said: string): void;
}

/** What the operator reads when the microphone does not open. */
const refused = (error: unknown): [cause: string, said: string] => {
  switch ((error as { name?: unknown } | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return ['error:not-allowed', 'Dictation needs the microphone. Allow the microphone for this page in the browser.'];
    case 'NotFoundError':
      return ['error:no-microphone', 'Dictation stopped: no microphone was found.'];
    default:
      return ['error:capture', `Could not start dictation: ${error instanceof Error ? error.message : String(error)}`];
  }
};

const STOPPED = 'Dictation stopped: the microphone stopped. Tap the mic to start again.';
const SILENCED = "Dictation stopped: this device's audio did not start again, as during a call. Tap the mic to start again.";
const MUTED = 'Dictation stopped: the microphone is muted.';

/**
 * How long the microphone may stay muted or the page's audio stopped, and how often the page asks it to go on. An iPhone interrupts a page's
 * audio briefly as the route changes, such as when Bluetooth earbuds connect, and can refuse the first resume; a call keeps it longer.
 */
export const RECOVER_MS = 5_000;
export const RESUME_RETRY_MS = 500;

/** Whether this browser can capture the microphone here. */
export const canCapture = (): boolean => typeof AudioContext === 'function' && typeof AudioWorkletNode === 'function' && typeof navigator.mediaDevices?.getUserMedia === 'function';

/** Captures the microphone, called in the press itself, where a phone lets audio start; `worklet` is this module's address. */
export function capture(worklet: string, events: CaptureEvents): Capture {
  // Safari's; set before the microphone opens, so an iPhone does not change its audio route once more as it does.
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;

  if (session !== undefined) session.type = 'play-and-record';

  const context = new AudioContext({ latencyHint: 'interactive' });
  let stream: MediaStream | null = null;
  let started = false;
  let over = false;
  /** Since when the microphone gives nothing; null while it does. */
  let silentSince: number | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const stop = (): void => {
    if (over) return;
    over = true;
    clearTimeout(retry);
    for (const track of stream?.getTracks() ?? []) track.stop();
    context.onstatechange = null;
    void context.close().catch(() => undefined);
    if (session !== undefined) session.type = 'auto';
  };
  const fail = (cause: string, said: string): void => {
    if (over) return;
    stop();
    events.failed(cause, said);
  };
  /** Follows a change of the page's audio or the microphone, waiting out one that stopped for {@link RECOVER_MS}. */
  const follow = (track: MediaStreamTrack): void => {
    if (over) return;
    clearTimeout(retry);

    if (context.state === 'running' && !track.muted) {
      silentSince = null;
      if (!started) events.started();
      started = true;
      return;
    }

    if (silentSince === null) {
      silentSince = performance.now();
      if (started) events.interrupted();
    } else if (performance.now() - silentSince >= RECOVER_MS) {
      if (context.state === 'running') fail('error:muted', MUTED);
      else fail(`error:audio-${context.state}`, SILENCED);
      return;
    }

    if (context.state !== 'running') void context.resume().catch(() => undefined);
    retry = setTimeout(() => follow(track), RESUME_RETRY_MS);
  };
  const open = async (): Promise<void> => {
    const loaded = context.audioWorklet.addModule(worklet);

    // Refused, it is asked again once the microphone is open.
    void context.resume().catch(() => undefined);
    loaded.catch(() => undefined);
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });

    // It opened after the dictation ended.
    if (over) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    await loaded;

    const track = stream.getAudioTracks()[0];

    if (over) return;
    if (track === undefined || track.readyState === 'ended') throw new DOMException('no audio track', 'NotFoundError');

    const node = new AudioWorkletNode(context, PROCESSOR, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });

    node.port.onmessage = (event: MessageEvent<Int16Array>) => void (over || events.frame(event.data));
    context.createMediaStreamSource(stream).connect(node);
    // Its silent output keeps the audio graph pulling it.
    node.connect(context.destination);
    track.onended = () => fail('error:microphone-ended', STOPPED);
    track.onmute = track.onunmute = context.onstatechange = () => follow(track);
    follow(track);
  };

  open().catch((error: unknown) => fail(...refused(error)));
  return { stop };
}
