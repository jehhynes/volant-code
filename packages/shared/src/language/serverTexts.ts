// The server's text in its one language: Volant Code serves one developer, so the server resolves the `language` setting for itself, as the page does
// (operator decision 2026-12-28). It is set as the settings load and change (`setServerLanguage`), and until then it is English, so a test needs no
// setup. Call `t` where the text is written, never while a module loads, which is before the language is set.
import { ENGLISH, PSEUDO, resolveLanguage } from './language.js';
import { ENGLISH_MESSAGES } from './messages.js';
import { pseudoText } from './pseudo.js';
import { createTexts, english } from './texts.js';
import type { Texts } from './texts.js';

let texts: Texts = english;

/** The text of a key in the server's language. */
export const t: Texts['t'] = (key, ...values) => texts.t(key, ...values);

/** Sets the server's language from the `language` setting, where `system` is `locale`, the computer's own. */
export function setServerLanguage(choice: string, locale = new Intl.DateTimeFormat().resolvedOptions().locale): void {
  const language = resolveLanguage(choice, [locale]);

  if (language === texts.language) return;
  texts = language === ENGLISH ? english : createTexts(language, language === PSEUDO ? Object.fromEntries(Object.entries(ENGLISH_MESSAGES).map(([key, text]) => [key, pseudoText(text)])) : {}, 'en-US');
}
