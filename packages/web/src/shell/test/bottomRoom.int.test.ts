// @vitest-environment node
// Where the toast sits, laid out by a real browser with the page's own stylesheets: at the bottom right above what lies at the screen's
// bottom, with the composer counted only where it lies under it, or on mobile at the screen's top. jsdom resolves no var() in max(), so this is
// where its place is measured.
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { BROWSER_HOOK_MS, launchChromium } from '../../test/chromium.js';

/** What the page shows at its bottom, by height; the console's keys are measured, as console.ts sets them. */
interface Bottom {
  /** #root's classes, such as `wide` or `mobile-alerts`. */
  readonly classes: string;
  readonly phone?: boolean;
  readonly composer?: number;
  /** The note over the composer. */
  readonly note?: number;
  readonly consoleKeys?: number;
  /** Settings' Save bar. */
  readonly settingsBar?: number;
  /** How far iOS has panned the visible screen down (showMessage.ts). */
  readonly viewportTop?: number;
  /** The cards' texts, oldest first; one by default. */
  readonly cards?: readonly string[];
}

/** Where the toast lies on the screen: its gaps to the screen's edges, its width, and its cards' texts from the top down. */
interface Place {
  readonly toast: number;
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly width: number;
  readonly order: string[];
  /** How far above the screen's bottom the History and Artifacts column ends. */
  readonly column: number;
}

/** The safe-area top the checks set, as an iPhone's status bar gives it. */
const TOP = 20;

let browser: Browser;
let css: string;

beforeAll(async () => {
  css = ['theme.css', 'page.css'].map((name) => PAGE_ASSETS[name]!.body).join('\n');
  browser = await launchChromium('toast place check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

/** Where the toast lies on a screen `width` px wide, touch with `mobile`; `toast` is how far above the screen's bottom it ends. */
async function place(width: number, bottom: Bottom, mobile = false): Promise<Place> {
  const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: mobile, isMobile: mobile });
  const page: Page = await context.newPage();
  /** A box `height` px tall, `above` px from the screen's bottom; none without a height. */
  const box = (named: string, height: number | undefined, above = 0): string => (height === undefined ? '' : `<div ${named} style="position: absolute; bottom: ${above}px; box-sizing: border-box; height: ${height}px; min-height: 0; padding: 0; width: 100px;"></div>`);
  const cards = (bottom.cards ?? ['Saved']).map((text) => `<div class="toast toast-default"><div class="toast-body"><span class="toast-text">${text}</span></div></div>`).join('');
  const body = `<div id="root" class="${bottom.classes}">
    <div class="main">${box('class="settings-bar"', bottom.settingsBar)}${box('id="note"', bottom.note, bottom.composer)}${box('id="composer"', bottom.composer)}</div>
    <aside class="detail"></aside>
    <div id="toast">${cards}</div>
  </div>`;
  const rootVars = [`--vc-top: ${TOP}px;`, bottom.viewportTop === undefined ? '' : `--vc-viewport-top: ${bottom.viewportTop}px;`, bottom.consoleKeys === undefined ? '' : `--vc-console-keys-top: ${bottom.consoleKeys}px;`].join(' ');

  await page.setContent(`<!doctype html><html lang="en" class="${bottom.phone === true ? 'phone' : ''}" style="${rootVars}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>html, body { height: 100%; margin: 0; }</style><style>${css}</style></head><body>${body}</body></html>`);

  const measured = await page.evaluate(() => {
    const host = document.querySelector('#toast')!.getBoundingClientRect();
    const screen = document.documentElement;
    const order = [...document.querySelectorAll('.toast')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((one) => one.textContent ?? '');

    return { toast: Math.round(screen.clientHeight - host.bottom), top: Math.round(host.top), left: Math.round(host.left), right: Math.round(screen.clientWidth - host.right), width: Math.round(host.width), order, column: Math.round(screen.clientHeight - document.querySelector('.detail')!.getBoundingClientRect().bottom) };
  });

  await context.close();
  return measured;
}

describe('the toast at the bottom right, on a desktop and a touch screen with Hold to talk off', () => {
  it("sits 12 px above the screen's bottom, 16 px from its right and 360 px wide on a wide page, whose composer is in the conversation's column", async () => {
    expect(await place(1600, { classes: 'wide work-item-open', composer: 135 })).toMatchObject({ toast: 12, right: 16, width: 360 });
  });

  it('stays at the bottom right on a wide touch screen, clear of the composer, and sits above it while the maximized column ends above it for dictation', async () => {
    expect(await place(1100, { classes: 'wide work-item-open', composer: 135 }, true)).toMatchObject({ toast: 12, right: 16, width: 360 });
    expect((await place(1300, { classes: 'wide work-item-open maximized dictating', composer: 135 })).toast).toBe(147);
  });

  it('ends the maximized column where the composer and the note over it start, while dictating alone', async () => {
    expect((await place(1300, { classes: 'wide work-item-open maximized dictating', composer: 135, note: 40 })).column).toBe(175);
    expect((await place(1300, { classes: 'wide work-item-open maximized', composer: 135, note: 40 })).column).toBe(0);
  });

  it('sits above the note over the composer', async () => {
    expect((await place(1000, { classes: 'work-item-open', composer: 135, note: 40 })).toast).toBe(187);
  });

  it('sits above the composer where the conversation is its own view', async () => {
    expect(await place(1000, { classes: 'work-item-open', composer: 135 })).toMatchObject({ toast: 147 });
  });

  it("sits above the console's keys and Settings' Save bar", async () => {
    expect((await place(1600, { classes: 'wide work-item-open', consoleKeys: 100 })).toast).toBe(112);
    expect((await place(1600, { classes: 'wide settings-open', settingsBar: 81 })).toast).toBe(93);
  });

  it('shows the newest card at the bottom', async () => {
    expect((await place(1600, { classes: 'wide', cards: ['Older', 'Newer'] })).order).toEqual(['Older', 'Newer']);
  });
});

describe('the toast on mobile', () => {
  it("drops from the top across a phone's page, whatever lies at its bottom", async () => {
    for (const bottom of [
      { classes: 'work-item-open', phone: true, composer: 90 },
      { classes: '', phone: true },
      { classes: 'settings-open', phone: true, settingsBar: 81 },
      { classes: 'work-item-open mobile-alerts', phone: true, composer: 90 },
    ]) {
      expect(await place(375, bottom, true), bottom.classes).toMatchObject({ top: TOP + 8, left: 8, right: 8, width: 359 });
    }
  });

  it('drops from the top center at 380 px on a touch screen with Hold to talk on, in landscape and portrait', async () => {
    expect(await place(1100, { classes: 'wide work-item-open mobile-alerts', composer: 135 }, true)).toMatchObject({ top: TOP + 8, left: 360, right: 360, width: 380 });
    expect(await place(800, { classes: 'work-item-open mobile-alerts', composer: 135 }, true)).toMatchObject({ top: TOP + 8, left: 210, right: 210, width: 380 });
  });

  it('follows the visible screen while iOS pans it above the keyboard', async () => {
    expect((await place(375, { classes: 'work-item-open', phone: true, viewportTop: 300 }, true)).top).toBe(TOP + 300 + 8);
  });

  it('shows the newest card at the top', async () => {
    expect((await place(375, { classes: '', phone: true, cards: ['Older', 'Update ready', 'Newer'] }, true)).order).toEqual(['Newer', 'Update ready', 'Older']);
    expect((await place(1100, { classes: 'wide mobile-alerts', cards: ['Older', 'Newer'] }, true)).order).toEqual(['Newer', 'Older']);
  });
});
