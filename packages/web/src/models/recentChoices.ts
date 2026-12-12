// The model choices picked in this open page, newest first, which the Harness and model selector offers as Recent. A start's choices are
// never kept past the page (operator decision, 2026-12-12), so nothing here reaches device storage or a server.
import type { ModelPreference } from '@volant/shared/models';

/** How many Recent shows. */
export const RECENT_SHOWN = 5;

/** Each environment's own, since two environments may register the same harness ID on different computers. */
export interface RecentChoices {
  list(environment: string): readonly ModelPreference[];
  add(environment: string, choice: ModelPreference): void;
}

/** One Recent entry per model in a harness: a later effort or speed for it replaces the earlier. */
const same = (one: ModelPreference, two: ModelPreference): boolean => one.harness === two.harness && JSON.stringify(one.model) === JSON.stringify(two.model);

/** A page's Recent: complete choices only (a harness and a model), each once, the newest first, by environment. */
export function recentChoices(): RecentChoices {
  const kept = new Map<string, ModelPreference[]>();

  return {
    list: (environment) => kept.get(environment) ?? [],
    add(environment, choice) {
      if (choice.harness === undefined || choice.model === undefined) return;

      kept.set(environment, [choice, ...(kept.get(environment) ?? []).filter((one) => !same(one, choice))].slice(0, RECENT_SHOWN));
    },
  };
}
