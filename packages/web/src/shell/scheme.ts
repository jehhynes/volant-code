// The color scheme the page shows (Settings' Appearance, `web.appearance.scheme`): the device's light or dark setting, live, under System, else
// the one chosen. A chosen scheme is html's `data-scheme`, which sets its `color-scheme` (theme.css), so every `light-dark()` color, the diff
// viewer's included, and the `prefers-color-scheme` of the frames in the page follow it; the console, the diagrams and the background image,
// which pick their colors in script, read `lightScheme()`. The state is in the document alone, so the console's own script (console.js) reads
// the same: html's attribute, and the event `applyScheme` fires on html when the scheme shown changes. This device keeps a chosen scheme under
// `SCHEME_KEY` for boot.js, which sets it before the page's styles load, so the page does not start in the other.
import { SCHEME_CHOICES } from '@volant/shared/settings/backgroundScheme';
import type { SchemeChoice } from '@volant/shared/settings/backgroundScheme';

/** The device's setting under which the page shows the light scheme under System. */
export const LIGHT_SCHEME = '(prefers-color-scheme: light)';
/** Where this device keeps a chosen scheme for boot.js, which reads it by this name. */
export const SCHEME_KEY = 'volant.scheme';
/** The event `applyScheme` fires on html when the scheme the page shows changes. */
const CHANGED = 'volant-scheme';

/** The page's scheme in a media query list's shape: whether it shows light, and each change of the scheme it shows. */
export interface SchemeQuery {
  readonly matches: boolean;
  addEventListener(type: 'change', listener: () => void, options?: { signal?: AbortSignal }): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

export const isSchemeChoice = (value: unknown): value is SchemeChoice => (SCHEME_CHOICES as readonly unknown[]).includes(value);

const html = (): HTMLElement => document.documentElement;

/** The scheme html shows by choice, or system. */
const shownChoice = (): SchemeChoice => {
  const chosen = html().getAttribute('data-scheme');

  return chosen === 'light' || chosen === 'dark' ? chosen : 'system';
};

/** The device's setting; null where the page cannot ask, where it shows dark under System. */
const systemQuery = (): MediaQueryList | null => (typeof matchMedia === 'function' ? matchMedia(LIGHT_SCHEME) : null);

const showsLight = (system: Pick<MediaQueryList, 'matches'> | null): boolean => {
  const chosen = shownChoice();

  return chosen === 'system' ? system?.matches === true : chosen === 'light';
};

/** The scheme the page shows: a change of the device's setting tells only under System, and a change of choice only when the scheme shown changes. */
export function lightScheme(): SchemeQuery {
  const system = systemQuery();
  const ends = new Map<() => void, () => void>();

  return {
    get matches() {
      return showsLight(system);
    },
    addEventListener(_type, listener, options) {
      if (ends.has(listener) || options?.signal?.aborted === true) {
        return;
      }

      const onSystem = (): void => {
        if (shownChoice() === 'system') {
          listener();
        }
      };
      const end = (): void => {
        system?.removeEventListener?.('change', onSystem);
        html().removeEventListener(CHANGED, listener);
        options?.signal?.removeEventListener('abort', end);
        ends.delete(listener);
      };

      system?.addEventListener?.('change', onSystem, options?.signal === undefined ? undefined : { signal: options.signal });
      html().addEventListener(CHANGED, listener);
      ends.set(listener, end);
      options?.signal?.addEventListener('abort', end);
    },
    removeEventListener(_type, listener) {
      ends.get(listener)?.();
    },
  };
}

/**
 * Shows `choice` on the page: html's `data-scheme`, and the light theme-color's media, so the browser's bars take the chosen scheme's color
 * (index.html lists the light one first, for the device's light setting); tells `lightScheme()`'s listeners when the scheme shown changes.
 */
export function applyScheme(choice: SchemeChoice): void {
  const system = systemQuery();
  const before = showsLight(system);

  if (choice === 'system') {
    html().removeAttribute('data-scheme');
  } else {
    html().setAttribute('data-scheme', choice);
  }

  document.querySelector('meta[name="theme-color"][media]')?.setAttribute('media', choice === 'system' ? LIGHT_SCHEME : choice === 'light' ? 'all' : 'not all'); // not UI text: a media query

  if (showsLight(system) !== before) {
    html().dispatchEvent(new Event(CHANGED));
  }
}
