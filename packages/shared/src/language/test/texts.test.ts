import { describe, expect, it } from 'vitest';
import { createTexts, english } from '../texts.js';

const KEY = 'log.unreadable.error';

describe('createTexts', () => {
  it('answers the English of a key, and refuses a wrong key or values in the types', () => {
    expect(english.t(KEY)).toBe('The server log could not be read.');
    // @ts-expect-error a key no file holds
    english.t('log.unreedable.error');
    // @ts-expect-error values for a message that takes none
    english.t(KEY, { count: 1 });
  });

  it("answers another language's text, and the English of a key it lacks", () => {
    expect(createTexts('de', { [KEY]: 'Nicht lesbar.' }, 'de').t(KEY)).toBe('Nicht lesbar.');
    expect(createTexts('de', {}, 'de').t(KEY)).toBe('The server log could not be read.');
  });

  it("picks the language's plural form, and writes numbers as the locale does and other values as they are", () => {
    const polish = createTexts('pl', { 'x.status_one': '{{count}} linia', 'x.status_few': '{{count}} linie', 'x.status_many': '{{count}} linii', 'x.status_other': '{{count}} linii', 'x.error': 'Nie: {{why}}' }, 'en-US');

    expect([1, 3, 2181].map((count) => polish.read('x.status', { count }))).toEqual(['1 linia', '3 linie', '2,181 linii']);
    expect(polish.read('x.error', { why: '<b> & {{count}} $t(x)' })).toBe('Nie: <b> & {{count}} $t(x)');
  });

  it('takes a value named as one of i18next’s options as a value', () => {
    const polish = createTexts('pl', { 'x.error': '{{lng}}, {{context}}', 'x.status_one': 'jedna', 'x.status_other': '{{count}} {{lng}}' }, 'en-US');

    expect(polish.read('x.error', { lng: 'en', context: 'male' })).toBe('en, male');
    expect(polish.read('x.status', { count: 1.5, lng: 'en' })).toBe('1.5 en');
  });

  it('has no text for a key of another build', () => {
    expect(english.read('log.newer.error')).toBeNull();
    expect(english.read(KEY)).toBe('The server log could not be read.');
  });
});
