import { describe, expect, it } from 'vitest';
import { formatLocale, PSEUDO, resolveLanguage } from '../language.js';

describe('resolveLanguage', () => {
  it('shows the language chosen, whatever the browser says', () => {
    expect(resolveLanguage(PSEUDO, ['en-GB'])).toBe(PSEUDO);
    expect(resolveLanguage('en', ['fr-FR'])).toBe('en');
  });

  it("takes the browser's first language with text under System, or for a choice this build does not know", () => {
    expect(resolveLanguage('system', ['fr-FR', 'en-GB'])).toBe('en');
    expect(resolveLanguage('xx', ['en-GB'])).toBe('en');
    expect(resolveLanguage(null, [])).toBe('en');
  });

  it('shows the pseudo-language only when chosen', () => {
    expect(resolveLanguage('system', [PSEUDO])).toBe('en');
  });
});

describe('formatLocale', () => {
  it("takes the browser's region for the text's language, and never another language's", () => {
    expect(formatLocale('en', ['fr-FR', 'en-GB', 'en-US'])).toBe('en-GB');
    expect(formatLocale(PSEUDO, ['en-ZA'])).toBe('en-ZA');
    expect(formatLocale('en', ['fr-FR'])).toBe('en-US');
    expect(formatLocale('de', ['en-GB'])).toBe('de');
  });
});
