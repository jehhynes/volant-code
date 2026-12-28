// The UI's text by key, over i18next: the English in `en/`, which messages.ts holds, and another language's messages where given.
import i18next from 'i18next';
import { ENGLISH } from './language.js';
import { ENGLISH_MESSAGES } from './messages.js';
import type { Messages } from './messages.js';

export type MessageKey = keyof Messages;

/** A key whose message takes no values, as a declaration holds it for the page to show later. */
export type PlainKey = { [K in MessageKey]: Messages[K] extends null ? K : never }[MessageKey];

/** The arguments after a key: its values, or none for a message that takes none. */
export type ValuesOf<K extends MessageKey> = Messages[K] extends null ? [] : [values: Messages[K]];

/** A message for the page to show in its own language, as the server sends it beside its English text. */
export interface Message {
  key: MessageKey;
  values?: Readonly<Record<string, string | number>>;
}

export interface Texts {
  /** The language of the texts, a key of `LANGUAGES`. */
  readonly language: string;
  /** The locale that writes the dates and numbers beside them. */
  readonly locale: string;
  /** The text of `key`. A number among the values is written as the locale groups it; give a number that is a name, such as a status code, as a string. */
  t<K extends MessageKey>(key: K, ...values: ValuesOf<K>): string;
  /** The text of a message from another build, or null for a key this build does not have. */
  read(key: string, values?: Readonly<Record<string, unknown>>): string | null;
}

/**
 * The texts of `language`, whose `messages` map each key, a plural's with its suffix, to its text. A key they lack shows in English. `locale`
 * writes the numbers.
 */
export function createTexts(language: string, messages: Readonly<Record<string, string>>, locale: string): Texts {
  const numbers = new Intl.NumberFormat(locale);
  const texts = i18next.createInstance();

  void texts
    .use({ type: 'formatter', init: () => {}, add: () => {}, addCached: () => {}, format: (value: unknown) => (typeof value === 'number' ? numbers.format(value) : String(value)) })
    .init({
      lng: language,
      fallbackLng: ENGLISH,
      resources: { [ENGLISH]: { translation: ENGLISH_MESSAGES }, ...(language === ENGLISH ? {} : { [language]: { translation: messages } }) },
      // Keys are flat, with dots in them, and resources are at hand, so the texts are ready when init returns.
      keySeparator: false,
      nsSeparator: false,
      initAsync: false,
      // Preact escapes what it draws.
      interpolation: { escapeValue: false, alwaysFormat: true },
    });

  /** i18next's options for a text's values: under `replace`, so a value named as an option, such as `lng` or `context`, is only a value. */
  const optionsOf = (values: Readonly<Record<string, unknown>> = {}): Record<string, unknown> => ({ replace: values, ...(typeof values['count'] === 'number' ? { count: values['count'] } : {}) });
  const text = (key: string, values?: Readonly<Record<string, unknown>>): string => texts.t(key, optionsOf(values));

  return {
    language,
    locale,
    t: (key, ...values) => text(key, values[0] ?? undefined),
    read: (key, values) => (texts.exists(key, optionsOf(values)) ? text(key, values) : null),
  };
}

/** The English texts, with US numbers, as the server writes them. */
export const english: Texts = createTexts(ENGLISH, {}, 'en-US');
