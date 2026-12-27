// The page's text and formats in its language. The language is set once, before the page first draws (`startLanguage`, which entry.ts
// calls), and never changes in the page's life: another choice shows after a reload. That makes this the one module that keeps state of its
// own (docs/architecture.md § Design rules, 11; operator decision 2026-12-27): about half of the page's modules hold text, many of them plain
// functions, and passing the language through every one of them would carry a value that never changes. Until it is set the text is English,
// so a test needs no setup.
//
// Read `t` where the text is drawn, never while a module loads, which is before the language is set.
import { ENGLISH, formatLocale, PSEUDO, resolveLanguage } from '@volant/shared/language/language';
import { createTexts, english } from '@volant/shared/language/texts';
import type { Texts } from '@volant/shared/language/texts';

/** The built files of the languages but English, by language (assets.mjs). */
declare const __LANGUAGES__: Record<string, string> | undefined;

/** How long the page waits for its language's file before it starts in English. */
export const LANGUAGE_MS = 3_000;

let texts: Texts = english;

/** The text of a key in the page's language. */
export const t: Texts['t'] = (key, ...values) => texts.t(key, ...values);

/** The language the page shows. */
export const pageLanguage = (): string => texts.language;

/** Sets the page's language, before it first draws. */
export function startLanguage(shown: Texts): void {
  texts = shown;
}

const meta = (): Element | null => document.querySelector('meta[name="volant-language"]');

/** Whether the server is a build from source, whose Settings offers the pseudo-language. */
export const previewBuild = (): boolean => meta()?.hasAttribute('data-preview') === true;

/** The languages Settings does not offer: a release's page leaves the pseudo-language out. */
export const hiddenLanguage = (language: string): boolean => language === PSEUDO && !previewBuild();

/**
 * The texts of the language `web.language` chose, as index.html says it, or else the browser's. A language whose file does not load in
 * {@link LANGUAGE_MS} shows in English: the page starts, and offers a reload once its stream names the choice.
 */
export async function loadLanguage(read: typeof fetch, browser: readonly string[]): Promise<Texts> {
  const language = resolveLanguage(meta()?.getAttribute('content') ?? null, browser);
  const inEnglish = (): Texts => createTexts(ENGLISH, {}, formatLocale(ENGLISH, browser));

  if (language === ENGLISH) return inEnglish();

  try {
    const name = typeof __LANGUAGES__ === 'undefined' ? `language-${language}.json` : __LANGUAGES__[language];
    const response = await read(`/page/${name}`, { credentials: 'same-origin', signal: AbortSignal.timeout(LANGUAGE_MS) });

    if (!response.ok) return inEnglish();
    return createTexts(language, (await response.json()) as Record<string, string>, formatLocale(language, browser));
  } catch {
    return inEnglish();
  }
}
