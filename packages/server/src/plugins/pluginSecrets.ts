// The operator's secrets for this environment's plugins, such as an API key, in the store's `pagePrefs`: a plugin reads its own, and a page learns
// only which are set.
import type { PageStateQueries } from '../db/pageState.js';

export interface PluginSecrets {
  get(id: string, key: string): string | null;
  /** Keeps `value`, or removes the one kept with null. */
  set(id: string, key: string, value: string | null): void;
}

/** The secrets kept under the environment's ID, so a Volant Code folder copied to another computer, which gets a new ID, has none in use. */
export function pluginSecrets(store: Pick<PageStateQueries, 'pagePref' | 'setPagePref' | 'dropPagePref'>, environment: string): PluginSecrets {
  const name = (id: string, key: string): string => `plugin-secret:${environment}:${id}.${key}`;

  return {
    get: (id, key) => store.pagePref(name(id, key)),
    set: (id, key, value) => (value === null ? store.dropPagePref(name(id, key)) : store.setPagePref(name(id, key), value)),
  };
}
