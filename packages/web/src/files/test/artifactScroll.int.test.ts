// @vitest-environment node
// HTML artifacts as the server sends them (`ARTIFACT_PAGE_END`), wheeled in a real browser in the sandboxed frame their tab shows them in: one
// that copies the page's own stylesheet, whose scroll lock would hold it, and ones that scroll by themselves.
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ARTIFACT_PAGE_END } from '@volant/shared/routes/fileRoutes';
import { PAGE_ASSETS } from '@volant/web';
import { BROWSER_HOOK_MS, launchChromium } from '../../test/chromium.js';

let browser: Browser;

beforeAll(async () => {
  browser = await launchChromium('Artifact scroll check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

/**
 * Wheels 700 px over the page `html` in the frame: how far its document, its body and its `#own` scrolled, and where its `#sticky` is, once they
 * scrolled that far together or, for a page `held` still, once the wheel reached it and nothing moved for a while.
 */
async function wheel(html: string, held = false) {
  const page = await browser.newPage({ viewport: { width: 600, height: 400 } });

  try {
    await page.route('http://localhost/**', (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: route.request().url().endsWith('/artifact') ? html : '<body style="margin:0"><iframe sandbox="allow-scripts" src="/artifact" style="border:0;width:600px;height:400px"></iframe>' }),
    );
    await page.goto('http://localhost/');

    const frame = page.frames()[1]!;

    await frame.evaluate(() => {
      document.addEventListener('mousemove', () => (document.documentElement.dataset['reached'] = ''));
      document.addEventListener('wheel', () => (document.documentElement.dataset['wheeled'] = ''), { passive: true });
    });

    // Just after it loads, input over the frame can still go to the page around it, and a wheel sent then is lost.
    for (let y = 200; !(await frame.evaluate(() => 'reached' in document.documentElement.dataset)); y = y === 200 ? 201 : 200) {
      await page.mouse.move(300, y);
    }

    await page.mouse.wheel(0, 700);
    await frame.waitForSelector('html[data-wheeled]');

    if (held) {
      await page.waitForTimeout(300);
    } else {
      await frame.waitForFunction(() => document.documentElement.scrollTop + document.body.scrollTop + (document.querySelector('#own')?.scrollTop ?? 0) === 700);
    }

    return await frame.evaluate(() => ({ page: document.documentElement.scrollTop, body: document.body.scrollTop, own: document.querySelector('#own')?.scrollTop ?? 0, sticky: document.querySelector('#sticky')?.getBoundingClientRect().top ?? null }));
  } finally {
    await page.close();
  }
}

const TALL = '<div style="height:3000px"></div>';
const page = (css: string, body = TALL) => `<!doctype html><style>${css}</style>${body}`;

it('scrolls a page that copies the app\'s stylesheet, its scroll lock left in place or undone in part, which it does not as written', async () => {
  const app = PAGE_ASSETS['page.css']!.body as string;

  for (const css of [app, `${app} html, body { height: auto; overflow: auto; }`, `${app} html { height: auto; overflow: auto; overscroll-behavior: auto; }`]) {
    expect(await wheel(page(css), true)).toMatchObject({ page: 0, body: 0 });
    expect(await wheel(page(css) + ARTIFACT_PAGE_END)).toMatchObject({ page: 700 });
  }
});

it('scrolls from over a box that keeps the wheel to itself with nothing to scroll', async () => {
  expect(await wheel(page('', '<div style="height:3000px;overflow:auto;overscroll-behavior:contain"></div>') + ARTIFACT_PAGE_END)).toMatchObject({ page: 700 });
});

it('leaves a page that scrolls by itself as it was, sticky headers in place', async () => {
  const sticky = `<div id="sticky" style="position:sticky;top:0;height:20px"></div>${TALL}`;
  const full = 'html, body { height: 100%; margin: 0; overflow: hidden; }';
  const pages = {
    ordinary: page('body { margin: 0; }', sticky),
    sideways: page('body { margin: 0; overflow-x: hidden; }', sticky),
    body: page('html { height: 100%; overflow: hidden; } body { height: 100%; margin: 0; overflow: auto; }', sticky),
    pane: page(full, `<div id="own" style="height:100%;overflow:auto">${sticky}</div>`),
  };

  for (const [name, html] of Object.entries(pages)) {
    const before = await wheel(html);

    expect(await wheel(html + ARTIFACT_PAGE_END), name).toEqual(before);
    expect([before.page + before.body + before.own, before.sticky], name).toEqual([700, 0]);
  }
});
