// @vitest-environment node
// The picture viewer's gestures in a real browser, with the page's own stylesheets (fixtures/lightboxPage.ts): touch, a trackpad pinch and the
// mouse as Chromium delivers them through its DevTools protocol, so the browser decides what reaches the page and what it zooms itself. jsdom
// lays nothing out and makes no gestures, so this is where a pinch is shown to zoom the picture and not the page.
import { join } from 'node:path';
import esbuild from 'esbuild';
import type { Browser, CDPSession, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { BROWSER_HOOK_MS, launchChromium } from '../../test/chromium.js';

let browser: Browser;
let html: string;

beforeAll(async () => {
  const script = (
    await esbuild.build({
      entryPoints: [join(import.meta.dirname, 'fixtures/lightboxPage.ts')],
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

  html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>html, body { height: 100%; margin: 0; overflow: hidden; }</style><style>${css}</style></head><body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`;
  browser = await launchChromium('picture viewer gesture check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

interface Viewer {
  page: Page;
  cdp: CDPSession;
  /** The shown picture's box on the screen, the stage's, the count and the page's own zoom. */
  shown(): Promise<{ picture: { x: number; y: number; width: number; height: number }; stage: { x: number; y: number; width: number; height: number }; count: string; pageScale: number; open: boolean }>;
  /** Two fingers on the stage's center row, `from` px apart, moved to `to` px apart in steps, and lifted. */
  pinch(from: number, to: number): Promise<void>;
  /** One finger from the stage's center by `dx`, `dy`, in steps, and lifted. */
  drag(dx: number, dy: number): Promise<void>;
  /** A finger's double tap at the stage's center. */
  doubleTap(): Promise<void>;
}

/** Waits for the next frame and then for the picture's easing into place, if any, to end. */
const settled = async (page: Page): Promise<void> => {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));
  await page.waitForFunction(() => document.getAnimations().length === 0);
};

/** The viewer open on a touch screen `width` by `height`, in the phone's layout with `phone`. */
async function open(width: number, height: number, phone: boolean): Promise<Viewer> {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: phone });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://localhost/page/');
  await page.evaluate((isPhone) => {
    document.documentElement.classList.toggle('phone', isPhone);
    (window as unknown as { openViewer: () => void }).openViewer();
  }, phone);
  await page.waitForFunction(() => {
    const img = document.querySelector<HTMLImageElement>('.lightbox-slide:not([aria-hidden]) img');

    return img !== null && img.complete && img.naturalWidth > 0;
  });

  const shown: Viewer['shown'] = () =>
    page.evaluate(() => {
      const box = (element: Element) => {
        const rect = element.getBoundingClientRect();

        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      const lightbox = document.querySelector('.lightbox');

      const none = { x: 0, y: 0, width: 0, height: 0 };
      const picture = document.querySelector('.lightbox-slide:not([aria-hidden]) img');
      const stage = document.querySelector('.lightbox-stage');

      return {
        picture: picture === null ? none : box(picture),
        stage: stage === null ? none : box(stage),
        count: document.querySelector('.lightbox-count')?.textContent ?? '',
        pageScale: visualViewport!.scale,
        open: lightbox !== null,
      };
    });
  const center = async () => {
    const { stage } = await shown();

    return { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
  };
  // Each step waits for a frame, as a finger's moves come one a frame.
  const frame = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Array<{ x: number; y: number; id: number }>) => {
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    await frame();
  };

  return {
    page,
    cdp,
    shown,
    pinch: async (from, to) => {
      const at = await center();
      const fingers = (gap: number) => [{ x: at.x - gap / 2, y: at.y, id: 1 }, { x: at.x + gap / 2, y: at.y, id: 2 }];

      await touch('touchStart', fingers(from));
      for (let part = 1; part <= 8; part++) await touch('touchMove', fingers(from + ((to - from) * part) / 8));
      await touch('touchEnd', []);
      await settled(page);
    },
    drag: async (dx, dy) => {
      const at = await center();

      await touch('touchStart', [{ ...at, id: 1 }]);
      for (let part = 1; part <= 8; part++) await touch('touchMove', [{ x: at.x + (dx * part) / 8, y: at.y + (dy * part) / 8, id: 1 }]);
      await touch('touchEnd', []);
      await settled(page);
    },
    doubleTap: async () => {
      const at = await center();
      // The page times a double tap by its events' own times, so each touch carries one, 100 ms apart, however slow its round trip.
      const start = Date.now() / 1000;
      const finger = [{ ...at, id: 1 }];

      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: finger, timestamp: start });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: start + 0.02 });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: finger, timestamp: start + 0.1 });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: start + 0.12 });
      await settled(page);
    },
  };
}

describe('the picture viewer in a real browser', () => {
  for (const [name, width, height, phone] of [
    ["a phone's", 390, 844, true],
    ["a Surface's", 1368, 912, false],
  ] as const) {
    it(`zooms the picture by a pinch, not the page, and springs back from a pinch below fit, on ${name} touch screen`, async () => {
      const viewer = await open(width, height, phone);
      const fit = (await viewer.shown()).picture;

      await viewer.pinch(100, 250);
      const zoomedIn = await viewer.shown();

      expect(zoomedIn.pageScale).toBe(1);
      expect(zoomedIn.picture.width / fit.width).toBeCloseTo(2.5, 0);
      // The picture keeps its shape and stays over the stage.
      expect(zoomedIn.picture.width / zoomedIn.picture.height).toBeCloseTo(fit.width / fit.height, 2);

      await viewer.pinch(300, 30);
      const back = await viewer.shown();

      expect(back.pageScale).toBe(1);
      expect(back.open).toBe(true);
      expect(back.picture).toEqual(fit);
      await viewer.page.context().close();
    });

    it(`zooms at a double tap and back at the next, and pans a zoomed picture by a drag without stepping or closing, on ${name} touch screen`, async () => {
      const viewer = await open(width, height, phone);
      const fit = (await viewer.shown()).picture;

      await viewer.doubleTap();
      const zoomedIn = await viewer.shown();

      expect(zoomedIn.picture.width).toBeGreaterThan(fit.width * 1.9);
      expect(zoomedIn.pageScale).toBe(1);

      // A drag left and down, as a swipe to the next picture and a pull to close would go at fit.
      await viewer.drag(-120, 150);
      const panned = await viewer.shown();

      expect(panned.open).toBe(true);
      expect(panned.count).toBe('1 of 3');
      expect(panned.picture.x).toBeLessThan(zoomedIn.picture.x - 100);
      // The picture's edges never come inside the stage on an axis where it is larger.
      expect(panned.picture.x).toBeLessThanOrEqual(panned.stage.x + 0.5);
      expect(panned.picture.x + panned.picture.width).toBeGreaterThanOrEqual(panned.stage.x + panned.stage.width - 0.5);

      await viewer.doubleTap();
      expect((await viewer.shown()).picture).toEqual(fit);
      await viewer.page.context().close();
    });
  }

  it("steps by a swipe and closes by a pull at fit, on a phone's touch screen", async () => {
    const viewer = await open(390, 844, true);

    await viewer.drag(-150, 0);
    expect((await viewer.shown()).count).toBe('2 of 3');
    await viewer.drag(0, 200);
    expect((await viewer.shown()).open).toBe(false);
    await viewer.page.context().close();
  });

  it('zooms the picture, not the page, by a trackpad pinch and by Ctrl+wheel, and pans a zoomed one by the wheel, with a mouse', async () => {
    const viewer = await open(1368, 912, false);
    const fit = (await viewer.shown()).picture;
    const at = { x: fit.x + fit.width / 2, y: fit.y + fit.height / 2 };

    // A trackpad pinch reaches the page as wheels with Ctrl held.
    await viewer.cdp.send('Input.synthesizePinchGesture', { x: at.x, y: at.y, scaleFactor: 2, gestureSourceType: 'mouse' });
    await settled(viewer.page);
    const pinched = await viewer.shown();

    expect(pinched.pageScale).toBe(1);
    expect(pinched.picture.width / fit.width).toBeCloseTo(2, 0);

    await viewer.page.keyboard.press('0');
    await viewer.page.mouse.move(at.x, at.y);
    await viewer.page.keyboard.down('Control');
    await viewer.page.mouse.wheel(0, -300);
    await viewer.page.keyboard.up('Control');
    await settled(viewer.page);
    const wheeled = await viewer.shown();

    // One notch, held to a step of e^0.5.
    expect(wheeled.picture.width / fit.width).toBeCloseTo(Math.exp(0.5), 1);
    await viewer.page.mouse.wheel(0, 200);
    await settled(viewer.page);
    expect((await viewer.shown()).picture.y).toBeLessThan(wheeled.picture.y - 150);

    // A mouse's double click returns to fit; a drag pans a zoomed picture.
    await viewer.page.mouse.dblclick(at.x, at.y);
    await settled(viewer.page);
    expect((await viewer.shown()).picture).toEqual(fit);
    await viewer.page.mouse.dblclick(at.x, at.y);
    await settled(viewer.page);
    const clicked = await viewer.shown();

    await viewer.page.mouse.move(at.x, at.y);
    await viewer.page.mouse.down();
    await viewer.page.mouse.move(at.x + 200, at.y, { steps: 8 });
    await viewer.page.mouse.up();
    await settled(viewer.page);
    const dragged = await viewer.shown();

    expect(dragged.open).toBe(true);
    expect(dragged.picture.x).toBeGreaterThan(clicked.picture.x + 150);
    await viewer.page.context().close();
  });
});
