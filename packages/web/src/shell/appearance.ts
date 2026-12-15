// The themes' stylesheet (Settings' Appearance, `web.appearance.theme`): index.html links the one the server made when the page loaded, as
// `#appearance` after page.css, naming each scheme's token file; a new one in the server's settings takes its place without a reload. Once it
// applies, html fires `THEME_EVENT`, which the console and the diff viewer, which read colours in script, follow.
import type { PageAppearance } from '@volant/shared/routes/themeRoutes';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';

/** The event html fires once a new theme stylesheet applies. */
export const THEME_EVENT = 'volant-theme';
const LINK_ID = 'appearance';

const link = (): HTMLLinkElement | null => document.getElementById(LINK_ID) as HTMLLinkElement | null;

/** Each scheme's token file under /page/, null for 2026's code colours. */
export function themeTokens(): Record<BackgroundScheme, string | null> {
  return { light: link()?.getAttribute('data-tokens-light') ?? null, dark: link()?.getAttribute('data-tokens-dark') ?? null };
}

/** Links `view`'s stylesheet and token files in place of the ones linked, unless they are the same. */
export function applyAppearance(view: PageAppearance): void {
  const shown = link();
  const tokens = themeTokens();

  if ((shown?.getAttribute('href') ?? null) === view.href && tokens.light === view.tokens.light && tokens.dark === view.tokens.dark) {
    return;
  }

  const changed = (): void => {
    document.documentElement.dispatchEvent(new Event(THEME_EVENT));
  };
  const next = document.createElement('link');

  next.rel = 'stylesheet';
  next.id = LINK_ID;
  for (const scheme of ['light', 'dark'] as const) {
    if (view.tokens[scheme] !== null) next.setAttribute(`data-tokens-${scheme}`, view.tokens[scheme]);
  }

  const place = (): void => {
    if (shown !== null) {
      shown.replaceWith(next);
    } else {
      const sheets = document.querySelectorAll('link[rel="stylesheet"]');
      const last = sheets[sheets.length - 1];

      if (last === undefined) document.head.append(next);
      else last.after(next);
    }
  };

  if (view.href === null) {
    if (view.tokens.light === null && view.tokens.dark === null) shown?.remove();
    else place();
    changed();
    return;
  }

  next.addEventListener('load', changed, { once: true });
  next.href = view.href;
  place();
}

/** Calls `listener` each time a new theme stylesheet applies, until `signal` aborts. */
export function onThemeChange(listener: () => void, signal?: AbortSignal): void {
  document.documentElement.addEventListener(THEME_EVENT, listener, signal === undefined ? undefined : { signal });
}
