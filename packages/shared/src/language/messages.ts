// Written by `npm run texts:sync` from en/*.json. Change the text there.

/** The values each message takes, by its key; null for none. */
export interface Messages {
  "refusals.serverLogRead.error": null;
}

/** The English text by key, a plural form's with its suffix. */
export const ENGLISH_MESSAGES: Readonly<Record<string, string>> = {
  "refusals.serverLogRead.error": "The server log could not be read.",
};
