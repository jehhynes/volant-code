// Written by `npm run texts:sync` from en/*.json. Change the text there.

/** The values each message takes, by its key; null for none. */
export interface Messages {
  "common.daysAgo.label": { count: number };
  "common.hoursAgo.label": { count: number };
  "common.justNow.label": null;
  "common.languageNeedsReload.note": null;
  "common.minutesAgo.label": { count: number };
  "common.reload.label": null;
  "refusals.serverLogRead.error": null;
}

/** The English text by key, a plural form's with its suffix. */
export const ENGLISH_MESSAGES: Readonly<Record<string, string>> = {
  "common.daysAgo.label_other": "{{count}} d ago",
  "common.hoursAgo.label_other": "{{count}} h ago",
  "common.justNow.label": "just now",
  "common.languageNeedsReload.note": "Reload the page to change its language.",
  "common.minutesAgo.label_other": "{{count}} min ago",
  "common.reload.label": "Reload",
  "refusals.serverLogRead.error": "The server log could not be read.",
};
