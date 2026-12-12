// The experimental hold-to-talk button (`web.holdToTalk`): on a touch screen with speech recognition, a round mic in the screen's bottom right
// corner, where a right thumb rests on a tablet held in both hands, while a work item is in view: not on the phone's list, Task Manager,
// Settings or a pool ticket, nor over the phone's Chat tab, whose composer has its own mic. A press anywhere in the invisible zone around it
// (composer.css) holds it. Held, it takes dictation with the browser's speech recognition (dictation.ts) and shows the words on a line beside
// it; released, it sends them alone through the composer's Send path to the work item shown once every word is final; slid clearly away
// (`HOLD_CANCEL_PX`, pressHold.ts, whose press the composer's mic shares), it drops them. While the work item cannot take the words (a session that takes no
// message, another work item opening, the composer's own dictation) it stays in its corner, dimmed, and a press says why instead of
// listening. Only this module writes the `holdToTalk` slice. One dictation at a time: a hold ends when another of the page's mics starts.
// While the composer shows when the hold starts, the hold dictates into its box as the composer's mic does, and its release sends the whole box
// as Send does; slid away, it sends nothing and leaves its words in the box to edit. The place a hold's words go is chosen as it starts and kept to its end. A hold on its own line
// that ends before its release, other than by sliding off, sends nothing and puts its words below its work item's draft, with why; one in the
// box leaves its words there, with why.
// The hold-to-talk key (`web.holdToTalkKey`, Ctrl+Space by default) holds the same way on any device with speech recognition, the button on or
// not, while a work item is in view and the focus is not in another text field, a menu, a dialog or the console (`keyFree`): while the composer
// shows, it holds the composer's mic, whose tap and hold it shares; otherwise its words show on the button's line, drawn alone without the
// button, and go alone. Esc cancels, dropping the words, and a tap turns the composer's dictation on, as the mic's tap does.
import { parseKeyCombo } from '@volant/shared/settings/keyCombo';
import type { KeyCombo } from '@volant/shared/settings/keyCombo';
import type { VNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { WebSettingsSlice } from '../settings/webSettings.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import { useSlice } from '../shell/store.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import type { ComposerFeature } from './composerFeature.js';
import { Dictation, HIDDEN_STOP, restartsFor, RESUMED } from './dictation.js';
import type { RecognitionClass } from './dictation.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { PressEnd } from './pageVoice.js';
import { HOLD_KEEP, HOLD_LOST, holdLost, KEY_CANCEL_HINT, keyFree, keyHold, keyLostWhy, pressHold } from './pressHold.js';
import type { KeyCalls } from './pressHold.js';
import type { SessionSlice } from './sessionSlice.js';
import type { MicState } from './voiceControls.js';

/** The button's accessible name and tooltip. */
export const HOLD_NAME = 'Hold to talk. Release to send what you said; slide away to cancel.';
/** The button's accessible name and tooltip while the composer shows, whose box a hold dictates into. */
export const HOLD_NAME_BOX = 'Hold to talk into the message box. Release to send the box; slide away to keep the words there without sending.';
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
  composerMic: "Stop the composer's mic to hold to talk.",
  composerWords: "Wait for the composer's dictation to finish.",
  moved: 'The work item or session changed.',
} as const;
/** A touch screen, as tokens.css sets its touch targets for. */
export const TOUCH_QUERY = '(hover: none), (pointer: coarse)';

/** `idle`, or held, or released and waiting for the last words, or sending them; a new hold starts only once the send answered. */
export type HoldPhase = 'idle' | 'holding' | 'finishing' | 'sending';

export interface HoldState {
  /** Whether the device has a touch screen. */
  readonly touch: boolean;
  readonly phase: HoldPhase;
  readonly mic: MicState;
  /** Words heard that will not change. */
  readonly words: string;
  /** Words heard that may still change. */
  readonly live: string;
  /** Whether the finger is off the button, so releasing cancels. */
  readonly outside: boolean;
  /** Whether the hold dictates into the composer's box, which shows its words, rather than on its own line. */
  readonly box: boolean;
  /** Whether the hold-to-talk key holds it, rather than the button. */
  readonly key: boolean;
}

export interface HoldPorts {
  readonly store: Store;
  /** The browser's speech recognition, null where it has none. */
  readonly Recognition: RecognitionClass | null;
  /** The touch screen query (`TOUCH_QUERY`), null where the browser has no `matchMedia`. */
  readonly touch: Pick<MediaQueryList, 'matches' | 'addEventListener'> | null;
  /** Ends its listeners and any hold with the page. */
  readonly signal: AbortSignal;
}

