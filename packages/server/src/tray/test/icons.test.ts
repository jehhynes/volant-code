import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TRAY_ICONS } from '../icons.js';

describe('TRAY_ICONS', () => {
  it('carries the icon files assets/brand/tray.mjs drew', () => {
    for (const [state, base64] of Object.entries(TRAY_ICONS)) {
      expect(Buffer.from(base64, 'base64')).toEqual(readFileSync(new URL(`../../../../../assets/brand/tray/${state}.ico`, import.meta.url)));
    }
  });
});
