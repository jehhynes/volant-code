// A mic's dictation, whichever provider hears it (plugins/dictationProvider.ts): the mic's state, the words still changing, its stops, and the
// trace and end the server log gets. What you say with the composer's mic goes into its box, where you edit it and press Send; nothing is sent
// by itself. A question card's mic (cardDictation.ts) puts it into the card's Comment field. The hold-to-talk button (holdToTalk.tsx) sends what
// you say on its release.
import type { DictationProvider, DictationRun, DictationStop } from '../plugins/dictationProvider.js';
import type { MicState } from './voiceControls.js';

/** Said when a tap finds the mic shown on with nothing running, which it then turns off. */
export const STUCK_STOP = 'Dictation stopped: the mic had stopped listening without turning off.';

/** Said when dictation stops because the session shown no longer takes a message. */
export const SESSION_STOP = 'Dictation stopped: the session no longer takes messages.';

/** Said when the page is hidden during dictation, as when you switch apps. */
export const HIDDEN_STOP = 'Dictation stopped: the page went into the background.';

/** Said when a Send waited for the last words, and what it was pressed for changed before they came. */
export const SEND_CHANGED = 'Not sent: the message changed, or another opened, before the last words came. Send again.';

/** How a dictation ended, for its mic and the server log, without its words. */
export interface DictationEnd {
  /** As the provider's (`DictationStop`), `stopped` too for an end the page chose, and `failed` for a stuck mic or a start that failed. */
  readonly reason: DictationStop['reason'];
  /** The provider's cause, or the page's action, such as `hidden` or `send`. */
  readonly cause: string;
  /** How long it ran, and how long since its last words, null with none, in milliseconds. */
  readonly ms: number;
  readonly sinceResultMs: number | null;
  /** How many times it gave words that will not change. */
  readonly finals: number;
  /** What the provider adds (`DictationRun.detail`), else ''. */
  readonly detail: string;
  /** Whether the end is one to diagnose: it said why it stopped, repeated words, or the provider asked; and then the trace, else ''. */
  readonly notable: boolean;
  readonly trace: string;
}

/** How many events a dictation's trace keeps, and the longest trace the log takes, in characters. */
export const TRACE_EVENTS = 80;
export const TRACE_CHARS = 1_800;

/** Words as the duplicate checks compare them: lower case, spaces collapsed. */
const plain = (words: string): string => words.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Whether `words` repeat `earlier`: the same, or, 12 characters or more, inside it, so a short common word said again does not count. For the
 * trace alone; the words are kept, as speech can repeat itself.
 */
