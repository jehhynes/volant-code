// @vitest-environment node
// How wide the conversation's timeline and composer are, laid out by a real browser with the page's own stylesheets: the width kept on the
// conversation's sash applies only while the sash shows, beside the History and Artifacts column (#root.wide).
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { BROWSER_HOOK_MS, launchChromium } from '../../test/chromium.js';

let browser: Browser;
let css: string;

beforeAll(async () => {
  css = ['theme.css', 'page.css'].map((name) => PAGE_ASSETS[name]!.body).join('\n');
  browser = await launchChromium('conversation width check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

/** The widths of the conversation's pane, timeline and composer on a page `width` px wide, with `chat` px kept on the sash and #root's `classes`. */
async function widths(width: number, chat: number, classes: string): Promise<{ main: number; timeline: number; composer: number }> {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();

  await page.setContent(`<!doctype html><html lang="en"><head><style>html, body { height: 100%; margin: 0; } #root { display: flex; height: 100%; } .main { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; }</style><style>${css}</style></head>
    <body><div id="root" class="${classes}" style="--chat-width: ${chat}px"><nav class="icon-strip"></nav>
      <main class="main"><div id="panel"><ol class="timeline"><li>A reply</li></ol></div><div id="composer"><div class="composer"></div></div></main>
      <aside id="detail" class="detail"></aside></div></body></html>`);

  const measured = await page.evaluate(() => {
    const width = (selector: string) => Math.round(document.querySelector(selector)!.getBoundingClientRect().width);

    return { main: width('.main'), timeline: width('.timeline'), composer: width('#composer') };
  });

  await context.close();
  return measured;
}

describe('the conversation\'s width', () => {
  it('is the width kept on the sash beside the column', async () => {
    const { main, timeline, composer } = await widths(1400, 600, 'wide work-item-open');

    // This page's pane and composer have no padding, so the timeline, as wide as the composer's box, takes the width too.
    expect([main, timeline, composer]).toEqual([600, 600, 600]);
  });

  it('takes the pane without the column, as on a tablet in portrait, whatever width the sash kept', async () => {
    const { main, timeline, composer } = await widths(912, 600, 'drawers work-item-open');

    // This page's pane has no padding, so the timeline, its width not held below the pane's, takes all of it.
    expect(main).toBeGreaterThan(600);
    expect([timeline, composer]).toEqual([main, main]);
  });

  it('sets the pane beside the column on the launch stage too, whose contents stay at most 680 px', async () => {
    const wide = await widths(1700, 900, 'wide work-item-open launch-open');

    expect([wide.main, wide.composer]).toEqual([900, 680]);
    expect((await widths(1400, 500, 'wide work-item-open launch-open')).main).toBe(500);
  });

  it('stays at most 940 px without the column on a wider page', async () => {
    expect((await widths(1300, 1200, 'drawers work-item-open')).composer).toBe(940);
  });
});
