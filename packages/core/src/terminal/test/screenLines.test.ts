import { describe, expect, it } from 'vitest';
import { bracketedPaste, screenLines } from '../screenLines.js';

describe('screenLines', () => {
  it('reads the visible rows as drawn and with dim cells blanked', async () => {
    expect(await screenLines({ data: 'plain \u001b[2mdim\u001b[22m\r\nnext', cols: 20, rows: 2 })).toEqual({ drawn: ['plain dim', 'next'], undimmed: ['plain', 'next'] });
    expect(bracketedPaste('a\nb')).toBe('\u001b[200~a\nb\u001b[201~');
  });
});
