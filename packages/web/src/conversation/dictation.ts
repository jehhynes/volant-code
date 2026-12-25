// A mic's dictation, whichever provider hears it (plugins/dictationProvider.ts): the mic's state, the words still changing and its stops. What
// you say with the composer's mic goes into its box, where you edit it and press Send; nothing is sent by itself. A question card's mic
// (cardDictation.ts) puts it into the card's Comment field. The hold-to-talk button (holdToTalk.tsx) sends what you say on its release.
import type { DictationProvider, DictationRun, DictationStop } from '../plugins/dictationProvider.js';
import type { MicState } from './voiceControls.js';

/** Said when dictation stops because the session shown no longer takes a message. */
export const SESSION_STOP = 'Dictation stopped: the session no longer takes messages.';

/** Said when the page is hidden during dictation, as when you switch apps. */
export const HIDDEN_STOP = 'Dictation stopped: the page went into the background.';

/** Said when a Send waited for the last words, and what it was pressed for changed before they came. */
export const SEND_CHANGED = 'Not sent: the message changed, or another opened, before the last words came. Send again.';

/** Said when a message sent before its last words came goes back to the box without them, and dictation gave no reason. */
export const WORDS_LOST = 'Not sent: the last words did not come. Check the message, then send it again.';

/**
 * The page's mics, so one dictation listens at a time: each joins with its finish, which ends its dictation at once with its words kept, and a
 * mic about to start finishes the others.
 */
export class MicGroup {
  readonly #mics = new Set<() => void>();

  /** Adds a mic's finish; gives its removal. */
  join(finish: () => void): () => void {
    this.#mics.add(finish);
    return () => void this.#mics.delete(finish);
  }

  /** Finishes every mic but the one whose finish is `mine`; every one with null. */
  claim(mine: (() => void) | null): void {
    for (const finish of [...this.#mics]) if (finish !== mine) finish();
  }
}

export interface DictationDeps {
  /** The provider chosen now; null with none, as with dictation off. */
  provider(): DictationProvider | null;
  /** The language to recognize, as `navigator.language`. */
  lang(): string;
  /** The words heard so far that may still change; empty clears them. */
  interim(text: string): void;
  /** Words that will not change, to add to the box. */
  final(text: string): void;
  /** The mic's state, which the composer's slice holds, and its change. */
  state(): MicState;
  set(state: MicState): void;
  /** Dictation stopped for this reason, which the operator did not ask for. */
  failed(error: string): void;
  /** The provider says something while dictation goes on. */
  notice?(message: string): void;
  /** The dictation ended and every word it heard was given, after `failed` for one that said why: the provider's reason, `stopped` too for an end the page chose. */
  ended?(reason: DictationStop['reason']): void;
}

/**
 * A dictation under way: its provider's run, null while the provider starts it, whether the operator stopped it, whether its words trail the
 * speech, and who waits for its last words (`settle`), told whether the provider gave them.
 */
interface Turn {
  run: DictationRun | null;
  stopped: boolean;
  readonly trails: boolean;
  readonly waiting: Array<(complete: boolean) => void>;
}

/** One dictation at a time, started and stopped by its button; events of one already ended change nothing. */
export class Dictation {
  #turn: Turn | null = null;
  /** The words that may still change; '' for none. */
  #live = '';

  constructor(private readonly deps: DictationDeps) {}

  /** Whether the provider chosen now can dictate in this browser. */
  get supported(): boolean {
    return this.deps.provider()?.available() === true;
  }

  /** Whether a dictation has not ended yet, including one stopped and still giving its last words. */
  get running(): boolean {
    return this.#turn !== null;
  }

  start(): void {
    const provider = this.deps.provider();

    if (provider === null || this.#turn?.stopped === false || !provider.available()) {
      return;
    }

    // One still finishing after a stop ends now, its words that may still change added.
    this.finish();

    const turn: Turn = { run: null, stopped: false, trails: provider.trails === true, waiting: [] };
    const mine = (): boolean => this.#turn === turn;

    this.#turn = turn;

    /** The provider listens: the mic says so, unless it was stopped meanwhile. */
    const listening = (): void => {
      if (!turn.stopped && this.deps.state() !== 'listening') this.deps.set('listening');
    };
    const heard = (text: string): void => {
      if (text.trim() !== '') listening();
    };
    let run: DictationRun;

    try {
      run = provider.start(
        { language: this.deps.lang() },
        {
          listening: () => void (mine() && listening()),
          interim: (text) => {
            if (!mine()) return;
            heard(text);
            if (!mine()) return;
            this.#live = text;
            this.deps.interim(text);
          },
          final: (text) => {
            const words = text.trim();

            if (!mine() || words === '') return;
            heard(words);
            if (mine()) this.deps.final(words);
          },
          notice: (text) => void (mine() && this.deps.notice?.(text)),
          ended: ({ reason, error }) => void (mine() && this.#end(true, reason, error ?? null, reason === 'stopped')),
        },
      );
    } catch (error) {
      if (mine()) this.#end(true, 'failed', `Dictation did not start: ${(error as Error | undefined)?.message ?? String(error)}`);
      return;
    }

    // It ended while it started, by itself or by the page.
    if (!mine()) {
      run.cancel();
      return;
    }

    turn.run = run;
    // The provider runs before the mic's subscribers hear of it, since one may end it.
    if (this.deps.state() === 'off') this.deps.set('starting');
  }

  /** The mic button's stop: the provider finishes the words still being heard, which are added. */
  stop(): void {
    const turn = this.#turn;

    if (turn === null || turn.stopped) {
      return;
    }

    turn.stopped = true;
    this.deps.set('off');

    if (this.#turn !== turn) {
      return;
    }

    try {
      turn.run?.stop();
    } catch {
      this.finish();
    }
  }

  /**
   * Before the words are sent: stops dictation whose words trail the speech and waits for its last ones. Resolves true once the provider gave
   * them, false when it failed or anything else ended it first, as another mic or work item; null with nothing to wait for.
   */
  settle(): Promise<boolean> | null {
    const turn = this.#turn;

    if (turn === null || !turn.trails) {
      return null;
    }

    const settled = new Promise<boolean>((resolve) => turn.waiting.push(resolve));

    this.stop();
    return settled;
  }

  /** Stops at once, its words that may still change added as they are, as before another dictation starts; `said` says why, for an end the operator did not ask for. */
  finish(said: string | null = null): void {
    this.#close(true, said);
  }

  /** Stops at once and adds nothing more, as on Esc or when the page closes. */
  abort(): void {
    this.#close(false, null);
  }

  #close(keep: boolean, said: string | null): void {
    const turn = this.#turn;

    if (turn !== null) {
      this.#end(keep, 'stopped', said);
      turn.run?.cancel();
    }
  }

  /**
   * Ends the dictation; with `keep`, its words that may still change are added as they are, and with `error`, says why it stopped; `complete`
   * when its provider gave its last words.
   */
  #end(keep: boolean, reason: DictationStop['reason'], error: string | null, complete = false): void {
    const waiting = this.#turn?.waiting ?? [];
    const words = this.#live;

    this.#turn = null;
    this.#live = '';
    if (keep && words !== '') this.deps.final(words);
    this.deps.interim('');
    this.deps.set('off');
    if (error !== null) this.deps.failed(error);
    this.deps.ended?.(reason);
    for (const settled of waiting) settled(complete);
  }
}
