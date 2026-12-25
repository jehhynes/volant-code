// @vitest-environment node
// Dictation into the composer in a real browser, over the whole page (fixtures/timelinePage.ts): jsdom neither scrolls a box nor types into it.
import { join } from 'node:path';
import esbuild from 'esbuild';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { BROWSER_HOOK_MS, launchChromium } from '../../test/chromium.js';
import type { FakeDictation } from '../../test/fakeDictation.js';

declare global {
  interface Window {
    /** The page's dictation (fixtures/timelinePage.ts). */
    FakeDictation: typeof FakeDictation;
  }
}

let browser: Browser;
let html: string;

beforeAll(async () => {
  const script = (
    await esbuild.build({
      entryPoints: [join(import.meta.dirname, 'fixtures/timelinePage.ts')],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      write: false,
      jsx: 'automatic',
      jsxImportSource: 'preact',
      logLevel: 'silent',
    })
  ).outputFiles[0]!.text;
  const css = ['codicon.css', 'theme.css', 'page.css'].map((name) => PAGE_ASSETS[name]!.body).join('\n');

  html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>html, body { height: 100%; margin: 0; }</style><style>${css}</style></head><body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`;
  browser = await launchChromium('dictation check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

/**
 * The page at `width` by `height`, as a phone with `mobile`, once its conversation shows; `search` is the fixture's options. `touch` gives a
 * touch screen, which a phone has, so a desktop's page can have one too.
 */
async function open(width: number, height: number, search = '', mobile = false, touch = mobile): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: mobile });
  const page = await context.newPage();
  const errors: string[] = [];

  page.on('pageerror', (error) => errors.push(error.message));
  // The icon fonts, which give a chevron and an icon their widths, are served under their hashed names.
  await page.route('http://localhost/**', (route) => {
    const font = /\/(codicon|volant-icons)[^/]*\.ttf$/.exec(new URL(route.request().url()).pathname);

    return font === null ? route.fulfill({ contentType: 'text/html', body: html }) : route.fulfill({ contentType: 'font/ttf', body: Buffer.from(PAGE_ASSETS[`${font[1]}.ttf`]!.body, 'base64') });
  });
  // An attached picture, 600 by 200.
  await page.route(/pasted-/, (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="#4a7"/></svg>' }));
  await page.goto(`http://localhost/page/${search}`);

  if (mobile) {
    await page.getByText('Fix CSV export dates').first().click();
  }

  // On a phone the conversation's screen, composer included, shows only once the tap has opened it.
  await page.waitForFunction(() => document.querySelector('#root .timeline > li')?.checkVisibility() === true && document.querySelector('#composer .composer')?.checkVisibility() === true, null, { timeout: 15_000 }).catch(() => {
    throw new Error(`The page did not draw the conversation.\n${errors.join('\n')}`);
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}


/** The two boxes that take dictation: the composer's, and the Comment field of a question card. */
const BOXES = { composer: '#composer .composer', card: '.question-card .qc-comment-field' } as const;

/** Starts the mic of the box in `host` and dictates `phrases` finished phrases. */
async function dictate(page: Page, host: string, phrases: number): Promise<void> {
  await page.locator(`${host} button.mic`).first().click();
  await page.waitForFunction(() => window.FakeDictation.last !== undefined);
  await page.evaluate((count) => {
    const { events } = window.FakeDictation.last!;

    events.listening();
    for (let i = 0; i < count; i++) events.final(`Phrase ${i} goes on with quite a few more words than fit on one line of the box.`);
  }, phrases);
}

describe('dictation into a box as tall as it grows', () => {
  it.each([
    ['the composer on a desktop', BOXES.composer, 1300, false],
    ['the composer on a phone', BOXES.composer, 390, true],
    ['a question card on a desktop', BOXES.card, 1300, false],
    ['a question card on a phone', BOXES.card, 390, true],
  ])('keeps the newest words in view in %s, as phrases finish and as the page draws again', async (_name, host, width, mobile) => {
    const page = await open(width, 800, '', mobile);

    // Enough to scroll the widest box in the narrowest system font.
    await dictate(page, host, 40);

    const steps = await page.evaluate(async (selector) => {
      const field = document.querySelector<HTMLElement>(`${selector}:has(button.mic)`)!;
      const box = field.querySelector('textarea')!;
      const { events } = window.FakeDictation.last!;
      const live = 'these words are still being heard and wrap onto more lines of the box '.repeat(5);
      const drawn = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
      /** What scrolls: the text box, or while live words show, the element round it. */
      const scroller = (): HTMLElement => field.querySelector<HTMLElement>('.live-box.live-showing') ?? box;
      /** How far the text's end is below the view, in pixels. */
      const gap = (): number => Math.round(scroller().scrollHeight - scroller().clientHeight - scroller().scrollTop);
      /** Whether the last of the live words is drawn inside the box. */
      const liveShows = (): boolean => {
        const words = field.querySelector('.live-words')!.getBoundingClientRect();
        const view = scroller().getBoundingClientRect();

        return words.height > 0 && words.bottom <= view.bottom + 1;
      };
      const seen: Record<string, unknown> = {};

      await drawn();
      seen['scrolls'] = box.scrollHeight > box.clientHeight;
      seen['finished'] = gap();
      events.interim(live);
      await drawn();
      seen['live'] = [gap(), liveShows()];
      // The mic's other state draws the box again with the same words.
      field.querySelector<HTMLElement>('button.mic')!.click();
      await drawn();
      seen['redrawn'] = [gap(), liveShows()];
      events.final(live);
      events.interim('');
      await drawn();
      seen['last'] = gap();
      return seen;
    }, host);

    expect(steps).toEqual({ scrolls: true, finished: 0, live: [0, true], redrawn: [0, true], last: 0 });
    await page.context().close();
  });

  it.each([
    ['the composer', BOXES.composer],
    ['a question card', BOXES.card],
  ])('grows %s with its text up to 200 px or a third of the window, keeps that height as live words come and settle, and shrinks again', async (_name, host) => {
    for (const [height, most] of [[900, 200], [540, 180]] as const) {
      const page = await open(1300, height);
      const field = page.locator(`${host}:has(button.mic)`).first();
      const box = field.locator('textarea');
      // The card's box has a 1 px frame.
      const tall = async (): Promise<number> => (await field.locator('.live-box').boundingBox())!.height;

      await box.fill('one');
      const one = await tall();

      await box.fill('one\ntwo\nthree');
      const three = await tall();

      expect(three).toBeGreaterThan(one);
      await box.fill('line\n'.repeat(40));
      expect(Math.abs((await tall()) - most)).toBeLessThanOrEqual(2);
      await box.press('End');
      expect(await box.evaluate((element: HTMLTextAreaElement) => element.scrollHeight > element.clientHeight)).toBe(true);
      await box.fill('one');
      expect(await tall()).toBe(one);

      // Live words alone make room for themselves, up to the same height, and give it back.
      await dictate(page, host, 0);
      await page.evaluate(() => window.FakeDictation.last!.events.interim('still being heard '.repeat(200)));
      await expect.poll(tall).toBeGreaterThan(most - 3);
      expect(await tall()).toBeLessThanOrEqual(most + 2);
      await page.evaluate(() => window.FakeDictation.last!.events.interim(''));
      await expect.poll(tall).toBe(one);
      await page.context().close();
    }
  });

  it.each([
    ['the composer', BOXES.composer],
    ['a question card', BOXES.card],
  ])('keeps the last word still being heard in view in %s as the window narrows and shortens', async (_name, host) => {
    const page = await open(1300, 900);
    const box = page.locator(`${host}:has(button.mic)`).first().locator('.live-box');

    await dictate(page, host, 0);
    await page.evaluate(() => window.FakeDictation.last!.events.interim('still being heard '.repeat(200)));
    const below = () => box.evaluate((element) => Math.round(element.scrollHeight - element.clientHeight - element.scrollTop));

    await expect.poll(() => box.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    for (const [width, height] of [[1000, 900], [1000, 540]] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await expect.poll(below).toBeLessThanOrEqual(1);
    }
    await page.context().close();
  });

  it.each([
    ['the composer', BOXES.composer],
    ['a question card', BOXES.card],
  ])('ends in %s at the first key typed, which goes after the words heard', async (_name, host) => {
    const page = await open(1300, 800);
    const field = page.locator(`${host}:has(button.mic)`).first();
    const box = field.locator('textarea');

    await box.fill('Please');
    await dictate(page, host, 0);
    await page.evaluate(() => {
      const { events } = window.FakeDictation.last!;

      events.final('fix the');
      events.interim('login');
    });
    await box.press('!');
    expect(await box.inputValue()).toBe('Please fix the login!');
    // The card draws the mic again a frame after the key.
    await field.locator('button.mic[aria-pressed="false"]').waitFor();
    await page.context().close();
  });
});
