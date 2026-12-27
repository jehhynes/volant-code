import { describe, expect, it } from 'vitest';
import { timeAt, timesIn } from '../time.js';

describe('time formats', () => {
  const now = new Date(2026, 10, 27, 15, 30).getTime();

  it("gives the time alone on now's day, the day too on another, and the year in another year", () => {
    expect(timeAt(new Date(2026, 10, 27, 8, 44).getTime(), now)).toBe('8:44 AM');
    expect(timeAt(new Date(2026, 10, 24, 20, 5).getTime(), now)).toBe('Tue, Nov 24, 8:05 PM');
    expect(timeAt(new Date(2025, 10, 24, 8, 44).getTime(), now)).toBe('Mon, Nov 24, 2025, 8:44 AM');
  });

  it('gives the time alone under a day heading, and the day always when asked', () => {
    expect(timeAt(new Date(2026, 10, 24, 8, 44).getTime(), now, 'time')).toBe('8:44 AM');
    expect(timeAt(new Date(2026, 10, 27, 8, 44).getTime(), now, 'dated')).toBe('Fri, Nov 27, 8:44 AM');
  });

  it('writes the times and dates of another region as it does', () => {
    const british = timesIn('en-GB');
    const at = new Date(2025, 10, 24, 20, 5).getTime();

    expect(british.timeAt(at, now, 'time')).toBe('20:05');
    expect(british.dateAt(at)).toBe('24 Nov 2025');
    expect(british.dayAt(at, now)).toContain('24 Nov 2025');
    expect(british.dayAt(now, now)).not.toContain('2026');
  });
});
