// @vitest-environment node
// The unpinned tree's flyout in a real browser (fixtures/treeFlyoutPage.tsx) with the page's own stylesheets, with a mouse and as a phone:
// choosing a worktree keeps it open, scrolled to the worktree's rows, and choosing a commit closes it. jsdom scrolls nothing, so this is where
// the scroll is measured.
import { join } from 'node:path';
import esbuild from 'esbuild';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { BROWSER_HOOK_MS, launchChromium } from '../../test/chromium.js';

let browser: Browser;
let html: string;

beforeAll(async () => {
  const script = (
    await esbuild.build({
      entryPoints: [join(import.meta.dirname, 'fixtures/treeFlyoutPage.tsx')],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      write: false,
      jsx: 'automatic',
      jsxImportSource: 'preact',
      conditions: ['source'],
      logLevel: 'silent',
    })
  ).outputFiles[0]!.text;
  const css = ['theme.css', 'page.css', 'codicon.css'].map((name) => PAGE_ASSETS[name]!.body).join('\n');

  html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body { margin: 0; } #pane { height: 100vh; }</style><style>${css}</style></head><body><div id="pane"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`;
  browser = await launchChromium('Tree flyout check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

/** The page `width` by `height` px, as a phone with `phone`, its flyout closed. */
async function open(width: number, height: number, phone: boolean): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone });
  const page = await context.newPage();

  await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://localhost/page/');
  await page.evaluate((asPhone) => (window as unknown as { start(phone: boolean): void }).start(asPhone), phone);
  await page.waitForSelector('.worktree-chip');
  return { page, close: () => page.context().close() };
}

/** Whether the flyout is open, how far the rows under REPOSITORIES start below the tree's scrolled top, and the focused row's text. */
const state = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('.tree-scroll')!;
    const start = scroller.querySelector<HTMLElement>(':scope > .repos-section')!.nextElementSibling!;

    return {
      open: document.querySelector('.diff-view')!.classList.contains('tree-open'),
      offset: Math.round(start.getBoundingClientRect().top - scroller.getBoundingClientRect().top),
      scrolled: scroller.scrollTop,
      focused: document.activeElement?.closest('.tree-row')?.textContent ?? null,
    };
  });

describe('the unpinned tree in a real browser', () => {
  for (const [name, width, height, phone] of [
    ['with a mouse', 1100, 700, false],
    ['on a phone', 375, 700, true],
  ] as const) {
    it(`stays open, scrolled to the worktree's rows, when a worktree is chosen, and closes when a commit is, ${name}`, async () => {
      const { page, close } = await open(width, height, phone);

      try {
        await page.click('.worktree-chip');
        expect(await state(page)).toMatchObject({ open: true, scrolled: 0 });
        // Under the bar, whatever its height, to the view's bottom.
        for (const tall of ['', '90px']) {
          expect(await page.evaluate((least) => {
            const view = document.querySelector<HTMLElement>('.diff-view')!;
            const bar = view.querySelector<HTMLElement>(':scope > .changes-bar')!;

            bar.style.minHeight = least;
            const file = Object.assign(document.createElement('div'), { className: 'file-overlay' });

            view.append(file);
            const places = [view.querySelector('.changes-tree')!, file].map((one) => one.getBoundingClientRect()).map((one) => [one.top - bar.getBoundingClientRect().bottom, one.bottom - view.getBoundingClientRect().bottom]);

            file.remove();
            bar.style.minHeight = '';
            return places;
          }, tall)).toEqual([[0, 0], [0, 0]]);
        }
        expect((await state(page)).offset).toBeGreaterThan(0);

        // A tap or click on a worktree row low in REPOSITORIES: its row keeps the focus while it is read, the tree where it was.
        const choose = (selector: string) => (phone ? page.tap(selector) : page.click(selector));
        const finish = () => page.evaluate(() => (window as unknown as { finish(): void }).finish());

        await choose('.worktree-row .tree-row[data-path="D:/w/cli"]');
        const reading = await state(page);

        expect(reading).toMatchObject({ open: true, focused: expect.stringContaining('cli') });
        expect(reading.offset).toBeGreaterThan(0);
        expect(await page.textContent('.tree-row[data-sha="0"]')).toBe('Commit 0 in D:/w/web');

        // Once read, the tree scrolls to its rows, the first focused, and the keyboard goes on into its commits.
        await finish();
        expect(await state(page)).toMatchObject({ open: true, offset: 0, focused: 'COMMITS' });
        await page.keyboard.press('ArrowDown');
        expect((await state(page)).focused).toBe('Commit 0 in D:/w/cli');

        // Enter on a worktree row keeps it open too; scrolled or focused elsewhere while it is read, the tree stays where the operator left it.
        await page.focus('.worktree-row .tree-row[data-path="D:/w/web"]');
        await page.keyboard.press('Enter');
        await page.keyboard.press('ArrowDown');
        await finish();
        expect(await state(page)).toMatchObject({ open: true, focused: expect.stringContaining('auth') });
        expect((await state(page)).offset).toBeGreaterThan(0);

        await choose('.worktree-row .tree-row[data-path="D:/w/ops"]');
        await finish();
        expect(await state(page)).toMatchObject({ open: true, offset: 0, focused: 'COMMITS' });

        // A commit chosen closes it.
        await choose('.tree-row[data-sha="0"]');
        expect((await state(page)).open).toBe(false);
      } finally {
        await close();
      }
    });
  }
});
