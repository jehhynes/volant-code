import type { PlainKey } from '../language/texts.js';

// Done's date bands, which a server gives its rows and a page gives the rows it merges from several environments, by its own clock.

/** Local midnight `days` days after the day of `time`. */
export function midnight(time: number, days = 0): number {
  const date = new Date(time);

  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

/** Local midnight on the Monday that starts the week of `time`. */
export function weekStart(time: number): number {
  return midnight(time, -((new Date(time).getDay() + 6) % 7));
}

/** The start of Done's list: local midnight on the Monday two weeks before this week's, so Two weeks ago holds a whole week. */
export function doneSince(now: number): number {
  return midnight(weekStart(now), -14);
}

/** The key of the name of Done's date band: Today, Yesterday, Earlier this week, Last week or Two weeks ago, with weeks starting on Monday. */
export function doneBand(doneAt: number, now: number): PlainKey {
  const today = midnight(now);
  const week = weekStart(now);

  if (doneAt >= today) {
    return 'common.today.label';
  }

  if (doneAt >= midnight(now, -1)) {
    return 'common.yesterday.label';
  }

  if (doneAt >= week) {
    return 'list.band.thisWeek.label';
  }

  return doneAt >= midnight(week, -7) ? 'list.band.lastWeek.label' : 'list.band.twoWeeksAgo.label';
}
