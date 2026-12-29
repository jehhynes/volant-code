import { afterEach, describe, expect, it } from 'vitest';
import { ENGLISH_MESSAGES } from '@volant/shared/language/messages';
import { PAGE_ASSETS } from '@volant/web';
import { pageAssets } from '../../../assets.mjs';

/**
 * The built page, with its boot script running, in a frame of its own. jsdom loads no file, so each failure is the error event a browser fires
 * on the element.
 */
function page(scheme?: string, body = PAGE_ASSETS['index.html']!.body) {
  const frame = document.createElement('iframe');

  document.body.append(frame);
  const doc = frame.contentDocument!;

  if (scheme === undefined) {
    frame.contentWindow!.localStorage.removeItem('volant.scheme');
  } else {
    frame.contentWindow!.localStorage.setItem('volant.scheme', scheme);
  }

  doc.open();
  doc.write(body);
  doc.close();

  const sheet = (name: string) => doc.querySelector(`link[href="${PAGE_ASSETS[name]!.hashed}"]`)!;
  const fail = (element: Element) => element.dispatchEvent(new (frame.contentWindow as unknown as typeof globalThis).Event('error'));
  const sheets = () => [...doc.querySelectorAll('link[rel="stylesheet"]')].map((link) => link.getAttribute('href'));

  return { doc, sheet, fail, sheets };
}

it("dims the start screen's own pressed buttons, before any stylesheet loads", () => {
  expect(PAGE_ASSETS['index.html']!.body).toContain('#boot button:active, #incomplete button:active { opacity: 0.7; }');
});

it('listens for touches on the body, without which iOS applies no :active style', () => {
  // The listener does nothing a test could see, so this reads the script.
  expect(PAGE_ASSETS['index.html']!.body).toContain("document.body.addEventListener('touchstart', function () {}, { passive: true });");
});

it("takes the start screen's text from the language files, with no script of the page", async () => {
  const texts = { 'app.start.connecting.status': 'Finding <it>…', 'app.connection.unreachable.label': 'Nobody & nothing', 'app.connection.tryNow.label': 'Once more', 'app.start.incomplete.error': "It is 'half' here.", 'app.start.reload.label': 'Anew' };
  const built = await pageAssets(async () => '', 'test', { ...ENGLISH_MESSAGES, ...texts });
  const { doc, sheet, fail } = page(undefined, built.PAGE_ASSETS['index.html']!.body);

  expect(['.boot-wait', '.boot-failed h2', '.boot-failed button'].map((one) => doc.querySelector(one)?.textContent)).toEqual(['Finding <it>…', 'Nobody & nothing', 'Once more']);
  fail(sheet('theme.css'));
  fail(sheet('theme.css'));
  expect(doc.getElementById('incomplete')?.textContent).toBe("It is 'half' here. Anew");
});

describe('a stylesheet that fails to load', () => {
  it('is loaded once more in its place, ahead of the stylesheets after it, with nothing said', () => {
    const { doc, sheet, fail, sheets } = page();
    const before = sheets();
    const theme = sheet('theme.css');

    fail(theme);

    expect(theme.isConnected).toBe(false);
    expect(sheet('theme.css')).not.toBe(theme);
    expect(sheets()).toEqual(before);
    expect(doc.getElementById('incomplete')).toBeNull();
    // A stylesheet is not the server being unreachable: the boot screen keeps waiting for page.js.
    expect(doc.getElementById('boot')!.className).toBe('');
  });

  it('says once that the page did not load completely, with a reload, when it fails again', () => {
    const { doc, sheet, fail } = page();

    fail(sheet('theme.css'));
    fail(sheet('theme.css'));
    // Another stylesheet failing twice adds no second notice.
    fail(sheet('page.css'));
    fail(sheet('page.css'));

    const notes = doc.querySelectorAll('#incomplete');

    expect(notes).toHaveLength(1);
    expect(notes[0]!.getAttribute('role')).toBe('alert');
    expect(notes[0]!.textContent).toBe('The page did not load completely. Reload page');
    const reload = notes[0]!.querySelector('button')!;

    expect(reload.textContent).toBe('Reload page');
    reload.click();
    expect(reload.getAttribute('aria-busy')).toBe('true');
    // index.html's own styles draw it, since the page's may be the ones missing.
    expect(/<style>([\s\S]*?)<\/style>/.exec(PAGE_ASSETS['index.html']!.body)![1]).toMatch(/#incomplete \{[^}]*position: fixed;/);
  });

  it('leaves the boot screen to page.js, which turns it to "The server is not reachable" when it fails', () => {
    const { doc, fail } = page();

    fail(doc.querySelector('script[src]')!);

    expect(doc.getElementById('boot')!.className).toBe('failed');

    // Try now shows that it works until the page is replaced.
    const again = doc.querySelector<HTMLElement>('#boot button')!;

    expect(again.getAttribute('aria-busy')).toBeNull();
    again.click();
    expect(again.getAttribute('aria-busy')).toBe('true');
  });
});

describe('the color scheme Appearance chose', () => {
  afterEach(() => localStorage.clear());

  it('is set on html before the page loads, with the theme-color for it, as this device last kept it', () => {
    const bars = (doc: Document) => doc.querySelector('meta[name="theme-color"][media]')!.getAttribute('media');

    for (const [kept, scheme, media] of [
      ['light', 'light', 'all'],
      ['dark', 'dark', 'not all'],
    ] as const) {
      const { doc } = page(kept);

      expect([doc.documentElement.getAttribute('data-scheme'), bars(doc)]).toEqual([scheme, media]);
    }

    // None kept, or anything else, leaves the system's.
    for (const kept of [undefined, 'system', 'sepia']) {
      const { doc } = page(kept);

      expect([doc.documentElement.hasAttribute('data-scheme'), bars(doc)]).toEqual([false, '(prefers-color-scheme: light)']);
    }
  });
});