export interface HoldOwners {
  readonly settings: Pick<WebSettingsSlice, 'holdToTalk' | 'holdToTalkKey'>;
  readonly session: Pick<SessionSlice, 'scope' | 'session'>;
  readonly composer: Pick<ComposerFeature, 'talks' | 'dictating' | 'micHeld' | 'get' | 'subscribe' | 'hidden' | 'sendWords' | 'giveBack' | 'keyOf' | 'voice' | 'holdDictate' | 'holdSend' | 'holdFinish' | 'micKey' | 'dictate'>;
  readonly layout: Pick<PageLayoutSlice, 'listing' | 'phone'>;
  readonly connection: { connected(): boolean };
  /** Brings the conversation to its end for a send, as the composer's Send does. */
  readonly conversation: { toEnd(): void };
  /** Whether the Chat tab is chosen. */
  readonly tabs: Pick<TabCommands, 'homeChosen'>;
  /** Whether Settings, Task Manager, the worktree browser or a pool ticket takes the work item's place. */
  readonly away: () => boolean;
}

const IDLE = { phase: 'idle', words: '', live: '', outside: false, box: false, key: false } as const;

/** Adds the `holdToTalk` slice and gives the button the page's tree draws, with why a view covers the work item, if one does. */
export function holdToTalk({ store, Recognition, touch, signal }: HoldPorts, { settings, session, composer, layout, connection, conversation, tabs, away }: HoldOwners) {
  const slice = store.own<'holdToTalk', HoldState>('holdToTalk', { touch: touch?.matches === true, mic: 'off', ...IDLE });
  const voice = composer.voice;
  const set = (change: Partial<HoldState>): void => slice.set({ ...slice.get(), ...change });
  /** The work item and session a hold started in, which its words go to; null while idle. */
  /** The work item a hold started in, by its key (`itemKey`), and its session. */
  let target: { workItemId: string; sessionId: string } | null = null;
  /** Whether the recognition has not ended yet, and why it stopped when the operator did not ask, until its end is handled. */
  let running = false;
  let said: string | null = null;
  /** Why another work item opening keeps the button from a hold, as the page's tree last drew it; null with none. */
  let cover: string | null = null;
  /** The press that is ending the hold, for the log line of the dictation end it causes; null otherwise. */
  let pressEnd: PressEnd | null = null;

  const reset = (): void => {
    target = null;
    said = null;
    // A hold in the box showed the composer's mic state, which is not the hold's own any more.
    set(slice.get().box ? { ...IDLE, mic: 'off' } : IDLE);
  };
  /**
   * Stops at once and sends nothing: a hold on its own line drops its words, and one in the box leaves them there, those still being heard as
   * they are. A send already on its way goes on. `cause` names why for the log.
   */
  const discard = (cause: string): void => {
    const { phase, box } = slice.get();

    if (phase === 'idle' || phase === 'sending') {
      return;
    }

    reset();
    running = false;

    if (!box) {
      dictation.abort(cause);
    } else {
      composer.holdFinish(cause, null, pressEnd ?? undefined);
    }
  };
  /** Puts a hold's words below the draft of the work item it started in, with `error` above the box; with no words, only says `error`. */
  const keepWords = (to: { workItemId: string } | null, heard: string, error: string): void => {
    if (to !== null && heard !== '') {
      composer.giveBack(to.workItemId, heard, error, true);
    } else {
      showToast(error);
    }
  };
  /**
   * Ends a hold before its release at once: nothing is sent. A hold on its own line puts the words heard so far, those that might still change
   * too, below the draft of the work item the hold started in, with `error`, or with no words, `quiet` says nothing; a hold in the box leaves
   * them there and says `said`. `cause` names why for the log.
   */
  const lose = (cause: string, said: string | null, error: (heard: boolean) => string, quiet = false): void => {
    const { phase, words, live, box } = slice.get();
    const to = target;

    if (phase === 'idle' || phase === 'sending') {
      return;
    }

    if (box) {
      reset();
      running = false;
      composer.holdFinish(cause, said, pressEnd ?? undefined);
      return;
    }

    const heard = [words, live].filter((one) => one !== '').join(' ');

    discard(cause);

    if (heard !== '' || !quiet) {
      keepWords(to, heard, error(heard !== ''));
    }
  };
  /**
   * Sends the words heard, once the recognition has ended, to the work item and session the hold started in, while the button is still
   * available there; otherwise they go below that work item's draft. The next hold waits for the send's answer, so two holds with the same
   * words are two messages, not one send tried again.
   */
  const finish = (): void => {
    const words = slice.get().words;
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

    reset();
    set({ phase: 'sending' });
    conversation.toEnd();
    void composer.sendWords(to.workItemId, to.sessionId, words).finally(() => slice.get().phase === 'sending' && set(IDLE));
  };
  const dictation = new Dictation(Recognition, {
    lang: () => navigator.language,
    interim: (words) => set({ live: words }),
    final: (words) => set({ words: slice.get().words === '' ? words : `${slice.get().words} ${words}` }),
    state: () => slice.get().mic,
    set: (mic) => mic !== slice.get().mic && set({ mic }),
    failed: (error) => {
      said = error;
    },
    unheard: (message) => showToast(message),
    // A recognition that failed sends nothing and puts its words below the draft, with why; one the browser ended while held keeps them for the
    // release, and says why it stopped listening.
    ended: (end) => {
      const why = said;
      const { phase, words } = slice.get();
      const to = target;

      running = false;
      said = null;
      voice.report('hold', end, pressEnd ?? undefined);

      if (phase === 'idle' || phase === 'sending') {
        return;
      }

      if (end.cause.startsWith('error:') || end.cause === 'start-failed') {
        const error = why ?? 'Dictation stopped.';

        reset();
        keepWords(to, words, words === '' ? error : `${error} ${HOLD_BELOW}`);
      } else if (phase === 'finishing') {
        finish();
      } else if (why !== null) {
        showToast(why);
      }
    },
    continued: (end) => {
      voice.report('hold', end);
      if (end.resumed) showToast(RESUMED, 'info');
    },
    restarts: restartsFor(navigator.userAgent),
    microphone: voice.microphone,
  });
  /** Another of the page's mics started: the hold ends, its words below the draft; one in the box ends with the composer's dictation. */
  const yieldMic = (): void => void (!slice.get().box && lose('other-mic', null, (heard) => holdLost(HOLD_LOST.otherMic, heard), true));
  /**
   * How the composer's dictation for a hold in the box ended: the hold's own release or cancel changes nothing more; the browser ending it
   * leaves the hold held, so its release sends the box; any other end, a Send pressed during the hold too, ends the hold, its words in the box
   * or sent, so its release sends nothing.
   */
  const boxEnded = (cause: string): void => {
    running = false;

    if (slice.get().phase === 'idle' || slice.get().phase === 'sending' || cause === 'release' || cause === 'cancel') {
      return;
    }

    if (cause === 'browser-end') {
      set({ mic: 'off' });
    } else {
      reset();
    }
  };
  /** Whether the work item or session shown is no longer the one a hold started in. */
  const moved = (to: { workItemId: string; sessionId: string }): boolean => {
    const shown = session.scope()?.workItemId;

    return shown == null || composer.keyOf(shown) !== to.workItemId || session.session()?.id !== to.sessionId;
  };
  /** Whether the phone shows a work item's Chat tab, whose composer, with its own mic, takes the bottom of the screen. */
  const phoneChat = (): boolean => layout.phone() && !layout.listing() && tabs.homeChosen() && !composer.hidden();
  /** Whether a work item is in view: not the phone's list, nor Settings, Task Manager or a pool ticket in its place. */
  const viewing = (): boolean => !layout.listing() && session.scope()?.workItemId != null && !away();
  /** Whether a hold can go to a work item: speech recognition, a work item in view, and not over the phone's composer. */
  const holdable = (): boolean => dictation.supported && viewing() && !phoneChat();
  /** Whether the button shows: the setting on and a touch screen, where a hold can go to a work item. */
  const present = (): boolean => settings.holdToTalk() && slice.get().touch && holdable();
  /**
   * Why the button cannot take a hold now, or null when it can: it needs a work item shown with no view over it, whose current session takes
   * a message, while the composer's mic is off and its last words are in; a hold also needs its own work item and session still shown.
   */
  /** Whether a hold dictates into the composer's box now, whose dictation is then the hold's own. */
  const boxHold = (): boolean => slice.get().box && slice.get().phase !== 'idle';
  const reason = (): string | null => {
    const shown = session.session();

    return cover !== null
      ? cover
      : !connection.connected()
        ? HOLD_WHY.offline
        : shown === null
          ? HOLD_WHY.noSession
          : shown.conversation !== 'full'
            ? HOLD_WHY.noMessage
            : !composer.talks()
              ? HOLD_WHY.newSession
              : (composer.dictating() || composer.micHeld()) && !boxHold()
                ? HOLD_WHY.composerMic
                : composer.get().live !== '' && !boxHold()
                  ? HOLD_WHY.composerWords
                  : target !== null && moved(target)
                    ? HOLD_WHY.moved
                    : null;
  };
  /** Whether the hold, the key's or the button's, can go on: the button shows, or the key holds, and the work item can take it. */
  const available = (): boolean => (slice.get().key ? holdable() : present()) && reason() === null;

  const begin = (key = false): void => {
    const scope = session.scope();
    const shown = session.session();

    if (scope?.workItemId == null || shown === null) {
      return;
    }

    target = { workItemId: composer.keyOf(scope.workItemId), sessionId: shown.id };
    said = null;

    // Into the box while the composer shows; the composer's mic finishes the page's other mics.
    if (!composer.hidden() && composer.holdDictate(boxEnded)) {
      running = true;
      set({ phase: 'holding', words: '', live: '', outside: false, box: true, key, mic: composer.get().dictation });
      return;
    }

    voice.mics.claim(yieldMic);
    running = true;
    set({ phase: 'holding', words: '', live: '', outside: false, box: false, key });
    dictation.start();
  };
  /** Released on the button: the words still being heard are finished, then sent; in the box, the whole box goes as Send sends it. */
  const release = (): void => {
    // The page may not have drawn the change yet: the work item or its session changed under the hold, so nothing is sent.
    if (slice.get().box && target !== null && moved(target)) {
      lose('lost-target', holdLost(HOLD_LOST.moved, false), () => HOLD_KEPT);
      return;
    }

    if (slice.get().box) {
      set({ phase: 'sending', outside: false });
      conversation.toEnd();
      void composer.holdSend().finally(() => {
        running = false;
        if (slice.get().phase === 'sending') reset();
      });
      return;
    }

    set({ phase: 'finishing', outside: false });

    if (running) {
      dictation.stop();
    } else {
      finish();
    }
  };

  touch?.addEventListener('change', () => set({ touch: touch.matches }), { signal });
  // A hold in the box shows the composer's mic state.
  signal.addEventListener(
    'abort',
    composer.subscribe((next) => slice.get().box && slice.get().phase === 'holding' && next.dictation !== 'off' && next.dictation !== slice.get().mic && set({ mic: next.dictation })),
  );
  // Another mic started: a hold, held or finishing, ends at once with nothing sent.
  signal.addEventListener('abort', voice.mics.join(yieldMic));
  // A hold ends with nothing sent when the page is hidden, as when you switch apps.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && lose('hidden', HIDDEN_STOP, (heard) => holdLost(HOLD_LOST.hidden, heard)), { signal });
  signal.addEventListener('abort', () => discard('closed'));

  /** Ends the hold with `end` as the press, which the log line of the dictation end it causes carries. */
  const endPress = (end: PressEnd, run: () => void): void => {
    pressEnd = end;

    try {
      run();
    } finally {
      pressEnd = null;
    }
  };
  const { handlers } = pressHold({
    disc: (zone) => zone.querySelector('.hold-talk-disc') ?? zone,
    down: (event) => {
      if (slice.get().phase !== 'idle') {
        return false;
      }

      const why = reason();

      // Dimmed, a press says why rather than listening.
      if (why !== null) {
        event.preventDefault();
        showToast(why);
        return false;
      }

      begin();
      return true;
    },
    slid: (away) => slice.get().phase === 'holding' && away !== slice.get().outside && set({ outside: away }),
    up: (away, end) => {
      if (slice.get().phase !== 'holding') {
        return;
      }

      if (away) {
        endPress(end, () => discard('cancel'));
      } else {
        release();
      }
    },
    // The browser took the touch, as for a scroll or a system gesture, or the button lost it before its release: nothing is sent, and the
    // words go below the draft.
    lost: (end, cause) => endPress(end, () => lose(cause, holdLost(HOLD_LOST.touch, false), (heard) => holdLost(HOLD_LOST.touch, heard))),
  });

  /** Whether a press of the hold-to-talk key is still a tap, shorter than `HOLD_PRESS_MS`. */
  let keyTap = false;
  /** The hold-to-talk key's hold on the button's line, while the composer is hidden: a tap turns on the composer's dictation, which shows it. */
  const lineKey: KeyCalls = {
    down: () => {
      begin(true);
      keyTap = true;
      return slice.get().phase === 'holding';
    },
    held: () => {
      keyTap = false;
    },
    up: (end) => {
      if (slice.get().phase !== 'holding' || !slice.get().key) {
        return;
      }

      if (keyTap) {
        endPress(end, () => discard('tap'));
        composer.dictate();
      } else {
        release();
      }
    },
    active: () => slice.get().key && slice.get().phase === 'holding',
    cancel: (end) => void (slice.get().key && endPress(end, () => discard('cancel'))),
    lost: (end, cause) => void (slice.get().key && endPress(end, () => lose(cause, holdLost(keyLostWhy(cause), false), (heard) => holdLost(keyLostWhy(cause), heard)))),
  };
  /** The composer's mic held with the key; a press it does not take says why. */
  const boxKey: KeyCalls = {
    ...composer.micKey,
    down: () => {
      if (composer.micKey.down()) {
        return true;
      }

      const why = reason();

      if (why !== null) showToast(why);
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
        return null;
      }

      // Another work item opening hides the composer's work item without hiding the composer, whose box is not the one opening.
      if (cover !== null) {
        event.preventDefault();
        showToast(cover);
        return null;
      }

      if (!composer.hidden()) {
        return boxKey;
      }

      const why = reason();

      if (why !== null) {
        event.preventDefault();
        showToast(why);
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
    const shown = present();
    /** A hold of the key, which shows its line with the button absent too. */
    const keyed = state.key && state.phase !== 'idle';
    const why = shown || keyed ? reason() : null;
    const line = useRef<HTMLDivElement>(null);

    // The work item, its session or its state changed under a hold, the work item left the view or the phone's Chat tab took its place, the
    // page went offline or the button went away: nothing is sent, and the words go to its draft.
    useLayoutEffect(() => {
      if (!shown && (phoneChat() || !viewing())) {
        lose('lost-target', holdLost(HOLD_LOST.moved, false), () => HOLD_KEPT, true);
      } else if (!shown && !keyed) {
        lose('button-gone', null, (heard) => holdLost(HOLD_LOST.gone, heard), true);
      } else if (why === HOLD_WHY.offline) {
        lose('offline', holdLost(HOLD_LOST.offline, false), (heard) => holdLost(HOLD_LOST.offline, heard));
      } else if (why !== null) {
        lose('lost-target', holdLost(HOLD_LOST.moved, false), (heard) => (heard ? HOLD_KEPT : why));
      }
    });
    // The newest words stay in view at the line's right end.
    useLayoutEffect(() => {
      if (line.current !== null) {
        line.current.scrollLeft = line.current.scrollWidth;
      }
    });

    if (!shown && !keyed) {
      return null;
    }

    const heard = state.words !== '' || state.live !== '';
    const look = state.outside ? 'cancel' : state.phase === 'idle' ? (why === null ? 'idle' : 'unavailable') : 'held';
    // A hold in the box shows its words there, so its line shows only what a release slid away does.
    const lined = state.box ? state.phase === 'holding' && state.outside : state.phase === 'holding' || (state.phase === 'finishing' && heard);
    // Idle, a hold would go into the box while the composer shows.
    const name = (state.phase === 'idle' ? !composer.hidden() : state.box) ? HOLD_NAME_BOX : HOLD_NAME;

    const lineShown = lined ? (
      <div class={`hold-talk-line ${look}${shown ? '' : ' alone'}`} ref={line}>
        {state.outside ? (
          <span class="hold-talk-note">
            <span class="codicon codicon-close" aria-hidden="true"></span>
            {state.box ? HOLD_KEEP : HOLD_CANCEL}
          </span>
        ) : heard ? (
          <span class="hold-talk-words">
            {state.words}
            {state.live === '' ? null : <span class="hold-talk-live">{state.words === '' ? state.live : ` ${state.live}`}</span>}
          </span>
        ) : (
          <span class="hold-talk-note">{HOLD_LISTENING}</span>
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
          title={why ?? name}
          aria-label={name}
          aria-disabled={why === null ? undefined : 'true'}
          aria-description={why ?? undefined}
          aria-pressed={state.phase === 'holding' ? 'true' : 'false'}
          aria-busy={state.phase === 'finishing' || state.phase === 'sending' ? 'true' : undefined}
          tabIndex={-1}
          {...handlers}
        >
          <span class="hold-talk-disc">
            <span class="mic-glyph">
              <span class={`codicon codicon-${state.outside ? 'close' : state.phase === 'idle' ? 'mic' : 'mic-filled'}`} aria-hidden="true"></span>
              {state.mic === 'starting' && !state.outside ? <span class="mic-ring" aria-hidden="true"></span> : null}
            </span>
          </span>
        </button>
      </>
    );
  };

  return {
    // ---- Selectors ----
    get: slice.get,
    subscribe: slice.subscribe,
    /** Whether the button shows, dimmed or not: the page leaves room for it in the corner. */
    present,
    Button,
  };
}

export type HoldToTalk = ReturnType<typeof holdToTalk>;
