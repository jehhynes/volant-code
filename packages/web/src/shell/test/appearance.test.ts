import { afterEach, describe, expect, it } from 'vitest';
import { applyAppearance, onThemeChange, themeTokens } from '../appearance.js';

const sheet = (href: string): HTMLLinkElement => Object.assign(document.createElement('link'), { rel: 'stylesheet', href });

afterEach(() => {
  document.head.replaceChildren();
});

describe("the themes' stylesheet", () => {
  it('links a new stylesheet after the page\'s own, names its token files, and tells its listeners once it loads', () => {
    document.head.append(sheet('theme-1.css'), sheet('page-1.css'));
    const changes: string[] = [];
    const listening = new AbortController();

    onThemeChange(() => changes.push(document.getElementById('appearance')!.getAttribute('href')!), listening.signal);
    applyAppearance({ href: 'appearance-a.css', tokens: { light: null, dark: 'appearance-tokens-b.json' }, failures: [] });
    const link = document.getElementById('appearance') as HTMLLinkElement;

    expect([...document.head.children].map((one) => one.getAttribute('href'))).toEqual(['theme-1.css', 'page-1.css', 'appearance-a.css']);
    expect(themeTokens()).toEqual({ light: null, dark: 'appearance-tokens-b.json' });
    expect(changes).toEqual([]);
    link.dispatchEvent(new Event('load'));
    expect(changes).toEqual(['appearance-a.css']);

    // The same stylesheet again changes nothing; another takes its place.
    applyAppearance({ href: 'appearance-a.css', tokens: { light: null, dark: 'appearance-tokens-b.json' }, failures: ['ignored'] });
    expect(document.getElementById('appearance')).toBe(link);
    applyAppearance({ href: 'appearance-c.css', tokens: { light: null, dark: null }, failures: [] });
    document.getElementById('appearance')!.dispatchEvent(new Event('load'));
    expect([...document.head.querySelectorAll('link')].map((one) => one.getAttribute('href'))).toEqual(['theme-1.css', 'page-1.css', 'appearance-c.css']);
    expect(changes).toEqual(['appearance-a.css', 'appearance-c.css']);
    listening.abort();
  });

  it("drops the stylesheet when the themes go back to 2026's, telling its listeners at once", () => {
    document.head.append(sheet('page-1.css'));
    applyAppearance({ href: 'appearance-a.css', tokens: { light: null, dark: null }, failures: [] });
    let changes = 0;

    onThemeChange(() => changes++);
    applyAppearance({ href: null, tokens: { light: null, dark: null }, failures: [] });

    expect(document.getElementById('appearance')).toBeNull();
    expect(themeTokens()).toEqual({ light: null, dark: null });
    expect(changes).toBe(1);
  });
});
