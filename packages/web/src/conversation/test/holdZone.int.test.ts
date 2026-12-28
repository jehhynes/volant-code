// @vitest-environment node
// The hold-to-talk zone laid out by a real browser: the whole page (fixtures/holdZonePage.ts) with the page's own stylesheets, on a touch
// screen at a desktop's, a Surface's, a tablet's and a phone's sizes. jsdom lays nothing out, so this is where the zone's box is measured.
import { join } from 'node:path';
import esbuild from 'esbuild';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { BROWSER_HOOK_MS, launchChromium } from '../../test/chromium.js';

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const overlaps = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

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
  browser = await launchChromium('hold-to-talk layout check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

/**
 * The page on a touch screen of `width` by `height`, as a phone with `mobile`, once its composer shows; on a phone, with the work item open.
 * It loads from localhost, a secure context, as the page needs for crypto.randomUUID; `search` is the fixture's options.
 */
async function open(width: number, height: number, mobile = false, search = ''): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: mobile });
  const page = await context.newPage();
  const errors: string[] = [];

  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto(`http://localhost/page/${search}`);

  if (mobile) {
    await page.getByText('Item 1').click();
  }

  await page.waitForFunction(() => document.querySelector('#root .composer') !== null, null, { timeout: 15_000 }).catch(() => {
    throw new Error(`The page did not draw the composer.\n${errors.join('\n')}`);
  });
  return page;
}

/**
 * The page with the button shown, where the composer is hidden: beside the History and Artifacts column (`wide`), with the column maximized
 * over the conversation; otherwise, on the Changes tab.
 */
async function hideComposer(page: Page, wide: boolean): Promise<void> {
  // The composer draws itself a frame or more before the page's tree gives the root its `wide` class and the column its Maximize button, so
  // the layout is awaited, not read: read too early, a wide page would look narrow and the click would wait on a tab it never shows.
  await page
    .waitForFunction((expected) => document.getElementById('root')!.classList.contains('wide') === expected, wide, { timeout: 15_000 })
    .catch(() => {
      throw new Error(`The page did not lay out ${wide ? 'with' : 'without'} the column beside the conversation.`);
    });
  await (wide ? page.getByRole('button', { name: 'Maximize panel' }) : page.getByRole('tab', { name: 'Changes' })).click();
  // Outside the phone's layout the button shows with the composer too, holding its mic, so the hidden composer is awaited.
  await page.waitForFunction(() => document.querySelector('#hold-talk .hold-talk') !== null && !document.getElementById('root')!.classList.contains('hold-talk-box'), null, { timeout: 15_000 });
}

/** The boxes the test compares: the zone, the round button and the composer's box, each null while not drawn. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element | null) => {
      if (element === null) return null;

      const rect = element.getBoundingClientRect();

      return rect.width === 0 || rect.height === 0 ? null : { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    };

    return {
      zone: box(document.querySelector('#hold-talk .hold-talk')),
      disc: box(document.querySelector('#hold-talk .hold-talk-disc')),
      composer: box(document.querySelector('#composer .composer')),
      // The composer's host with the note over it, and its Send.
      room: box(document.querySelector('#composer')),
      send: box(document.querySelector('#composer .send')),
      wide: document.getElementById('root')!.classList.contains('wide'),
    };
  });

/** A long toast card as toast.css places it, where it comes to rest past its slide in. */
const toastCard = (page: Page): Promise<Box> =>
  page.evaluate(() => {
    const notice = document.createElement('div');

    notice.className = 'toast toast-primary';
    notice.textContent = 'Update ready. '.repeat(20);
    document.getElementById('toast')!.append(notice);
    for (const animation of notice.getAnimations()) animation.finish();

    const rect = notice.getBoundingClientRect();

    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  });

/** Whether a touch at (x, y) lands on the zone. */
const hit = (page: Page, x: number, y: number) => page.evaluate(([px, py]) => document.elementFromPoint(px!, py!)?.closest('.hold-talk') != null, [x, y]);

