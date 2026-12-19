// @vitest-environment node
// How the page sizes a picture, laid out by a real browser with the page's own stylesheets: a reply's thumbnail, a picture in a Markdown
// document, and a picture in the Changes pane's file view. None draws a picture past its own size, past its box, or out of its shape.
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { BROWSER_HOOK_MS, launchChromium } from './chromium.js';

/** Each picture's size: its own, as `natural`, and as drawn; and the size of the box it is drawn in. */
interface Drawn {
  readonly name: string;
  readonly natural: { width: number; height: number };
  readonly drawn: { width: number; height: number; left: number; top: number };
  readonly box: { width: number; height: number; left: number; top: number };
}

// Pictures of a small badge, a dialog, a wide toolbar and a tall phone screen, made in the page so the test reads no files.
const PICTURES = { badge: [140, 56], dialog: [1200, 900], wide: [2400, 600], tall: [390, 844] } as const;
type Name = keyof typeof PICTURES;

const img = (name: Name, attributes = ''): string => `<img data-name="${name}" alt="${name}"${attributes}>`;
const thumb = (name: Name): string => `<span class="picture thumb">${img(name, ' data-action="picture" role="button" tabindex="0"')}</span>`;

const BODY = `
<div class="main" data-case="reply" style="height: auto"><ul style="list-style: none; margin: 0; padding: 0"><li class="reply"><div class="body">
  <p class="pictures">${(Object.keys(PICTURES) as Name[]).map(thumb).join(' ')}</p>
</div></li></ul></div>
<div class="artifact-view file-viewer" data-case="markdown" style="height: 1200px"><div class="file-body" data-mode="markdown"><div class="artifact-doc md-doc body">
  <p><span class="picture">${img('badge')}</span></p>
  <p><span class="picture">${img('dialog', ' width="1200" height="900"')}</span></p>
</div></div></div>
${(['badge', 'dialog', 'tall'] as const).map((name) => `<div data-case="changes" style="position: relative; height: 600px"><div class="file-overlay"><div class="file-page">${img(name, ' class="media"')}</div></div></div>`).join('\n')}`;

const SCRIPT = `
const pictures = ${JSON.stringify(PICTURES)};
for (const picture of document.querySelectorAll('img[data-name]')) {
  const [width, height] = pictures[picture.dataset.name];
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  canvas.getContext('2d').fillRect(0, 0, width, height);
  picture.src = canvas.toDataURL();
}`;

let browser: Browser;
let html: string;

