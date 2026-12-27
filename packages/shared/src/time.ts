/**
 * How Volant Code writes a time. Imports nothing, for browser bundles.
 */

/** The times and dates of one locale. */
export interface Times {
  /**
   * When, in local time, as `en-US` writes it: "8:44 AM" on `now`'s day, "Tue, Nov 24, 8:44 AM" on another day of its year, and "Tue, Nov
   * 24, 2025, 8:44 AM" in another year. `time` gives the time alone, under a heading that names the day; `dated` always gives the day.
   */
  timeAt(at: number, now: number, form?: 'auto' | 'time' | 'dated'): string;
  /** The day alone: "Tue, Nov 24" in `now`'s year, else "Tue, Nov 24, 2025". */
  dayAt(at: number, now: number): string;
  /** The date with its year and no weekday: "Nov 24, 2025". */
  dateAt(at: number): string;
}

export function timesIn(locale: string): Times {
  const clock = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' });
  const dated = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const datedYear = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const day = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric' });
  const dayYear = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric' });
  const sameYear = (at: number, now: number): boolean => new Date(at).getFullYear() === new Date(now).getFullYear();

  return {
    timeAt: (at, now, form = 'auto') =>
      form === 'time' || (form === 'auto' && new Date(at).toDateString() === new Date(now).toDateString()) ? clock.format(at) : (sameYear(at, now) ? dated : datedYear).format(at),
    dayAt: (at, now) => (sameYear(at, now) ? day : dayYear).format(at),
    dateAt: (at) => date.format(at),
  };
}

/** The time in the text the server writes, which is English for every page. */
export const { timeAt } = timesIn('en-US');
