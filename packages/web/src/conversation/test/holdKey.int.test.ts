// @vitest-environment node
// The hold-to-talk key in a real browser: the whole page (fixtures/holdZonePage.ts) with the page's own stylesheets on a Surface's landscape
// screen with no touch, a recognition the test drives, and Ctrl+Space pressed and released by the browser's own keyboard. jsdom neither lays
// the line out nor gives a key's default action, so this is where the hold's keys, its line's place and the box are checked together.
import { join } from 'node:path';
import esbuild from 'esbuild';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { t } from '../../language/pageTexts.js';
import { BROWSER_HOOK_MS, launchChromium } from '../../test/chromium.js';
import { HOLD_PRESS_MS } from '../pressHold.js';

let browser: Browser;
let html: string;

beforeAll(async () => {
  const script = (
    await esbuild.build({
      entryPoints: [join(import.meta.dirname, 'fixtures/holdZonePage.ts')],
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
  const css = ['theme.css', 'page.css'].map((name) => PAGE_ASSETS[name]!.body).join('\n');

  html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>html, body { height: 100%; margin: 0; }</style><style>${css}</style></head><body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`;
  browser = await launchChromium('hold-to-talk key check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

const WIDTH = 1368;
const HEIGHT = 912;

/** The page on a screen with no touch, once its composer shows, with the page's clock under the test's hand for the hold's threshold. */
async function open(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  const page = await context.newPage();
  const errors: string[] = [];

  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.install();
  await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://localhost/page/?speech=fake');
  await page.waitForFunction(() => document.querySelector('#root .composer textarea') !== null, null, { timeout: 15_000 }).catch(() => {
    throw new Error(`The page did not draw the composer.\n${errors.join('\n')}`);
  });
  return page;
}

/** Holds Ctrl+Space past the threshold, the browser listening. */
async function hold(page: Page): Promise<void> {
  await page.keyboard.down('Control');
  await page.keyboard.down('Space');
  await page.clock.runFor(HOLD_PRESS_MS);
  await page.waitForFunction(() => (window as { listening?: () => number }).listening!() === 1);
}

const hear = (page: Page, words: string) => page.evaluate((said) => (window as { heard?: (words: string, final: boolean) => void }).heard!(said, true), words);
const sent = (page: Page) => page.evaluate(() => ((window as { sent?: Array<{ text: string }> }).sent ?? []).map((one) => one.text));
const box = (page: Page) => page.locator('#composer textarea');

describe('the hold-to-talk key in a real browser', () => {
  it('dictates into the box while the composer shows, and its release sends the whole box', async () => {
    const page = await open();

    await box(page).fill('draft');
    await page.locator('#root').click({ position: { x: 5, y: 5 } });
    await hold(page);
    await hear(page, 'fix the login');
    await expect.poll(() => box(page).inputValue()).toBe('draft fix the login');
    expect(await page.locator('.mic-hold-line').textContent()).toContain(t('conversation.hold.keyCancel.note'));
    await page.keyboard.up('Space');
    await page.keyboard.up('Control');
    await expect.poll(() => sent(page)).toEqual(['draft fix the login']);
    await page.context().close();
  });

  it('puts the box back on Esc, sending nothing, and types nothing into it', async () => {
    const page = await open();

    await box(page).fill('draft');
    await box(page).focus();
    await hold(page);
    await hear(page, 'never mind');
    await expect.poll(() => box(page).inputValue()).toBe('draft never mind');
    await page.keyboard.press('Escape');
    await page.keyboard.up('Space');
    await page.keyboard.up('Control');
    await expect.poll(() => box(page).inputValue()).toBe('draft');
    await page.clock.runFor(1_000);
    expect(await sent(page)).toEqual([]);
    await page.context().close();
  });

  it("shows its words on a line alone in the screen's bottom right corner while the composer is hidden, and sends them alone", async () => {
    const page = await open();

    await box(page).fill('draft');
    // Off the Agent tab, where the tabs fold into the conversation's, the composer hides.
    await page.getByRole('tab', { name: 'Changes' }).click();
    await page.waitForFunction(() => document.querySelector<HTMLElement>('#composer')!.hidden || document.querySelector('#composer .composer') === null || document.querySelector<HTMLElement>('#composer .composer')!.offsetParent === null);
    await hold(page);
    await hear(page, 'open the logs');

    const line = page.locator('#hold-talk .hold-talk-line.alone');

    await expect.poll(() => line.textContent()).toBe(`open the logs${t('conversation.hold.keyCancel.note')}`);

    const placed = (await line.boundingBox())!;

    expect(placed.x + placed.width).toBeLessThanOrEqual(WIDTH);
    expect(placed.y + placed.height).toBeLessThanOrEqual(HEIGHT);
    expect(placed.x + placed.width).toBeGreaterThan(WIDTH - 40);
    expect(placed.y + placed.height).toBeGreaterThan(HEIGHT - 40);
    await page.keyboard.up('Space');
    await page.keyboard.up('Control');
    await page.clock.runFor(100);
    await expect.poll(() => sent(page)).toEqual(['open the logs']);
    expect(await line.count()).toBe(0);
    await page.context().close();
  });
});