describe('the hold-to-talk zone in a real browser', () => {
  // One page per layout, each its own test: a page start takes about a third of a second alone and several times that on a busy machine. While
  // the composer shows, the button holds its mic in landscape only: on a phone, and in portrait, the composer's mic is within reach.
  for (const [name, width, height, wide, mobile] of [
    ['a desktop', 1920, 1080, true, false],
    ["a Surface's landscape", 1368, 912, false, false],
    ["a Surface's portrait", 912, 1368, false, false],
    ['a small tablet', 800, 1100, false, false],
    ['a phone', 390, 844, false, true],
  ] as const) {
    const boxed = !mobile && width > height;

    it(`${boxed ? 'shows clear of the composer while it shows' : 'does not show while the composer shows'}, and once it is hidden takes a press in a corner square around the 72 px button, on ${name}'s screen`, async () => {
      const page = await open(width, height, mobile);

      // The composer is in the page before it is laid out, and the root gets its `wide` class later still: over a second later on a busy
      // Windows runner, past expect.poll's default timeout.
      await expect.poll(() => measure(page), { timeout: 15_000 }).toMatchObject({ zone: boxed ? expect.anything() : null, composer: expect.anything(), wide });

      if (boxed) {
        const shown = await measure(page);

        // Beside the History and Artifacts column, the corner is the column's; otherwise the zone sits on the composer's top.
        expect(shown.zone, 'zone').toEqual(wide ? { left: width - 144, top: height - 144, right: width, bottom: height } : { left: width - 144, top: shown.room!.top - 144, right: width, bottom: shown.room!.top });
        expect([overlaps(shown.zone!, shown.room!), overlaps(shown.zone!, shown.send!)]).toEqual([false, false]);
      }

      await hideComposer(page, wide);

      const { zone, disc, composer } = await measure(page);

      expect(composer).toBeNull();
      // The round button is 72 px across on a touch screen, a gap from the screen's corner.
      expect([disc!.right - disc!.left, disc!.bottom - disc!.top]).toEqual([72, 72]);
      expect([width - disc!.right, height - disc!.bottom]).toEqual([16, 16]);
      // The zone is the whole square in the screen's corner.
      expect(zone).toEqual({ left: width - 144, top: height - 144, right: width, bottom: height });
      // A touch in the zone off the circle lands on it.
      expect(await hit(page, zone!.left + 2, zone!.top + 2)).toBe(true);
      expect(await hit(page, zone!.right - 2, zone!.bottom - 2)).toBe(true);
      await page.context().close();
    });
  }

  it("lets a menu of the Changes tab's bar take a press over the zone while the body is marked, and only then", async () => {
    const page = await open(1368, 912);

    await hideComposer(page, false);
    const { zone } = await measure(page);

    // Compare's picker, drawn as changes.tsx draws it, reaching the corner.
    await page.evaluate(() => {
      const view = Object.assign(document.createElement('div'), { className: 'diff-view' });

      view.innerHTML = '<div class="changes-bar"><div class="glass changes-menu compare-menu" style="position: fixed; inset: 0; width: auto; max-width: none; max-height: none;"></div></div>';
      document.querySelector('#panel')!.append(view);
    });
    expect(await hit(page, zone!.left + 40, zone!.top + 40)).toBe(true);
    await page.evaluate(() => document.body.toggleAttribute('data-menu-open', true));
    expect(await hit(page, zone!.left + 40, zone!.top + 40)).toBe(false);
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.classList.contains('compare-menu'), [zone!.left + 40, zone!.top + 40])).toBe(true);
    await page.context().close();
  });

  it("keeps the line's newest words in view at its right end, however long it grows", async () => {
    const page = await open(390, 844, true);

    await hideComposer(page, false);
    const ends = await page.evaluate(() => {
      const line = document.createElement('div');

      line.className = 'hold-talk-line held';
      line.innerHTML = `<span class="hold-talk-words">${'words heard so far '.repeat(30)}<span class="hold-talk-live"> and the last</span></span>`;
      document.querySelector('#hold-talk')!.append(line);
      const box = line.getBoundingClientRect();
      const words = line.querySelector('.hold-talk-words')!.getBoundingClientRect();

      return { cut: words.left < box.left, end: box.right - words.right, inScreen: box.left >= 0 };
    });

    expect(ends).toEqual({ cut: true, end: expect.any(Number), inScreen: true });
    // Its padding and border.
    expect(ends.end).toBeGreaterThan(0);
    expect(ends.end).toBeLessThan(20);
    await page.context().close();
  });

  for (const [name, width, height, wide, mobile] of [
    ['a desktop', 1920, 1080, true, false],
    ["a Surface's landscape", 1368, 912, false, false],
    ['a phone', 390, 844, false, true],
  ] as const) {
    it(`keeps the toast above the zone, so a press in the zone never lands on it, on ${name}'s screen`, async () => {
      const page = await open(width, height, mobile);

      await hideComposer(page, wide);
      const { zone } = await measure(page);

      expect(overlaps(zone!, await toastCard(page))).toBe(false);
      await page.context().close();
    });

    if (!mobile) {
      it(`keeps the toast above the zone while the zone holds the composer's mic, on ${name}'s screen`, async () => {
        const page = await open(width, height, mobile);

        await page.waitForFunction(() => document.getElementById('root')!.classList.contains('hold-talk-box'), null, { timeout: 15_000 });
        const card = await toastCard(page);
        const { zone } = await measure(page);

        expect(overlaps(zone!, card)).toBe(false);
        await page.context().close();
      });
    }

    it(`stays above the console's keys bar on ${name}'s screen`, async () => {
      const page = await open(width, height, mobile);

      await hideComposer(page, wide);
      // The console's keys bar, 120 px tall, as console.ts says where its top is.
      await page.evaluate(() => {
        const keys = document.createElement('div');

        keys.id = 'keys';
        keys.style.cssText = 'position: fixed; left: 0; right: 0; bottom: 0; height: 120px';
        document.body.append(keys);
        document.documentElement.style.setProperty('--vc-console-keys-top', '120px');
      });

      const { zone } = await measure(page);

      expect(zone).not.toBeNull();
      expect(zone!.bottom).toBe(height - 120);
      await page.context().close();
    });
  }

  // Over the conversation's end, the zone would take a tap meant for the last card's Submit; beside the column, or hidden in portrait, it is not there.
  for (const [name, width, height, room] of [
    ["a Surface's landscape", 1368, 912, true],
    ["a Surface's portrait", 912, 1368, false],
    ['a desktop', 1920, 1080, false],
  ] as const) {
    it(`${room ? 'leaves' : 'leaves no'} room at the conversation's end for the last card's Submit to scroll clear of the zone, on ${name}'s screen`, async () => {
      const page = await open(width, height, false, '?question=1');
      const submit = page.getByRole('button', { name: 'Submit' });

      await submit.waitFor({ timeout: 15_000 });
      await page.waitForFunction((on) => document.getElementById('root')!.classList.contains('hold-talk-box') === on, width > height, { timeout: 15_000 });

      const end = await page.evaluate(() => {
        const panel = document.getElementById('panel')!;

        panel.scrollTop = panel.scrollHeight;
        return { overflows: panel.scrollHeight > panel.clientHeight, pad: getComputedStyle(panel).paddingBottom };
      });
      const { zone } = await measure(page);
      const card = (await submit.boundingBox())!;

      expect(end).toEqual({ overflows: true, pad: room ? `${16 + 144}px` : '16px' });

      if (zone !== null) {
        expect(overlaps(zone, { left: card.x, top: card.y, right: card.x + card.width, bottom: card.y + card.height })).toBe(false);
      }

      await page.context().close();
    });
  }

  it("keeps the conversation's end clear of the questions chip", async () => {
    const page = await open(1920, 1080, false, '?question=earlier');
    const chip = page.locator('.question-waiting');

    await chip.waitFor({ timeout: 5_000 });
    // The conversation opens at its end and stays there as the chip takes its room.
    await page.waitForFunction(() => {
      const panel = document.getElementById('panel')!;

      return panel.scrollTop > 0 && panel.scrollHeight - panel.scrollTop - panel.clientHeight <= 1;
    }, null, { timeout: 5_000 });

    const last = (await page.getByText('Message 29', { exact: true }).boundingBox())!;

    expect(last.y + last.height).toBeLessThanOrEqual((await chip.boundingBox())!.y);
    await page.context().close();
  });
});
