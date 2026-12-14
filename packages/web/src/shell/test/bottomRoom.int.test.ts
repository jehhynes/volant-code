// @vitest-environment node
// Where the toast and Update ready sit, laid out by a real browser with the page's own stylesheets: above what lies at the screen's bottom,
// with the composer counted only where it lies under them. jsdom resolves no var() in max(), so this is where their places are measured.
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { launchChromium } from '../../test/chromium.js';

/** The page's bottom parts as pageTree.tsx, connectionScreen.ts and console.ts leave them: the measured heights are set as they set them. */
interface Bottom {
  /** #root's classes, such as `wide` or `hold-talk-on`. */
  readonly classes: string;
  readonly phone?: boolean;
  readonly composer?: number;
  readonly phoneBar?: number;
  readonly consoleKeys?: number;
  readonly updateTop?: number;
  /** Settings' Save bar's measured height, with the bar shown. */
  readonly settingsBar?: number;
}

let browser: Browser;
let css: string;

beforeAll(async () => {
  css = ['theme.css', 'page.css'].map((name) => PAGE_ASSETS[name]!.body).join('\n');
  browser = await launchChromium('toast place check');
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

/** How far above the screen's bottom the toast and Update ready end, on a screen `width` px wide, touch with `mobile`. */
async function gaps(width: number, bottom: Bottom, mobile = false): Promise<{ toast: number; update: number; holdZone: number }> {
  const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: mobile, isMobile: mobile });
  const page: Page = await context.newPage();
  const vars = [
    bottom.composer === undefined ? '' : `--vc-composer-height: ${bottom.composer}px;`,
    bottom.phoneBar === undefined ? '' : `--vc-phone-bar-height: ${bottom.phoneBar}px;`,
    bottom.updateTop === undefined ? '' : `--vc-update-top: ${bottom.updateTop}px;`,
    bottom.settingsBar === undefined ? '' : `--vc-settings-bar-height: ${bottom.settingsBar}px;`,
  ].join(' ');
  const body = `<div id="root" class="${bottom.classes}" style="${vars}">
    ${bottom.settingsBar === undefined ? '' : '<div class="settings-bar"></div>'}
    <div id="connection"><div class="conn-update">Update ready</div></div>
    <div id="toast"><div class="toast info"><div class="toast-body"><span class="toast-text">Saved</span></div></div></div>
  </div>`;

  await page.setContent(`<!doctype html><html lang="en" class="${bottom.phone === true ? 'phone' : ''}" style="${bottom.consoleKeys === undefined ? '' : `--vc-console-keys-top: ${bottom.consoleKeys}px`}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>html, body { height: 100%; margin: 0; }</style><style>${css}</style></head><body>${body}</body></html>`);

  const measured = await page.evaluate(() => {
    const above = (selector: string) => Math.round(document.documentElement.clientHeight - document.querySelector(selector)!.getBoundingClientRect().bottom);
    const zone = document.createElement('div');

    zone.style.height = 'var(--hold-talk-zone)';
    document.body.append(zone);
    return { toast: above('#toast'), update: above('.conn-update'), holdZone: Math.round(zone.getBoundingClientRect().height) };
  });

  await context.close();
  return measured;
}

describe('the toast', () => {
  it('sits 12 px above the screen\'s bottom on a wide page, whose composer is in the conversation\'s column, while Update ready stays above the composer', async () => {
    expect(await gaps(1600, { classes: 'wide work-item-open', composer: 135 })).toMatchObject({ toast: 12, update: 147 });
  });

  it('sits above the composer on a wide touch screen, where it runs across the page, and while the maximized column ends above the composer for dictation', async () => {
    expect((await gaps(1100, { classes: 'wide work-item-open', composer: 135 }, true)).toast).toBe(147);
    expect((await gaps(1300, { classes: 'wide work-item-open maximized dictating', composer: 135 })).toast).toBe(147);
  });

  it('sits above the composer where the conversation is its own view, on a desktop and on a phone', async () => {
    expect(await gaps(1000, { classes: 'work-item-open', composer: 135 })).toMatchObject({ toast: 147, update: 147 });
    expect(await gaps(375, { classes: 'work-item-open', phone: true, composer: 90 }, true)).toMatchObject({ toast: 102, update: 102 });
  });

  it('sits above the phone\'s bottom bar, and 12 px above the bottom once the bar and the composer hide', async () => {
    expect(await gaps(375, { classes: '', phone: true, phoneBar: 60, composer: 0 }, true)).toMatchObject({ toast: 72, update: 72 });
    expect(await gaps(320, { classes: 'work-item-open', phone: true, phoneBar: 0, composer: 0 }, true)).toMatchObject({ toast: 12, update: 12 });
  });

  it('sits above the hold-to-talk zone while it shows, on a wide page too', async () => {
    for (const [width, bottom, mobile] of [[1600, { classes: 'wide work-item-open hold-talk-on', composer: 135 }, false], [375, { classes: 'work-item-open off-conversation hold-talk-on', phone: true, composer: 0 }, true]] as const) {
      const { toast, holdZone } = await gaps(width, bottom, mobile);

      expect(holdZone).toBeGreaterThan(0);
      expect(toast).toBe(holdZone + 12);
    }
  });

  it('sits above the console\'s keys and Settings\' Save bar', async () => {
    expect((await gaps(1600, { classes: 'wide work-item-open', consoleKeys: 100 })).toast).toBe(112);
    expect((await gaps(1600, { classes: 'wide settings-open', settingsBar: 81 })).toast).toBe(93);
    // On a phone the bar sits on the bottom bar.
    expect((await gaps(375, { classes: 'settings-open', phone: true, phoneBar: 60, settingsBar: 81 }, true)).toast).toBe(153);
  });

  it('sits 8 px above Update ready', async () => {
    expect((await gaps(1600, { classes: 'wide work-item-open', composer: 135, updateTop: 200 })).toast).toBe(208);
  });
});
