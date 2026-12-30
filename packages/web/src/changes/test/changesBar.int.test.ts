// @vitest-environment node
// The Changes tab's bar laid out by a real browser (fixtures/changesBarPage.tsx) with the page's own stylesheets, with a mouse and on a touch
// screen, at a Surface pane's width and a desktop's. jsdom lays nothing out, so this is where the bar's controls are measured.
import { join } from 'node:path';
import esbuild from 'esbuild';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { BROWSER_HOOK_MS, launchChromium } from '../../test/chromium.js';

/** A control's box and whether its content fits it; for the chip and the range, whether their label does too. */
interface Control {
  readonly action: string;
  readonly left: number;
  readonly right: number;
  readonly fits: boolean;
  /** The drawn width of its label, 0 when the label is hidden; null with no label. */
  readonly labelWidth: number | null;
  readonly labelFits: boolean | null;
  readonly shaFits: boolean | null;
  /** Whether it holds the dot that says another worktree has new changes. */
  readonly dot: boolean;
}

interface Bar {
  readonly name: string;
  readonly left: number;
  readonly right: number;
  readonly controls: Control[];
}

let browser: Browser;
let html: string;

beforeAll(async () => {
  const script = (
    await esbuild.build({
      entryPoints: [join(import.meta.dirname, 'fixtures/changesBarPage.tsx')],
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
  // codicon.css draws the icons, whose widths the bar's least widths include; it loads its font by a relative URL, which `open` serves.
  const css = ['theme.css', 'page.css', 'codicon.css'].map((name) => PAGE_ASSETS[name]!.body).join('\n');

  html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body { margin: 0; }</style><style>${css}</style></head><body><div id="bars"></div><div id="files"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`;
  browser = await launchChromium('Changes bar layout check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

/** The page `width` px wide, with a mouse or on a touch screen, as a phone with `phone`, once its icons' font has loaded. */
async function open(width: number, height: number, touch = false, phone = false): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch });
  const page = await context.newPage();
  const font = PAGE_ASSETS['codicon.ttf']!;

  await page.route('http://localhost/**', (route) =>
    route.request().url().endsWith('.ttf') ? route.fulfill({ contentType: 'font/ttf', body: font.base64 === true ? Buffer.from(font.body as string, 'base64') : font.body }) : route.fulfill({ contentType: 'text/html', body: html }),
  );
  await page.goto('http://localhost/page/');
  await page.waitForSelector('[data-case="long-worktree"] .changes-range');
  await page.evaluate(async (asPhone) => {
    document.documentElement.classList.toggle('phone', asPhone);
    await document.fonts.load('16px codicon');
  }, phone);
  return { page, close: () => context.close() };
}

/** Each case's bar as a page `width` px wide lays it out, with a mouse or on a touch screen, as a phone with `phone`. */
async function bars(width: number, touch: boolean, phone = false): Promise<Bar[]> {
  const { page, close } = await open(width, 400, touch, phone);
  const measured = await page.evaluate(() => {
    // Content fits a box when it is no wider than the box, to the pixel scrollWidth rounds to.
    const fits = (element: Element | null): boolean | null => (element === null ? null : element.scrollWidth <= Math.ceil(element.getBoundingClientRect().width));

    return [...document.querySelectorAll<HTMLElement>('[data-case]')].map((view) => {
      const bar = view.querySelector('.changes-bar')!;
      const style = getComputedStyle(bar);
      const rect = bar.getBoundingClientRect();

      return {
        name: view.dataset['case']!,
        left: rect.left + parseFloat(style.paddingLeft),
        right: rect.right - parseFloat(style.paddingRight),
        controls: [...bar.querySelectorAll<HTMLElement>('button[data-action]')].map((one) => {
          const box = one.getBoundingClientRect();

          return { action: one.dataset['action']!, left: box.left, right: box.right, fits: fits(one)!, labelFits: fits(one.querySelector('.bar-dropdown-label')), labelWidth: one.querySelector('.bar-dropdown-label')?.getBoundingClientRect().width ?? null, shaFits: fits(one.querySelector('.changes-range-sha')), dot: one.querySelector('.worktree-dot') !== null };
        }),
      };
    });
  });

  await close();
  return measured;
}

describe('the Changes bar in a real browser', () => {
  it('names the commit in full in the range menu, and keeps each range row inside it with its name whole, beside a long base branch', async () => {
    const { page, close } = await open(590, 700);

    await page.click('[data-case="commit"] [data-action="changes-range"]');
    const menu = await page.evaluate(() => {
      const element = document.querySelector('.range-menu')!;
      const box = element.getBoundingClientRect();

      return {
        head: element.querySelector('.range-head')!.textContent,
        rows: [...element.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map((row) => ({
          name: row.querySelector('.title')!.textContent,
          nameFits: row.querySelector('.title')!.scrollWidth <= Math.ceil(row.querySelector('.title')!.getBoundingClientRect().width),
          inside: [...row.children].every((child) => child.getBoundingClientRect().right <= box.right + 0.5),
        })),
      };
    });

    await close();
    expect(menu.head).toBe('Commit a6b290e: fix(server): name the macOS link app, and read a padded ps state column');
    expect(menu.rows.map((row) => row.name)).toEqual(['All changes', 'Uncommitted']);
    for (const row of menu.rows) expect(row, row.name!).toMatchObject({ nameFits: true, inside: true });
  });

  for (const touch of [false, true]) {
    for (const width of [590, 1100]) {
      it(`keeps every control whole and apart, the range alone giving way, ${width} px wide${touch ? ' on a touch screen' : ''}`, async () => {
        for (const bar of await bars(width, touch)) {
          const control = (action: string): Control => bar.controls.find((one) => one.action === action)!;

          expect(bar.controls.map((one) => one.action), bar.name).toEqual(['tree-flyout', 'changes-menu', 'changes-range', 'changes-more']);
          // In order, inside the bar, none over the next.
          expect(bar.controls[0]!.left, bar.name).toBeGreaterThanOrEqual(bar.left - 0.5);
          expect(bar.controls.at(-1)!.right, bar.name).toBeLessThanOrEqual(bar.right + 0.5);
          for (const [at, one] of bar.controls.slice(1).entries()) {
            expect(one.left, `${bar.name}: ${one.action}`).toBeGreaterThanOrEqual(bar.controls[at]!.right - 0.5);
          }

          // Each control holds its content; only the range's label and a long worktree name are cut.
          for (const one of bar.controls) expect(one.fits, `${bar.name}: ${one.action}`).toBe(true);
          expect(control('changes-menu').labelFits, bar.name).toBe(true);
          expect(control('tree-flyout').labelFits, bar.name).toBe(bar.name !== 'long-worktree');

          // A commit's SHA shows whole; the long subject is cut at 590 px.
          if (bar.name === 'commit' || bar.name === 'long-worktree') {
            expect(control('changes-range').shaFits, bar.name).toBe(true);
          }

          if (bar.name === 'commit' && width === 590) {
            expect(control('changes-range').labelFits).toBe(false);
          }

          // The chip, first, shows and hides the tree; it has the dot while another worktree has new changes, and a lone worktree's has none.
          const chip = control('tree-flyout');

          expect(chip.dot, bar.name).toBe(bar.name !== 'alone');
          // A long worktree name takes at most a quarter of the bar.
          expect(chip.right - chip.left, bar.name).toBeLessThanOrEqual((bar.right - bar.left) / 4 + 0.5);
        }
      });
    }
  }

  for (const width of [320, 375]) {
    it(`keeps every control inside a phone's bar and apart, the chip's name, the SHA and on the narrowest Go to's count giving way, ${width} px wide`, async () => {
      for (const bar of await bars(width, true, true)) {
        expect(bar.controls.map((one) => one.action), bar.name).toEqual(['tree-flyout', 'changes-menu', 'changes-range', 'changes-more']);
        expect(bar.controls[0]!.left, bar.name).toBeGreaterThanOrEqual(bar.left - 0.5);
        expect(bar.controls.at(-1)!.right, bar.name).toBeLessThanOrEqual(bar.right + 0.5);
        for (const [at, one] of bar.controls.slice(1).entries()) {
          expect(one.left, `${bar.name}: ${one.action}`).toBeGreaterThanOrEqual(bar.controls[at]!.right - 0.5);
        }

        for (const one of bar.controls) expect(one.fits, `${bar.name}: ${one.action}`).toBe(true);
        // On a phone the chip is its icon, dot and chevron alone; the tree it opens names the worktree.
        expect(bar.controls.find((one) => one.action === 'tree-flyout')!.labelWidth, bar.name).toBe(0);
        // Go to keeps its count down to 375 px.
        if (width >= 375) expect(bar.controls.find((one) => one.action === 'changes-menu')!.labelFits, bar.name).toBe(true);
      }
    });
  }

  /** The file cases' heads at `room` px of content width: the tools that show, as each one's label and size, and whether ⋯ shows. */
  const heads = (page: Page, room: number) =>
    page.evaluate((wanted) => {
      const content = (head: Element): number => head.clientWidth - parseFloat(getComputedStyle(head).paddingLeft) - parseFloat(getComputedStyle(head).paddingRight);

      return Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>('[data-file-case]')].map((view) => {
          const head = view.querySelector('.changes-file-head')!;

          view.style.width = `${view.getBoundingClientRect().width + wanted - content(head)}px`;

          const shown = [...head.querySelectorAll<HTMLElement>('.file-tools > *')].filter((one) => one.offsetWidth > 0);
          const bar = view.querySelector('.changes-bar')!;

          return [
            view.dataset['fileCase']!,
            { room: content(head), tools: shown.map((one) => one.getAttribute('aria-label')), sizes: [...new Set(shown.filter((one) => one.matches('.icon')).map((one) => `${one.offsetWidth}x${one.offsetHeight}`))], more: head.querySelector<HTMLElement>('.file-more')!.offsetWidth > 0, fits: bar.scrollWidth <= bar.clientWidth },
          ];
        }),
      );
    }, room);
  const QUOTE = 'Quote the selected lines in the message';
  const DIFF = "Show this file's diff in \"Changes\"";
  const WRAP = 'Do not wrap long lines';

  for (const touch of [false, true]) {
    it(`shows a file's actions as icons of one size with 560 px for the file, and folds them into ⋯ under that${touch ? ', on a touch screen' : ''}`, async () => {
      const { page, close } = await open(900, 700, touch);
      const wide = await heads(page, 560);
      const narrow = await heads(page, 559);

      await close();

      const sizes = [touch ? '44x44' : '28x28'];

      expect(wide).toEqual({
        changes: { room: 560, tools: [QUOTE, 'Show', WRAP, 'Copy path'], sizes, more: false, fits: true },
        files: { room: 560, tools: [QUOTE, DIFF, 'Open in tab', WRAP, 'Copy path'], sizes, more: false, fits: true },
        picture: { room: 560, tools: [DIFF, 'Open in tab', 'Copy path', 'Open in new window'], sizes, more: false, fits: true },
      });
      expect(narrow).toEqual({
        changes: { room: 559, tools: [QUOTE, 'Show'], sizes, more: true, fits: true },
        files: { room: 559, tools: [QUOTE, DIFF], sizes, more: true, fits: true },
        picture: { room: 559, tools: [DIFF], sizes, more: true, fits: true },
      });
    });
  }

  it("keeps a phone's file actions in ⋯ however wide its bar, and opens ⋯ inside a narrow bar", async () => {
    const phone = await open(900, 400, true, true);
    const wide = await heads(phone.page, 700);

    await phone.close();
    for (const [name, one] of Object.entries(wide)) expect(one, name).toMatchObject({ tools: name === 'picture' ? [] : [QUOTE], more: true });

    const { page, close } = await open(900, 700);

    await heads(page, 260);
    await page.click('[data-file-case="files"] .file-more');

    const menu = await page.evaluate(() => {
      const element = document.querySelector('.file-more-menu')!;
      const box = element.getBoundingClientRect();
      const bar = element.closest('.changes-bar')!.getBoundingClientRect();

      return { inside: box.left >= bar.left && box.right <= bar.right, under: box.top >= bar.bottom - 2, rows: [...element.querySelectorAll('.menu-row')].filter((row) => (row as HTMLElement).offsetWidth > 0).map((row) => row.textContent) };
    });

    await close();
    expect(menu).toEqual({ inside: true, under: true, rows: ['Open in tab', 'Wrap long lines', 'Copy path'] });
  });
});
