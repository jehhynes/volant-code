// The languages the page can show, and how the page picks its language and its date and number formats.

/** The source language, which every other language falls back to. */
export const ENGLISH = 'en';
/** The pseudo-language: English with accents, brackets and extra length, which shows text left in code and layouts too narrow for a translation. */
export const PSEUDO = 'en-XA';

/** The languages with text, by their BCP 47 tag, each named in its own language. */
export const LANGUAGES: Readonly<Record<string, string>> = { [ENGLISH]: 'English', [PSEUDO]: 'Pseudo-language (preview)' };

/** What `web.language` holds: `system`, each browser's own language, or a language. */
export const LANGUAGE_CHOICES: readonly string[] = ['system', ...Object.keys(LANGUAGES)];

/** A tag's language alone, such as `en` of `en-GB`. */
const base = (tag: string): string => tag.toLowerCase().split('-')[0]!;

/**
 * The language to show: the one chosen; under `system` or a choice this build does not know, the first of the browser's languages that has
 * text; else English. The pseudo-language shows only when chosen.
 */
export function resolveLanguage(choice: string | null, browser: readonly string[]): string {
  if (choice !== null && Object.hasOwn(LANGUAGES, choice)) return choice;

  const offered = Object.keys(LANGUAGES).filter((one) => one !== PSEUDO);

  for (const tag of browser) {
    const found = offered.find((one) => one.toLowerCase() === tag.toLowerCase()) ?? offered.find((one) => one === base(tag));

    if (found !== undefined) return found;
  }

  return ENGLISH;
}

/**
 * The locale that writes dates and numbers beside `language`'s text: the first of the browser's that is the same language, for its region, so
 * month names match the text; else the language itself, for English `en-US`.
 */
export function formatLocale(language: string, browser: readonly string[]): string {
  const own = browser.find((tag) => base(tag) === base(language));

  return own ?? (base(language) === ENGLISH ? 'en-US' : language);
}
