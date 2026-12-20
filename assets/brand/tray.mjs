// Draws the tray icon's five states from the tile with brace points and writes tray/<state>.ico, tray/<state>.png and
// packages/server/src/tray/icons.ts, which carries them in the server bundle. Run: node assets/brand/tray.mjs. It needs Chrome, through playwright-core.
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { drawing, ico, render } from './generate.mjs';

const DIR = dirname(fileURLToPath(import.meta.url));
/** The frames of each .ico, for the notification area at 100% to 300% scaling. */
export const TRAY_SIZES = [16, 20, 24, 32, 40, 48];
/** The PNG's size: twice the 16 px of GNOME's top bar icons. */
export const PNG_SIZE = 32;
const GRAY = '#6B7280';

/** A badge at the bottom right, in 64 units, cut out of the tile by a ring so it reads on a light and a dark taskbar. */
const badge = (color, glyph) => ({ color, glyph });
const STATES = {
  running: { fill: 'url(#t)' },
  starting: { fill: 'url(#t)', opacity: 0.45, badge: badge(GRAY, '<circle cx="42.5" cy="50" r="3" fill="#fff"/><circle cx="50" cy="50" r="3" fill="#fff"/><circle cx="57.5" cy="50" r="3" fill="#fff"/>') },
  update: { fill: 'url(#t)', badge: badge('#1F8A4C', '<path d="M50 39 L59 49 H53.5 V60 H46.5 V49 H41 Z" fill="#fff"/>') },
  stopped: { fill: GRAY },
  error: { fill: GRAY, badge: badge('#C72E0F', '<rect x="47.5" y="38" width="5" height="14" rx="2.5" fill="#fff"/><circle cx="50" cy="57.5" r="3" fill="#fff"/>') },
};

/** One state's drawing at n px: the tile, dimmed or gray as the state says, with its badge. */
export function trayDrawing(n, state) {
  const { fill, opacity, badge } = STATES[state];
  const tile = drawing(n, fill);
  const open = tile.indexOf('>') + 1;
  const inner = tile.slice(open, tile.lastIndexOf('</svg>')).replace(/<title>[^<]*<\/title>/, '');
  const defs = inner.startsWith('<defs>') ? inner.slice(0, inner.indexOf('</defs>') + 7) : '';
  const body = inner.slice(defs.length);
  const mask = badge === undefined ? '' : '<mask id="m"><rect width="64" height="64" fill="#fff"/><circle cx="50" cy="50" r="17" fill="#000"/></mask>';

  return `${tile.slice(0, open)}${defs}${mask}<g${badge === undefined ? '' : ' mask="url(#m)"'}${opacity === undefined ? '' : ` opacity="${opacity}"`}>${body}</g>${badge === undefined ? '' : `<circle cx="50" cy="50" r="14" fill="${badge.color}"/>${badge.glyph}`}</svg>\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const browser = await chromium.launch({ channel: 'chrome' });
  const icos = {};
  const pngs = {};

  for (const state of Object.keys(STATES)) {
    const frames = [];

    for (const size of TRAY_SIZES) {
      frames.push({ size, png: await render(browser, trayDrawing(size, state), size) });
    }

    icos[state] = ico(frames);
    pngs[state] = frames.find((frame) => frame.size === PNG_SIZE).png;
    writeFileSync(resolve(DIR, `tray/${state}.ico`), icos[state]);
    writeFileSync(resolve(DIR, `tray/${state}.png`), pngs[state]);
  }

  await browser.close();

  const map = (files) => Object.entries(files).map(([state, bytes]) => `  ${state}: '${bytes.toString('base64')}',`).join('\n');

  writeFileSync(
    resolve(DIR, '../../packages/server/src/tray/icons.ts'),
    `// Written by assets/brand/tray.mjs from assets/brand/tray/<state>.ico and .png; run it again to change them.\nimport type { TrayIcon } from './state.js';\n\n/** Each tray icon state's .ico, in base64, for the Windows host. */\nexport const TRAY_ICOS: Record<TrayIcon, string> = {\n${map(icos)}\n};\n\n/** Each tray icon state's ${PNG_SIZE} px PNG, in base64, for the Linux host. */\nexport const TRAY_PNGS: Record<TrayIcon, string> = {\n${map(pngs)}\n};\n`,
  );
  console.log(`Wrote ${Object.keys(icos).length} tray icons as .ico and .png.`);
}
