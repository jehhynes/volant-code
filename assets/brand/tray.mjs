// Draws the tray icon's five states from the tile with brace points and writes tray/<state>.ico and packages/server/src/tray/icons.ts, which
// carries them in the server bundle. Run: node assets/brand/tray.mjs. It needs Chrome, through playwright-core.
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { drawing, ico, render } from './generate.mjs';

const DIR = dirname(fileURLToPath(import.meta.url));
/** The frames of each .ico, for the notification area at 100% to 300% scaling. */
export const TRAY_SIZES = [16, 20, 24, 32, 40, 48];
const GREY = '#6B7280';

/** A badge at the bottom right, in 64 units, cut out of the tile by a ring so it reads on a light and a dark taskbar. */
const badge = (colour, glyph) => ({ colour, glyph });
const STATES = {
  running: { fill: 'url(#t)' },
  starting: { fill: 'url(#t)', opacity: 0.45, badge: badge(GREY, '<circle cx="42.5" cy="50" r="3" fill="#fff"/><circle cx="50" cy="50" r="3" fill="#fff"/><circle cx="57.5" cy="50" r="3" fill="#fff"/>') },
  update: { fill: 'url(#t)', badge: badge('#1F8A4C', '<path d="M50 39 L59 49 H53.5 V60 H46.5 V49 H41 Z" fill="#fff"/>') },
  stopped: { fill: GREY },
  error: { fill: GREY, badge: badge('#C72E0F', '<rect x="47.5" y="38" width="5" height="14" rx="2.5" fill="#fff"/><circle cx="50" cy="57.5" r="3" fill="#fff"/>') },
};

/** One state's drawing at n px: the tile, dimmed or grey as the state says, with its badge. */
export function trayDrawing(n, state) {
  const { fill, opacity, badge } = STATES[state];
  const tile = drawing(n, fill);
  const open = tile.indexOf('>') + 1;
  const inner = tile.slice(open, tile.lastIndexOf('</svg>')).replace(/<title>[^<]*<\/title>/, '');
  const defs = inner.startsWith('<defs>') ? inner.slice(0, inner.indexOf('</defs>') + 7) : '';
  const body = inner.slice(defs.length);
  const mask = badge === undefined ? '' : '<mask id="m"><rect width="64" height="64" fill="#fff"/><circle cx="50" cy="50" r="17" fill="#000"/></mask>';

  return `${tile.slice(0, open)}${defs}${mask}<g${badge === undefined ? '' : ' mask="url(#m)"'}${opacity === undefined ? '' : ` opacity="${opacity}"`}>${body}</g>${badge === undefined ? '' : `<circle cx="50" cy="50" r="14" fill="${badge.colour}"/>${badge.glyph}`}</svg>\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const browser = await chromium.launch({ channel: 'chrome' });
  const files = {};

  for (const state of Object.keys(STATES)) {
    const frames = [];

    for (const size of TRAY_SIZES) {
      frames.push({ size, png: await render(browser, trayDrawing(size, state), size) });
    }

    files[state] = ico(frames);
    writeFileSync(resolve(DIR, `tray/${state}.ico`), files[state]);
  }

  await browser.close();

  const lines = Object.entries(files).map(([state, bytes]) => `  ${state}: '${bytes.toString('base64')}',`);

  writeFileSync(
    resolve(DIR, '../../packages/server/src/tray/icons.ts'),
    `// Written by assets/brand/tray.mjs from assets/brand/tray/<state>.ico; run it again to change them.\nimport type { TrayIcon } from './state.js';\n\n/** Each tray icon state's .ico, in base64. */\nexport const TRAY_ICONS: Record<TrayIcon, string> = {\n${lines.join('\n')}\n};\n`,
  );
  console.log(`Wrote ${lines.length} tray icons.`);
}