const repeats = (earlier: string, words: string): boolean => words !== '' && (earlier === words || (words.length >= 12 && earlier.includes(words)));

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
  /** Something went wrong that ended nothing, as `stuck` or the provider's `notice`, with the dictation's trace, for the log. */
  problem?(problem: string, trace: string): void;
  /** The dictation ended and every word it heard was given, after `failed` for one that said why. */
  ended?(end: DictationEnd): void;
  /** The clock, in epoch milliseconds. */
  now?(): number;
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
  #startedAt = 0;
  #lastWordsAt: number | null = null;
  #finals = 0;
  /** The dictation's events, without words, each `+<ms since its start> <code>`. */
  #trail: string[] = [];
  /** The final words given so far, as the duplicate checks compare them, and whether its end is one to diagnose. */
  #given: string[] = [];
  #diagnose = false;

  constructor(private readonly deps: DictationDeps) {}

  /**
   * The dictation's trace, for the log: its newest events that fit {@link TRACE_CHARS}, without words: presses its owner noted, the provider's
   * events, errors, stops and the mic's states.
   */
  trace(): string {
    const kept: string[] = [];
    let length = 0;

    for (let i = this.#trail.length - 1; i >= 0; i--) {
      const event = this.#trail[i]!;

      if (length + event.length + 1 > TRACE_CHARS - 2) {
        kept.unshift('…');
        break;
      }

      kept.unshift(event);
      length += event.length + 1;
    }

    return kept.join(' ');
  }

  /** Adds an event to the trace, as a press of the mic; letters, digits, `:` and `-`. */
  note(code: string): void {
    const at = Math.max(0, Math.round(this.#now() - this.#startedAt));

    this.#trail.push(`+${at} ${code.replace(/[^A-Za-z0-9:=, -]/g, '-').slice(0, 60)}`);
    if (this.#trail.length > TRACE_EVENTS) this.#trail.shift();
  }

  /** Whether the provider chosen now can dictate in this browser. */
  get supported(): boolean {
    return this.deps.provider()?.available() === true;
  }

  /** Whether a dictation has not ended yet, including one stopped and still giving its last words. */
  get running(): boolean {
    return this.#turn !== null;
  }

  start(): void {
    this.#unstick();

    const provider = this.deps.provider();

    if (provider === null || this.deps.state() !== 'off' || !provider.available()) {
      return;
    }

    // One still finishing after a stop ends now, its words that may still change added.
    this.finish('stop');

    const turn: Turn = { run: null, stopped: false, trails: provider.trails === true, waiting: [] };
    const mine = (): boolean => this.#turn === turn;

    this.#turn = turn;
    this.#trail = [];
    this.#startedAt = this.#now();
    this.#lastWordsAt = null;
    this.#finals = 0;
    this.#given = [];
    this.#diagnose = false;
    this.note('start');

    /** The provider listens: the mic says so, unless it was stopped meanwhile. */
    const listening = (): void => {
      if (!turn.stopped && this.deps.state() !== 'listening') this.#set('listening');
    };
    const heard = (text: string): void => {
      if (text.trim() !== '') {
        this.#lastWordsAt = this.#now();
        listening();
      }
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
            if (!mine()) return;
            this.#finals++;
            this.#check('final', words);
            this.deps.final(words);
          },
          notice: (text) => {
            if (!mine()) return;
            this.deps.notice?.(text);
            this.deps.problem?.('notice', this.trace());
          },
          note: (code, diagnose = false) => {
            if (!mine()) return;
            this.note(code);
            this.#diagnose ||= diagnose;
          },
          ended: ({ reason, cause, error }) => void (mine() && this.#end(true, reason, cause, error ?? null, reason === 'stopped')),
        },
      );
    } catch (error) {
      if (mine()) this.#end(true, 'failed', 'start-failed', `Dictation did not start: ${(error as Error | undefined)?.message ?? String(error)}`);
      return;
    }

    // It ended while it started, by itself or by the page.
    if (!mine()) {
      run.cancel();
      return;
    }

    turn.run = run;
    // The provider runs before the mic's subscribers hear of it, since one may end it.
    if (this.deps.state() === 'off') this.#set('starting');
  }

  /** The mic button's stop: the provider finishes the words still being heard, which are added. */
  stop(): void {
    const turn = this.#turn;

    if (this.#unstick() || turn === null || turn.stopped) {
      return;
    }

    this.note('stop');
    turn.stopped = true;
    this.#set('off');

    if (this.#turn !== turn) {
      return;
    }

    try {
      turn.run?.stop();
    } catch {
      this.note('stop-threw');
      this.#diagnose = true;
      this.finish('stop-failed');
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

  /** A mic that shows on with nothing running, which no tap could turn off, ends as `stuck`, saying so in the log; true if it was stuck. */
  #unstick(): boolean {
    if (this.running || this.deps.state() === 'off') {
      return false;
    }

    this.note('stuck');
    this.deps.problem?.('stuck', this.trace());
    this.#end(true, 'failed', 'stuck', STUCK_STOP);
    return true;
  }

  /**
   * Stops at once, its words that may still change added as they are, as before another dictation starts; `cause` names the page's action for
   * the log, and `said`, for an end the operator did not ask for, says why.
   */
  finish(cause: string, said: string | null = null): void {
    this.#close(true, 'finish', cause, said);
  }

  /** Stops at once and adds nothing more, as on Esc or when the page closes; `cause` names why for the log. */
  abort(cause: string): void {
    this.#close(false, 'abort', cause, null);
  }

  #close(keep: boolean, action: string, cause: string, said: string | null): void {
    const turn = this.#turn;

    if (turn === null) {
      return;
    }

    this.note(`${action}:${cause}`);
    this.#end(keep, 'stopped', cause, said);
    turn.run?.cancel();
  }

  /** Sets the mic's state, noting it in the trace. */
  #set(state: MicState): void {
    this.note(`state:${state}`);
    this.deps.set(state);
  }

  /** Notes in the trace, without the words, final words that repeat those given before in the dictation (`final`), or the last (`live`). */
  #check(kind: 'final' | 'live', words: string): void {
    const said = plain(words);
    const earlier = kind === 'live' ? this.#given.slice(-1) : this.#given;

    if (earlier.some((one) => repeats(one, said))) {
      this.#diagnose = true;
      this.note(`dup:${kind} len=${said.length}`);
    }

    this.#given.push(said);
  }

  #now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /**
   * Ends the dictation; with `keep`, its words that may still change are added as they are, and with `error`, says why it stopped; `complete`
   * when its provider gave its last words.
   */
  #end(keep: boolean, reason: DictationEnd['reason'], cause: string, error: string | null, complete = false): void {
    const waiting = this.#turn?.waiting ?? [];
    const words = this.#live;
    const now = this.#now();
    const end = { reason, cause, ms: now - this.#startedAt, sinceResultMs: this.#lastWordsAt === null ? null : now - this.#lastWordsAt, finals: this.#finals, detail: this.#turn?.run?.detail?.() ?? '' };

    this.#turn = null;
    this.#live = '';

    if (keep && words !== '') {
      this.#check('live', words);
      this.deps.final(words);
    }

    this.deps.interim('');
    this.#set('off');

    if (error !== null) {
      this.note('said');
      this.deps.failed(error);
    }

    const notable = error !== null || this.#diagnose;

    this.note(`end:${cause}`);
    this.deps.ended?.({ ...end, notable, trace: notable ? this.trace() : '' });
    for (const settled of waiting) settled(complete);
  }
}
