// The experimental hold-to-talk button (`web.holdToTalk`) and key (`web.holdToTalkKey`): held, they dictate (dictation.ts); released, the words
// go through the composer's Send path. While the composer shows in landscape outside the phone's layout, the button holds the composer's mic instead. A hold keeps the work item and session it started in, so its words never go to one opened meanwhile.
// Only this module writes the `holdToTalk` slice; one dictation runs at a time across the page's mics. See docs/product.md for the gestures.
import { parseKeyCombo } from '@volant/shared/settings/keyCombo';
import type { KeyCombo } from '@volant/shared/settings/keyCombo';
import type { VNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { WebSettingsSlice } from '../settings/webSettings.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import { SENDING_DELAY_MS, useReadDelay } from '../shell/readDelay.js';
import { useSlice } from '../shell/store.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import { HOLD_WAITS } from './composerFeature.js';
import type { ComposerFeature } from './composerFeature.js';
import { Dictation } from './dictation.js';
import { HOLD_LOST, holdLost, KEY_CANCEL_HINT, keyFree, keyHold, keyLostWhy, pressHold } from './pressHold.js';
import type { KeyCalls } from './pressHold.js';
import type { SessionSlice } from './sessionSlice.js';
import type { MicState } from './voiceControls.js';

/** The button's accessible name and tooltip. */
export const HOLD_NAME = 'Hold to talk. Release to send what you said; slide away to cancel.';
/** The button's accessible name and tooltip while it holds the composer's mic. */
export const HOLD_BOX_NAME = 'Hold to talk into the box. Release to send the box; slide away to keep it unsent.';
/** The line while the finger is slid away from the button. */
export const HOLD_CANCEL = 'Release to cancel';
/** The line while held before any word is heard. */
export const HOLD_LISTENING = 'Listening…';
/** Above the draft a hold's words go to when its work item or session changed, or stopped taking a message, before they were sent. */
export const HOLD_KEPT = 'Hold to talk sent nothing: the conversation changed during the hold. What you said is below the draft.';
/** After a recognition error's own words, where a hold's words went. */
export const HOLD_BELOW = 'What you said is below the draft.';
/** Why the button cannot take a hold now, which its tooltip and a press's toast say. */
export const HOLD_WHY = {
  opening: 'Wait for the work item to open.',
  offline: 'The page is offline. Hold to talk works again once it reconnects.',
  noSession: 'This work item has no session to talk to yet.',
  noMessage: 'This session does not take messages.',
  newSession: "Send the new session's first message from the box.",
  frozen: 'This draft is locked. The note above the box says why.',
  sending: 'Wait until your last message is sent.',
  composerMic: "Stop the composer's mic to hold to talk.",
  composerWords: "Wait for the composer's dictation to finish.",
  moved: 'The work item or session changed.',
} as const;
/** A touch screen, as tokens.css sets its touch targets for. */
export const TOUCH_QUERY = '(hover: none), (pointer: coarse)';
/** A viewport taller than it is wide, as composer.css's landscape rules read the screen's turn. */
export const PORTRAIT_QUERY = '(orientation: portrait)';

/** `idle`, or held, or released and waiting for the last words, or sending them; a new hold starts only once the send answered. */
export type HoldPhase = 'idle' | 'holding' | 'finishing' | 'sending';

export interface HoldState {
  /** Whether the device has a touch screen. */
  readonly touch: boolean;
  /** Whether the viewport is in portrait (`PORTRAIT_QUERY`). */
  readonly portrait: boolean;
  readonly phase: HoldPhase;
  readonly mic: MicState;
  /** Words heard that will not change. */
  readonly words: string;
  /** Words heard that may still change. */
  readonly live: string;
  /** Whether the finger is off the button, so releasing cancels. */
  readonly outside: boolean;
  /** Whether the hold-to-talk key holds it, rather than the button. */
  readonly key: boolean;
  /** Whether the button holds the composer's mic, which dictates into the box. */
  readonly boxHeld: boolean;
}

export interface HoldPorts {
  readonly store: Store;
  /** The touch screen query (`TOUCH_QUERY`), null where the browser has no `matchMedia`. */
  readonly touch: Pick<MediaQueryList, 'matches' | 'addEventListener'> | null;
  /** The portrait query (`PORTRAIT_QUERY`), null where the browser has no `matchMedia`. */
  readonly portrait: Pick<MediaQueryList, 'matches' | 'addEventListener'> | null;
  /** Ends its listeners and any hold with the page. */
  readonly signal: AbortSignal;
}

export interface HoldOwners {
  readonly settings: Pick<WebSettingsSlice, 'holdToTalk' | 'holdToTalkKey'>;
  readonly session: Pick<SessionSlice, 'scope' | 'session'>;
  readonly composer: Pick<ComposerFeature, 'talks' | 'dictating' | 'micHeld' | 'get' | 'hidden' | 'sendWords' | 'giveBack' | 'keyOf' | 'voice' | 'micKey' | 'micHandlers' | 'micShown' | 'frozen' | 'dictate'> & {
    readonly start: Pick<ComposerFeature['start'], 'holds' | 'words'>;
  };
  readonly layout: Pick<PageLayoutSlice, 'listing' | 'phone'>;
  readonly connection: { connected(): boolean };
  /** Brings the conversation to its end for a send, as the composer's Send does. */
  readonly conversation: { toEnd(): void };
  /** Whether Settings, Server, the worktree browser or a pool ticket takes the work item's place. */
  readonly away: () => boolean;
}

const IDLE = { phase: 'idle', words: '', live: '', outside: false, key: false } as const;

/** Adds the `holdToTalk` slice and gives the button the page's tree draws, with why a view covers the work item, if one does. */
export function holdToTalk({ store, touch, portrait, signal }: HoldPorts, { settings, session, composer, layout, connection, conversation, away }: HoldOwners) {
  const slice = store.own<'holdToTalk', HoldState>('holdToTalk', { touch: touch?.matches === true, portrait: portrait?.matches === true, mic: 'off', boxHeld: false, ...IDLE });
  const voice = composer.voice;
  const set = (change: Partial<HoldState>): void => slice.set({ ...slice.get(), ...change });
  /**
   * The work item a hold started in, by its key (`itemKey`), and its session, which its words go to, or '' for its start draft, whose box takes
   * them unsent; null while idle.
   */
  let target: { workItemId: string; sessionId: string } | null = null;
  /** Whether another message was on its way at the release, so the words are not sent however late the last ones come. */
  let waits = false;
  /** Why the dictation stopped when the operator did not ask, until its end is handled. */
  let said: string | null = null;
  /** Why another work item opening keeps the button from a hold, as the page's tree last drew it; null with none. */
  let cover: string | null = null;

  const reset = (): void => {
    target = null;
    said = null;
    set(IDLE);
  };
  /** Stops at once, drops the words and sends nothing; a send already on its way goes on. */
  const discard = (): void => {
    const { phase } = slice.get();

    if (phase === 'idle' || phase === 'sending') {
      return;
    }

    reset();
    dictation.abort();
  };
  /** Puts a hold's words below the draft of the work item it started in, its start draft where it has no session, with `error`; with no words, only says `error`. */
  const keepWords = (to: { workItemId: string; sessionId: string } | null, heard: string, error: string): void => {
    if (to === null || heard === '' || (to.sessionId === '' && composer.start.words(to.workItemId, heard))) {
      showToast(error);
    } else {
      composer.giveBack(to.workItemId, heard, error, true);
    }
  };
  /**
   * Ends a hold before its release at once: nothing is sent. The words heard so far, those that might still change too, go below the draft of
   * the work item the hold started in, with `error`, or with no words, `quiet` says nothing.
   */
  const lose = (error: (heard: boolean) => string, quiet = false): void => {
    const { phase, words, live } = slice.get();
    const to = target;

    if (phase === 'idle' || phase === 'sending') {
      return;
    }

    const heard = [words, live].filter((one) => one !== '').join(' ');

    discard();

    if (heard !== '' || !quiet) {
      keepWords(to, heard, error(heard !== ''));
    }
  };
  /**
   * Sends the words heard, once the dictation has ended, to the work item and session the hold started in, while the button is still
   * available there; otherwise they go below that work item's draft. The next hold waits for the send's answer, so two holds with the same
   * words are two messages, not one send tried again.
   */
  const finish = (): void => {
    const { words, key } = slice.get();
    const to = target;

    if (to === null || words === '') {
      reset();
      return;
    }

    if (!available()) {
      reset();
      composer.giveBack(to.workItemId, words, HOLD_KEPT, true);
      return;
    }

    // A start draft's words go into its box, which shows; no press starts a draft the operator cannot see.
    if (to.sessionId === '') {
      reset();
      if (!composer.start.words(to.workItemId, words)) composer.giveBack(to.workItemId, words, HOLD_KEPT, true);
      return;
    }

    reset();

    if (waits) {
      composer.giveBack(to.workItemId, words, HOLD_WAITS, true);
      return;
    }

    // The key's own send keeps its line.
    set({ phase: 'sending', key });
    conversation.toEnd();
    void composer.sendWords(to.workItemId, to.sessionId, words).finally(() => slice.get().phase === 'sending' && set(IDLE));
  };
  const dictation = new Dictation({
    provider: voice.provider,
    lang: () => navigator.language,
    interim: (words) => set({ live: words }),
    final: (words) => set({ words: slice.get().words === '' ? words : `${slice.get().words} ${words}` }),
    state: () => slice.get().mic,
    set: (mic) => mic !== slice.get().mic && set({ mic }),
    failed: (error) => {
      said = error;
    },
    notice: (message) => showToast(message),
    // A dictation that failed sends nothing and puts its words below the draft, with why; one that paused by itself while held keeps them for
    // the release, and says why it stopped listening.
    ended: (reason) => {
      const why = said;
      const { phase, words } = slice.get();
      const to = target;

      said = null;

      if (phase === 'idle' || phase === 'sending') {
        return;
      }

      if (reason === 'failed') {
        const error = why ?? 'Dictation stopped.';

        reset();
        keepWords(to, words, words === '' ? error : `${error} ${HOLD_BELOW}`);
      } else if (phase === 'finishing') {
        finish();
      } else if (why !== null) {
        showToast(why);
      }
    },
  });
  /** Another of the page's mics started: the hold ends, its words below the draft. */
  const yieldMic = (): void => lose((heard) => holdLost(HOLD_LOST.otherMic, heard), true);
  /** Whether the work item or session shown is no longer the one a hold started in. */
  const moved = (to: { workItemId: string; sessionId: string }): boolean => {
    const shown = session.scope()?.workItemId;

    return shown == null || composer.keyOf(shown) !== to.workItemId || (session.session()?.id ?? '') !== to.sessionId;
  };
  /** Whether the composer shows, on any layout, whose own mic then takes the hold: the button's press, outside the phone's layout, is the mic's. */
  const composerShows = (): boolean => !layout.listing() && !composer.hidden();
  /** Whether a work item is in view: not the phone's list, nor Settings, Server or a pool ticket in its place. */
  const viewing = (): boolean => !layout.listing() && session.scope()?.workItemId != null && !away();
  /** Whether a hold can go to a work item: a provider that can dictate here, a work item in view, and the composer hidden. */
  const holdable = (): boolean => dictation.supported && viewing() && !composerShows();
  /** Whether the button shows for a hold of its own: the setting on and a touch screen, where a hold can go to a work item. */
  /** Whether the setting is on with a touch screen, whether the button shows now or not: the page then shows its toast as on a phone (toast.css). */
  const enabledOnTouch = (): boolean => settings.holdToTalk() && slice.get().touch;
  const alone = (): boolean => enabledOnTouch() && holdable();
  /**
   * Whether the button shows to hold the composer's mic: the setting on, a touch screen in landscape outside the phone's layout, as a tablet held
   * in both hands, whose thumb is far from the composer's mic (in portrait it is within reach), and a work item in view whose composer shows its mic.
   */
  const boxed = (): boolean => settings.holdToTalk() && slice.get().touch && !slice.get().portrait && !layout.phone() && viewing() && composerShows() && composer.micShown();
  /** Whether the button shows, for a hold of its own or of the composer's mic. */
  const present = (): boolean => alone() || boxed();
  /**
   * Why the button cannot take a hold now, or null when it can: it needs a work item shown with no view over it, whose current session takes
   * a message, while the composer's mic is off and its last words are in; a hold also needs its own work item and session still shown.
   */
  const reason = (): string | null => {
    const shown = session.session();
    const scoped = session.scope()?.workItemId;
    // A not-started work item's start draft takes the words into its box.
    const starting = shown === null && scoped != null && composer.start.holds(composer.keyOf(scoped));

    return cover !== null
      ? cover
      : !connection.connected()
        ? HOLD_WHY.offline
        : composer.frozen()
          ? HOLD_WHY.frozen
        : starting
          ? composer.dictating() || composer.micHeld()
            ? HOLD_WHY.composerMic
            : target !== null && moved(target)
              ? HOLD_WHY.moved
              : null
        : shown === null
          ? HOLD_WHY.noSession
          : shown.conversation !== 'full'
            ? HOLD_WHY.noMessage
            : !composer.talks()
              ? HOLD_WHY.newSession
              : composer.dictating() || composer.micHeld()
                ? HOLD_WHY.composerMic
                : composer.get().live !== ''
                  ? HOLD_WHY.composerWords
                  : target !== null && moved(target)
                    ? HOLD_WHY.moved
                    : null;
  };
  /** Whether the hold, the key's or the button's, can go on: the button shows, or the key holds, and the work item can take it. */
  const available = (): boolean => (slice.get().key ? holdable() : alone()) && reason() === null;

  const begin = (key = false): void => {
    const scope = session.scope();
    const shown = session.session();

    if (scope?.workItemId == null || (shown === null && !composer.start.holds(composer.keyOf(scope.workItemId)))) {
      return;
    }

    target = { workItemId: composer.keyOf(scope.workItemId), sessionId: shown?.id ?? '' };
    said = null;
    voice.mics.claim(yieldMic);
    set({ phase: 'holding', words: '', live: '', outside: false, key });
    dictation.start();
  };
  /** Released on the button: the words still being heard are finished, then sent. */
  const release = (): void => {
    set({ phase: 'finishing', outside: false });
    waits = composer.get().sending;

    if (dictation.running) {
      dictation.stop();
    } else {
      finish();
    }
  };

  touch?.addEventListener('change', () => set({ touch: touch.matches }), { signal });
  portrait?.addEventListener('change', () => set({ portrait: portrait.matches }), { signal });
  // Another mic started: a hold, held or finishing, ends at once with nothing sent.
  signal.addEventListener('abort', voice.mics.join(yieldMic));
  // A hold ends with nothing sent when the page is hidden, as when you switch apps, or left.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && lose((heard) => holdLost(HOLD_LOST.hidden, heard)), { signal });
  window.addEventListener('pagehide', () => lose((heard) => holdLost(HOLD_LOST.hidden, heard)), { signal });
  signal.addEventListener('abort', () => discard());

  const { handlers } = pressHold({
    disc: (zone) => zone.querySelector('.hold-talk-disc') ?? zone,
    down: (event) => {
      if (slice.get().phase !== 'idle') {
        if (slice.get().phase === 'sending') {
          event.preventDefault();
          showToast(HOLD_WHY.sending, 'default');
        }

        return false;
      }

      const why = reason();

      // Dimmed, a press says why rather than listening.
      if (why !== null) {
        event.preventDefault();
        showToast(why, 'default');
        return false;
      }

      begin();
      return true;
    },
    // A finger whose own hold ended changes nothing of a key's.
    slid: (away) => slice.get().phase === 'holding' && !slice.get().key && away !== slice.get().outside && set({ outside: away }),
    up: (away, held) => {
      if (slice.get().phase !== 'holding' || slice.get().key) {
        return;
      }

      if (away) {
        discard();
      } else if (held) {
        release();
      } else {
        // A tap sends nothing; words it heard go below the draft.
        lose(() => HOLD_BELOW, true);
      }
    },
    // The browser took the touch, as for a scroll or a system gesture, or the button lost it before its release: nothing is sent, and the
    // words go below the draft.
    lost: () => void (!slice.get().key && lose((heard) => holdLost(HOLD_LOST.touch, heard))),
  });

  /**
   * The button's press while the composer shows: the composer's mic's own press, a tap turning dictation on or off and a hold sending the box;
   * it looks held while the press it took lasts (`boxPress`, its pointer and button).
   */
  const boxWhy = (): string | null => cover ?? (composer.frozen() ? HOLD_WHY.frozen : null);
  let boxPress: { pointerId: number; zone: Element } | null = null;
  const boxHandlers = {
    ...composer.micHandlers,
    onPointerDown: (event: PointerEvent): void => {
      const why = boxWhy();

      if (why !== null) {
        event.preventDefault();
        showToast(why, 'default');
        return;
      }

      composer.micHandlers.onPointerDown(event);
      // The press took the pointer.
      if (event.defaultPrevented) {
        boxPress = { pointerId: event.pointerId, zone: event.currentTarget as Element };
        set({ boxHeld: true });
      }
    },
    onPointerUp: (event: PointerEvent): void => {
      boxPress = null;
      set({ boxHeld: false });
      composer.micHandlers.onPointerUp(event);
    },
    onPointerCancel: (event: PointerEvent): void => {
      boxPress = null;
      set({ boxHeld: false });
      composer.micHandlers.onPointerCancel(event);
    },
    onLostPointerCapture: (event: PointerEvent): void => {
      boxPress = null;
      set({ boxHeld: false });
      composer.micHandlers.onLostPointerCapture(event);
    },
  };

  /** The hold-to-talk key's hold on the button's line, while the composer is hidden: a tap turns on the composer's dictation, which shows it. */
  const lineKey: KeyCalls = {
    down: () => {
      begin(true);
      return slice.get().phase === 'holding';
    },
    up: (held) => {
      if (slice.get().phase !== 'holding' || !slice.get().key) {
        return;
      }

      if (held) {
        release();
      } else {
        lose(() => HOLD_BELOW, true);
        composer.dictate();
      }
    },
    active: () => slice.get().key && slice.get().phase === 'holding',
    cancel: () => void (slice.get().key && discard()),
    lost: (cause) => void (slice.get().key && lose((heard) => holdLost(keyLostWhy(cause), heard))),
  };
  /** The composer's mic held with the key; a press it does not take says why. */
  const boxKey: KeyCalls = {
    ...composer.micKey,
    down: () => {
      if (composer.micKey.down()) {
        return true;
      }

      const why = reason();

      if (why !== null) showToast(why, 'default');
      return false;
    },
  };
  /** The key's text as last parsed, and the combination it names. */
  let parsed: { text: string; combo: KeyCombo | null } = { text: '', combo: null };

  keyHold({
    combo: () => {
      const text = settings.holdToTalkKey();

      if (parsed.text !== text) parsed = { text, combo: parseKeyCombo(text) };
      return parsed.combo;
    },
    pick: (event) => {
      if (!dictation.supported || !viewing() || !keyFree(document)) {
        return null;
      }

      // A send under way, or a hold of the button, keeps the key from starting another.
      if (slice.get().phase !== 'idle') {
        event.preventDefault();
        if (slice.get().phase === 'sending') showToast(HOLD_WHY.sending, 'default');
        return null;
      }

      // Another work item opening hides the composer's work item without hiding the composer, whose box is not the one opening.
      if (cover !== null) {
        event.preventDefault();
        showToast(cover, 'default');
        return null;
      }

      if (!composer.hidden()) {
        return boxKey;
      }

      const why = reason();

      if (why !== null) {
        event.preventDefault();
        showToast(why, 'default');
        return null;
      }

      return lineKey;
    },
    window,
    document,
    signal,
  });

  /**
   * The button and its line, while it is present: dimmed, with why, while it cannot take a hold, as while another work item opens over the one
   * shown (`covered`, why, or null).
   */
  const Button = ({ covered }: { covered: string | null }): VNode | null => {
    const state = useSlice(slice);

    cover = covered;
    const shown = alone();
    /** A hold of the key, which shows its line with the button absent too. */
    const keyed = state.key && state.phase !== 'idle';
    const why = shown || keyed ? reason() : null;
    const sending = state.phase === 'sending';
    const slow = useReadDelay(sending, null, SENDING_DELAY_MS);
    const line = useRef<HTMLDivElement>(null);

    // The work item, its session or its state changed under a hold, the work item left the view or the composer came to show, the page went
    // offline or the button went away: nothing is sent, and the words go to its draft.
    useLayoutEffect(() => {
      if (!shown && (composerShows() || !viewing())) {
        lose(() => HOLD_KEPT, true);
      } else if (!shown && !keyed) {
        lose((heard) => holdLost(HOLD_LOST.gone, heard), true);
      } else if (why === HOLD_WHY.offline) {
        lose((heard) => holdLost(HOLD_LOST.offline, heard));
      } else if (why !== null) {
        lose((heard) => (heard ? HOLD_KEPT : why));
      }
    });
    // The newest words stay in view at the line's right end.
    useLayoutEffect(() => {
      if (line.current !== null) {
        line.current.scrollLeft = line.current.scrollWidth;
      }
    });

    if (!shown && !keyed) {
      return boxed() ? <BoxButton held={state.boxHeld} why={boxWhy()} /> : null;
    }

    const heard = state.words !== '' || state.live !== '';
    const look = state.outside ? 'cancel' : sending || (state.phase === 'idle' && why !== null) ? 'unavailable' : state.phase === 'idle' ? 'idle' : 'held';
    const said = sending ? HOLD_WHY.sending : why;
    const lined = slow || state.phase === 'holding' || (state.phase === 'finishing' && heard);

    const lineShown = lined ? (
      <div class={`hold-talk-line ${look}${shown ? '' : ' alone'}`} ref={line}>
        {state.outside ? (
          <span class="hold-talk-note">
            <span class="codicon codicon-close" aria-hidden="true"></span>
            {HOLD_CANCEL}
          </span>
        ) : heard ? (
          <span class="hold-talk-words">
            {state.words}
            {state.live === '' ? null : <span class="hold-talk-live">{state.words === '' ? state.live : ` ${state.live}`}</span>}
          </span>
        ) : (
          <span class="hold-talk-note">{sending ? 'Sending…' : HOLD_LISTENING}</span>
        )}
        {state.key && state.phase === 'holding' ? <span class="hold-talk-hint">{KEY_CANCEL_HINT}</span> : null}
      </div>
    ) : null;

    // Held with the key, the line shows without the button where the button is off.
    if (!shown) {
      return lineShown;
    }

    return (
      <>
        {lineShown}
        <button
          type="button"
          class={`hold-talk ${look} ${state.mic}`}
          data-tip={said ?? HOLD_NAME}
          aria-label={HOLD_NAME}
          aria-disabled={said === null ? undefined : 'true'}
          aria-description={said ?? undefined}
          aria-pressed={state.phase === 'holding' ? 'true' : 'false'}
          aria-busy={state.phase === 'finishing' || state.phase === 'sending' ? 'true' : undefined}
          tabIndex={-1}
          {...handlers}
        >
          <span class="hold-talk-disc">
            <span class="mic-glyph">
              <span class={`codicon codicon-${state.outside ? 'close' : look === 'held' ? 'mic-filled' : 'mic'}`} aria-hidden="true"></span>
              {state.mic === 'starting' && !state.outside ? <span class="mic-ring" aria-hidden="true"></span> : null}
            </span>
          </span>
        </button>
      </>
    );
  };

  /** The button while it holds the composer's mic, its look and mic state the composer's; the composer's box and mic show the words. */
  const BoxButton = ({ held, why }: { held: boolean; why: string | null }): VNode => {
    const { micHold, dictation: mic } = composer.get();
    const look = micHold === 'away' ? 'cancel' : held ? 'held' : why === null ? 'idle' : 'unavailable';

    // Gone under a press, as when the screen turns to portrait, it gets no release: the press ends as the button losing it does, sending nothing.
    useLayoutEffect(
      () => () => {
        if (boxPress !== null) boxHandlers.onLostPointerCapture({ pointerId: boxPress.pointerId, currentTarget: boxPress.zone, timeStamp: performance.now() } as unknown as PointerEvent);
      },
      [],
    );

    return (
      <button
        type="button"
        class={`hold-talk ${look} ${mic}`}
        data-tip={why ?? HOLD_BOX_NAME}
        aria-label={HOLD_BOX_NAME}
        aria-disabled={why === null ? undefined : 'true'}
        aria-description={why ?? undefined}
        aria-pressed={held ? 'true' : 'false'}
        tabIndex={-1}
        {...boxHandlers}
      >
        <span class="hold-talk-disc">
          <span class="mic-glyph">
            <span class={`codicon codicon-${look === 'cancel' ? 'close' : held ? 'mic-filled' : 'mic'}`} aria-hidden="true"></span>
            {mic === 'starting' && look !== 'cancel' ? <span class="mic-ring" aria-hidden="true"></span> : null}
          </span>
        </span>
      </button>
    );
  };

  return {
    // ---- Selectors ----
    get: slice.get,
    subscribe: slice.subscribe,
    /** Whether the button shows, dimmed or not: the page leaves room for it in the corner. */
    present,
    /** Whether the button shows to hold the composer's mic, so the page places it clear of the composer. */
    boxed,
    enabledOnTouch,
    Button,
  };
}

export type HoldToTalk = ReturnType<typeof holdToTalk>;
