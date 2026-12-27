import { expect, it } from 'vitest';
import { buildText } from '../buildText.js';

it('adds the local date and time to a build, with the year in another year, and nothing to one without a time', () => {
  const at = new Date(2026, 11, 20, 8, 45).getTime();

  expect(buildText('1.2.0', at, at + 60_000)).toBe('1.2.0 · Dec 20, 8:45 AM');
  expect(buildText('1.2.0', at, new Date(2027, 0, 2).getTime())).toBe('1.2.0 · Dec 20, 2026, 8:45 AM');
  expect(buildText('1.2.0', undefined)).toBe('1.2.0');
});
