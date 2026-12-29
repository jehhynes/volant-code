import type { PlainKey } from '../language/texts.js';

/** A snooze the operator can pick: the wake time, or null to snooze until unsnoozed. */
export interface SnoozeChoice {
  label: string;
  /** The wake time as the picker shows it, or what ends a snooze with none. */
  description: string;
  until: number | null;
}

/** The hour a day starts at: a snooze wakes at 6am local time, so "Tomorrow" at 2am means 6am the same morning. */
export const DAY_START_HOUR = 6;

/** The day `now` belongs to, as its 6am start in local time. */
function dayStart(now: Date): Date {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), DAY_START_HOUR);

  if (start > now) {
    start.setDate(start.getDate() - 1);
  }

  return start;
}

/** 6am `days` days after the current day. */
export function daysFrom(now: Date, days: number): Date {
  const start = dayStart(now);

  return new Date(start.getFullYear(), start.getMonth(), start.getDate() + days, DAY_START_HOUR);
}

/** 6am on the first Monday after the current day. */
export function nextMonday(now: Date): Date {
  const start = dayStart(now);

  return daysFrom(now, ((8 - start.getDay()) % 7) || 7);
}

/** The wake time as the snooze choices and the list show it, such as `Mon, Oct 12, 6:00 AM`; in the server's text as `en-US` writes it. */
export function wakeText(time: number, locale = 'en-US'): string {
  return new Date(time).toLocaleString(locale, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * The snooze picker's choices, their words from `t` and their times as `locale` writes them: days wake at 6am that many days on, Next week on the first Monday after the current day,
 * In 2 weeks and In 4 weeks 14 and 28 days on, and Never, which only Unsnooze ends. A choice that wakes when an earlier one does is left out, as
 * Next week is on a Saturday, where In 2 days is that Monday.
 */
export function snoozeChoices(now: Date, t: (key: PlainKey) => string, locale = 'en-US'): SnoozeChoice[] {
  const timed = (label: string, date: Date): SnoozeChoice => ({ label, description: wakeText(date.getTime(), locale), until: date.getTime() });
  const choices = [
    timed(t('list.snooze.tomorrow.label'), daysFrom(now, 1)),
    timed(t('list.snooze.twoDays.label'), daysFrom(now, 2)),
    timed(t('list.snooze.threeDays.label'), daysFrom(now, 3)),
    timed(t('list.snooze.nextWeek.label'), nextMonday(now)),
    timed(t('list.snooze.twoWeeks.label'), daysFrom(now, 14)),
    timed(t('list.snooze.fourWeeks.label'), daysFrom(now, 28)),
  ];

  return [...choices.filter((choice, index) => choices.findIndex((other) => other.until === choice.until) === index), { label: t('list.snooze.never.label'), description: t('list.snooze.never.note'), until: null }];
}
