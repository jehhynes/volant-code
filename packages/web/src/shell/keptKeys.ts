// What this device kept by a work item's or session's bare ID, before a page reached more than one environment, moves once to the page's own
// environment's ID (`itemKey`), the first time its `hello` names one (multi-environment.md § Environment identity). A later environment at the
// same address, with another ID, does not take them: the device marks whose they became.
import type { DeviceStorage } from './deviceStorage.js';

/** Where the device keeps the ID of the environment its bare keys moved to. */
export const KEYS_OF = 'volant.keysOf';

/** The kept records whose keys are work item IDs, by their storage keys (drafts.ts, attachments.tsx, messageSends.ts, artifactState.ts). */
const BY_ITEM = ['volant.drafts', 'volant.newDrafts', 'volant.composerDrafts', 'volant.attachments', 'volant.sendOps', 'volant.artifactsSeen'];
/** The work items whose draft holds dictated words (drafts.ts). */
const DICTATED = 'volant.dictated';
/** The question cards' drafts, each naming its session (drafts.ts). */
const CARD_DRAFTS = 'volant.cardDrafts';
/** Each work item's tabs, by `w<work item>` (tabSets.ts). */
const TABS = 'volant.tabs';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const BARE = /^[1-9][0-9]*$/;

/** Moves the keys this device kept by bare IDs to the environment with `environmentId`, once: nothing when they moved before. */
export function moveKeptKeys(storage: DeviceStorage, environmentId: string): void {
  if (storage.read(KEYS_OF) !== null) {
    return;
  }

  const ofItem = (key: string): string => (BARE.test(key) ? `${environmentId}/${key}` : key);

  for (const name of BY_ITEM) {
    const kept = storage.readJson(name);

    if (isRecord(kept)) {
      storage.writeJson(name, Object.fromEntries(Object.entries(kept).map(([key, value]) => [ofItem(key), value])));
    }
  }

  const dictated = storage.readJson(DICTATED);

  if (Array.isArray(dictated)) {
    storage.writeJson(DICTATED, dictated.map((one) => (typeof one === 'number' ? `${environmentId}/${one}` : one)));
  }

  const cards = storage.readJson(CARD_DRAFTS);

  if (Array.isArray(cards)) {
    storage.writeJson(CARD_DRAFTS, cards.map((one) => (isRecord(one) && typeof one['sessionId'] === 'string' && !one['sessionId'].includes('/') ? { ...one, sessionId: `${environmentId}/${one['sessionId']}` } : one)));
  }

  const tabs = storage.readJson(TABS);

  if (isRecord(tabs)) {
    storage.writeJson(TABS, Object.fromEntries(Object.entries(tabs).map(([key, value]) => [/^w[1-9][0-9]*$/.test(key) ? `w${environmentId}/${key.slice(1)}` : key, value])));
  }

  storage.write(KEYS_OF, environmentId);
}