beforeAll(async () => {
  const css = ['theme.css', 'page.css'].map((name) => PAGE_ASSETS[name]!.body).join('\n');

  html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body { margin: 0; }</style><style>${css}</style></head><body>${BODY}<script>${SCRIPT}</script></body></html>`;
  browser = await launchChromium('picture size check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

/** Every picture of `kind` as a page `width` px wide draws it, once all have loaded. */
async function drawn(width: number): Promise<(kind: string) => Drawn[]> {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page: Page = await context.newPage();

  await page.setContent(html);
  await page.waitForFunction(() => [...document.images].every((one) => one.complete && one.naturalWidth > 0));
  const all = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLImageElement>('img[data-name]')].map((one) => {
      const rect = one.getBoundingClientRect();
      // The box a picture keeps to: a thumbnail's tile, a document's column, or the file view's page.
      const holder = one.closest('.picture.thumb, .artifact-doc, .file-page')!;
      const style = getComputedStyle(holder);
      const outer = holder.getBoundingClientRect();
      // The box's content: inside its border and padding.
      const inset = (side: string) => parseFloat(style.getPropertyValue(`border-${side}-width`)) + parseFloat(style.getPropertyValue(`padding-${side}`));

      return {
        kind: one.closest<HTMLElement>('[data-case]')!.dataset['case']!,
        name: one.dataset['name']!,
        natural: { width: one.naturalWidth, height: one.naturalHeight },
        drawn: { width: rect.width, height: rect.height, left: rect.left, top: rect.top },
        box: { width: outer.width - inset('left') - inset('right'), height: outer.height - inset('top') - inset('bottom'), left: outer.left + inset('left'), top: outer.top + inset('top') },
      };
    }),
  );

  await context.close();
  return (kind) => all.filter((one) => one.kind === kind);
}

/** The drawn picture is no larger than its own size or its box, and keeps its shape to within a pixel's rounding. */
function fits({ name, natural, drawn: size, box }: Drawn): void {
  expect(size.width, name).toBeLessThanOrEqual(natural.width + 0.5);
  expect(size.height, name).toBeLessThanOrEqual(natural.height + 0.5);
  expect(size.width, name).toBeLessThanOrEqual(box.width + 0.5);
  expect(size.height, name).toBeLessThanOrEqual(box.height + 0.5);
  expect(Math.abs(size.width / size.height - natural.width / natural.height), name).toBeLessThan(1.5 / Math.min(size.width, size.height));
}

/** The picture spans its box's width, or its height less `margin` all told. */
const fills = ({ drawn: size, box }: Drawn, margin = 0): boolean => box.width - size.width < 1 || box.height - size.height < margin + 1;

describe('picture sizes in a real browser', () => {
  for (const width of [390, 1100]) {
    it(`draws a reply's thumbnails no larger than each picture or its tile, in their own shape, ${width} px wide`, async () => {
      const thumbs = (await drawn(width))('reply');

      expect(thumbs.map((one) => one.name)).toEqual(['badge', 'dialog', 'wide', 'tall']);
      for (const one of thumbs) fits(one);
      // The badge is smaller than its tile, so it keeps its own size; the others are larger, so each fills its tile one way.
      expect(thumbs[0]!.drawn).toMatchObject({ width: 140, height: 56 });
      expect(thumbs.slice(1).every((one) => fills(one))).toBe(true);
      // Each tile is 160 px tall, 104 px in a conversation under 600 px wide, and holds its picture centered.
      for (const one of thumbs) {
        expect(Math.round(one.box.height + 2), one.name).toBe(width < 600 ? 104 : 160);
        expect(Math.abs(one.drawn.left - one.box.left - (one.box.width - one.drawn.width) / 2), one.name).toBeLessThan(1);
        expect(Math.abs(one.drawn.top - one.box.top - (one.box.height - one.drawn.height) / 2), one.name).toBeLessThan(1);
      }
    });

    it(`draws a Markdown document's pictures at their own size up to the column's width, a sized one in its own shape, ${width} px wide`, async () => {
      const [badge, dialog] = (await drawn(width))('markdown');

      expect(badge!.drawn).toMatchObject({ width: 140, height: 56 });
      fits({ ...dialog!, box: { ...dialog!.box, height: Infinity } });
      expect(dialog!.drawn.width).toBeCloseTo(Math.min(dialog!.box.width, 1200), 0);
    });

    it(`draws the Changes pane's picture centered, no larger than its own size or the pane, in its own shape, ${width} px wide`, async () => {
      const [badge, dialog, tall] = (await drawn(width))('changes');

      for (const one of [badge!, dialog!, tall!]) {
        fits(one);
        expect(Math.abs(one.drawn.left - one.box.left - (one.box.width - one.drawn.width) / 2), one.name).toBeLessThan(1);
        expect(Math.abs(one.drawn.top - one.box.top - (one.box.height - one.drawn.height) / 2), one.name).toBeLessThan(1);
      }

      expect(badge!.drawn).toMatchObject({ width: 140, height: 56 });
      // A picture larger than the pane shrinks to fit it one way, keeping a 16 px margin above and below.
      for (const one of [dialog!, tall!]) {
        expect(fills(one, 32), one.name).toBe(true);
        expect(one.drawn.top - one.box.top, one.name).toBeGreaterThanOrEqual(15.5);
      }
    });
  }
});
