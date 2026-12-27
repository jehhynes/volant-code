// Written by `npm run texts:sync` from en/*.json. Change the text there.

/** The values each message takes, by its key; null for none. */
export interface Messages {
  "common.languageNeedsReload.note": null;
  "common.reload.label": null;
  "refusals.serverLogRead.error": null;
}

/** The English text by key, a plural form's with its suffix. */
export const ENGLISH_MESSAGES: Readonly<Record<string, string>> = {
  "common.languageNeedsReload.note": "Reload the page to change its language.",
  "common.reload.label": "Reload",
  "refusals.serverLogRead.error": "The server log could not be read.",
};
