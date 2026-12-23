// A dictation provider a test drives: it listens, hears words, fails and ends on command. A page under test gets it from a plugin
// (`importFakeDictation`), which its hello lists while `FakeDictation.on`; a composer built alone takes `fakeDictation`.
import type { PluginSlots } from '@volant/shared/routes/pluginRoutes';
import type { DictationEvents, DictationOptions, DictationProvider, DictationRun } from '../plugins/dictationProvider.js';
import type { PluginPage } from '../plugins/pluginPages.js';

/** What the fake says of each failure. */
const SAID: Readonly<Record<string, string>> = {
  'not-allowed': 'Dictation needs the microphone.',
  network: 'Dictation stopped: the speech service was lost.',
  'no-speech': 'Dictation stopped: no speech was heard.',
};

/** Said when the fake stops listening by itself. */
export const FAKE_PAUSED = 'Dictation stopped: it stopped listening after a pause.';

export class FakeDictation implements DictationRun {
  /** Whether the page's plugin can dictate, as in a browser that has it. */
  static on = false;
  /** Whether its words trail the speech, so a Send waits for them. */
  static trails = false;
  static made: FakeDictation[] = [];
  static get last(): FakeDictation | undefined {
    return FakeDictation.made.at(-1);
  }

  started = true;
  stopped = false;
  /** Whether the page ended it at once. */
  aborted = false;
  /** The final words given, by their place in what `hear` was told, so words told again are not given again. */
  readonly #given = new Map<number, string>();

  constructor(
    readonly options: DictationOptions,
    readonly events: DictationEvents,
  ) {
    FakeDictation.made.push(this);
  }

  stop(): void {
    this.stopped = true;
  }

  cancel(): void {
    this.aborted = true;
  }

  listen(): void {
    this.events.listening();
  }

  /** Everything heard so far, each its words and whether they are final. */
  hear(...results: Array<[text: string, final: boolean]>): void {
    results.forEach(([text, final], i) => {
      if (final && this.#given.get(i) !== text) {
        this.#given.set(i, text);
        this.events.final(text);
      }
    });
    this.events.interim(results.flatMap(([text, final]) => (final ? [] : [text])).join(''));
  }

  fail(code: string): void {
    this.events.ended({ reason: 'failed', cause: `error:${code}`, error: SAID[code] ?? `Dictation stopped: ${code}.` });
  }

  /** It ends: after a stop as that asked, else by itself. */
  end(): void {
    this.events.ended(this.stopped ? { reason: 'stopped', cause: 'stop' } : { reason: 'paused', cause: 'pause', error: FAKE_PAUSED });
  }
}

export const fakeDictation: DictationProvider = {
  get trails() {
    return FakeDictation.trails;
  },
  available: () => FakeDictation.on,
  start: (options, events) => new FakeDictation(options, events),
};

const SLOT: PluginSlots = { id: 'fake-dictation', name: 'Fake dictation', native: { hash: 'f1' } };

/** A page's plugin import: the fake's page module. */
export const importFakeDictation = async (): Promise<{ default: () => PluginPage }> => ({ default: () => ({ dictation: fakeDictation }) });

/** `data` as a server that runs and chose the fake's plugin sends it in an event of `type`, while the fake is on. */
export function withFakeDictation(type: string, data: unknown): unknown {
  const event = data as { plugins?: PluginSlots[]; settings?: object };

  if (!FakeDictation.on || (type !== 'hello' && type !== 'settings')) {
    return data;
  }

  return { ...event, ...(type === 'hello' ? { plugins: [...(event.plugins ?? []), SLOT] } : {}), settings: { dictation: SLOT.id, ...event.settings } };
}
