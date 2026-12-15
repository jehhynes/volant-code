import { describe, expect, it } from 'vitest';
import { bracketedPaste, screenLines } from '../screenLines.js';

describe('screenLines', () => {
  it('reads the visible rows as drawn and with dim cells blanked', async () => {
    expect(await screenLines({ data: 'plain \u001b[2mdim\u001b[22m\r\nnext', cols: 20, rows: 2 })).toEqual({ drawn: ['plain dim', 'next'], undimmed: ['plain', 'next'] });
    expect(bracketedPaste('a\nb')).toBe('\u001b[200~a\nb\u001b[201~');
  });

  it('reads a wide character once, keeps blank cells as spaces, and reads the rows after scrolled-off output', async () => {
    expect(await screenLines({ data: '\u4e2d\u001b[3Cx', cols: 10, rows: 1 })).toEqual({ drawn: ['\u4e2d   x'], undimmed: ['\u4e2d   x'] });
    expect((await screenLines({ data: 'one\r\ntwo\r\nthree', cols: 10, rows: 2 })).drawn).toEqual(['two', 'three']);
  });
});
