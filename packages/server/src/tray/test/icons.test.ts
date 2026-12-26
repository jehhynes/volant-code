import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TRAY_ICOS, TRAY_PNGS, TRAY_TEMPLATES } from '../icons.js';

const file = (name: string): Buffer => readFileSync(new URL(`../../../../../assets/brand/tray/${name}`, import.meta.url));

describe('tray icons', () => {
  it('carries the .ico, .png and template .png files assets/brand/tray.mjs drew', () => {
    for (const [state, base64] of Object.entries(TRAY_ICOS)) {
      expect(Buffer.from(base64, 'base64')).toEqual(file(`${state}.ico`));
    }

    for (const [state, base64] of Object.entries(TRAY_PNGS)) {
      const png = Buffer.from(base64, 'base64');

      expect(png).toEqual(file(`${state}.png`));
      // The IHDR chunk's width and height.
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([32, 32]);
    }

    for (const [state, base64] of Object.entries(TRAY_TEMPLATES)) {
      const png = Buffer.from(base64, 'base64');

      expect(png).toEqual(file(`${state}-template.png`));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([36, 36]);
    }
  });
});
