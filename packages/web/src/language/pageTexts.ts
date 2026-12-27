// The page's text and formats in its language. The language is set once, before the page first draws (`startLanguage`, which entry.ts
// calls), and never changes in the page's life: another choice shows after a reload. That makes this the one module that keeps state of its
// own (docs/architecture.md § Design rules, 11; operator decision 2026-12-27): about half of the page's modules hold text, many of them plain
// functions, and passing the language through every one of them would carry a value that never changes. Until it is set the text is English,
// so a test needs no setup.
//
// Read `t` where the text is drawn, never while a module loads, which is before the language is set.
import { ENGLISH, formatLocale, PSEUDO, resolveLanguage } from '@volant/shared/language/language';
import { createTexts, english } from '@volant/shared/language/texts';
import type { Message, Texts } from '@volant/shared/language/texts';
import { timesIn } from '@volant/shared/time';
import type { Times } from '@volant/shared/time';

/** The built files of the languages but English, by language (assets.mjs). */
declare const __LANGUAGES__: Record<string, string> | undefined;

/** How long the page waits for its language's file before it starts in English. */
export const LANGUAGE_MS = 3_000;

let texts: Texts = english;
let times: Times = timesIn(english.locale);
let numbers = new Intl.NumberFormat(english.locale);

/** The text of a key in the page's language. */
export const t: Texts['t'] = (key, ...values) => texts.t(key, ...values);

/**
 * Why the server refused, from a refusal's body: its message in the page's language, else its English text, as from a build whose key this one
 * does not have, else `fallback`.
 */
export function refusalText(body: unknown, fallback: string): string {
  const { error, message } = (typeof body === 'object' && body !== null ? body : {}) as { error?: unknown; message?: Partial<Message> | null };
  const own = typeof message?.key === 'string' ? texts.read(message.key, message.values) : null;

  return own ?? (typeof error === 'string' ? error : fallback);
}

/** A number as the browser's region groups it. */
export const formatNumber = (value: number): string => numbers.format(value);

/** When, as the browser's region writes it (`Times`). */
export const timeAt: Times['timeAt'] = (...args) => times.timeAt(...args);
export const dayAt: Times['dayAt'] = (...args) => times.dayAt(...args);
export const dateAt: Times['dateAt'] = (...args) => times.dateAt(...args);

/** How long ago, in the largest whole unit: "just now", "4 min ago", "2 h ago", "3 d ago". */
export function timeAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);

  if (minutes < 1) return t('common.justNow.label');
  if (minutes < 60) return t('common.minutesAgo.label', { count: minutes });
  return minutes < 1440 ? t('common.hoursAgo.label', { count: Math.floor(minutes / 60) }) : t('common.daysAgo.label', { count: Math.floor(minutes / 1440) });
}

/** The locale that writes the page's dates and numbers. */
export const pageLocale = (): string => texts.locale;

/** The language the page shows. */
export const pageLanguage = (): string => texts.language;

/** Sets the page's language, before it first draws. */
export function startLanguage(shown: Texts): void {
  texts = shown;
  times = timesIn(shown.locale);
  numbers = new Intl.NumberFormat(shown.locale);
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
