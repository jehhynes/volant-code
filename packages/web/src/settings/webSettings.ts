// The web settings slice: the settings the server sends the page in its `hello` and each `settings` event,
// Focus mode (`web.focusMode`), Show message times and notes (`web.messageTimes`), embedded link tabs (`web.iframeBrowser`), the
// dictation plugin (`web.dictation`), Hold to talk (`web.holdToTalk`) and its key (`web.holdToTalkKey`), the color scheme (`web.appearance.scheme`) and each color scheme's background image (`web.background.<scheme>`
// and the image's version), and the themes' stylesheet (`web.appearance.theme`). Only this module writes it.
import type { PageBackgrounds, PageEvent } from '@volant/shared/routes/pageEvents';
import type { PageAppearance } from '@volant/shared/routes/themeRoutes';
import type { SchemeChoice } from '@volant/shared/settings/backgroundScheme';
import { DEFAULT_HOLD_KEY } from '@volant/shared/settings/keyCombo';
import type { Store } from '../shell/store.js';

export interface WebSettings {
  readonly focusMode: boolean;
  readonly messageTimes: boolean;
  readonly iframeBrowser: boolean;
  /** The dictation plugin's ID, or `off`; null until the server names it. */
  readonly dictation: string | null;
  readonly holdToTalk: boolean;
  /** The key held to talk, such as `Ctrl+Space`. */
  readonly holdToTalkKey: string;
  /** The color scheme the page shows; null until the server names it, while the page keeps the one boot.js set. */
  /** `web.language`, null before the server named it. */
  readonly language: string | null;
  readonly scheme: SchemeChoice | null;
  /** Each scheme's background image's Dim, Blur and version; null until the server names them. */
  readonly background: Readonly<PageBackgrounds> | null;
  /** The themes' stylesheet and token files, and why a theme did not load; null until the server names them. */
  readonly appearance: Readonly<PageAppearance> | null;
}

/** Adds the web settings slice to the store and gives its selectors and the page's writes from its stream. */
export function webSettings(store: Store) {
  const slice = store.own<'webSettings', WebSettings>('webSettings', { focusMode: true, messageTimes: false, iframeBrowser: false, dictation: null, holdToTalk: false, holdToTalkKey: DEFAULT_HOLD_KEY, language: null, scheme: null, background: null, appearance: null });

  return {
    // ---- Selectors ----
    /** The whole slice, for the page's state the features that read it whole still take. */
    get: slice.get,
    subscribe: slice.subscribe,
    /** Whether embedded link tabs are enabled. */
    iframeBrowser: (): boolean => slice.get().iframeBrowser,
    /** The dictation plugin's ID, or `off`; null before the server named it. */
    dictation: (): string | null => slice.get().dictation,
    /** Whether the hold-to-talk button is on. */
    holdToTalk: (): boolean => slice.get().holdToTalk,
    /** The key held to talk. */
    holdToTalkKey: (): string => slice.get().holdToTalkKey,
    /** The language chosen, or `system`; null before the server named it. */
    language: (): string | null => slice.get().language,
    /** The color scheme the page shows, or null before the server named it. */
    scheme: (): SchemeChoice | null => slice.get().scheme,
    /** Each scheme's background image's Dim, Blur and version, or null before the server named them. */
    background: (): Readonly<PageBackgrounds> | null => slice.get().background,
    /** The themes' stylesheet, token files and failures, or null before the server named them. */
    appearance: (): Readonly<PageAppearance> | null => slice.get().appearance,

    // ---- Writes ----
    /** Takes one event of the stream: a `hello` keeps a setting it leaves out, but embedded link tabs and hold to talk only while it names them. */
    apply: (event: PageEvent): void => {
      const now = slice.get();

      if (event.type === 'hello') {
        slice.set({
          focusMode: event.settings?.focusMode ?? now.focusMode,
          messageTimes: event.settings?.messageTimes ?? now.messageTimes,
          iframeBrowser: event.settings?.iframeBrowser === true,
          dictation: event.settings?.dictation ?? now.dictation,
          holdToTalk: event.settings?.holdToTalk === true,
          holdToTalkKey: event.settings?.holdToTalkKey ?? now.holdToTalkKey,
          language: event.settings?.language ?? now.language,
          scheme: event.settings?.scheme ?? now.scheme,
          background: event.settings?.background ?? now.background,
          appearance: event.settings?.appearance ?? now.appearance,
        });
      } else if (event.type === 'settings') {
        slice.set({
          focusMode: event.settings?.focusMode !== false,
          messageTimes: event.settings?.messageTimes === true,
          iframeBrowser: event.settings?.iframeBrowser === true,
          dictation: event.settings?.dictation ?? null,
          holdToTalk: event.settings?.holdToTalk === true,
          holdToTalkKey: event.settings?.holdToTalkKey ?? DEFAULT_HOLD_KEY,
          language: event.settings?.language ?? 'system',
          scheme: event.settings?.scheme ?? 'system',
          background: event.settings?.background ?? null,
          appearance: event.settings?.appearance ?? null,
        });
      }
    },
  };
}

export type WebSettingsSlice = ReturnType<typeof webSettings>;
