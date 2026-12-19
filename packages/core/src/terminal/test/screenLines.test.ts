import { describe, expect, it } from 'vitest';
import { bracketedPaste, KEPT_SNAPSHOT_CHARS, screenLines } from '../screenLines.js';

describe('screenLines', () => {
  it('reads the visible rows as drawn and with dim cells blanked', async () => {
    expect(await screenLines({ data: 'plain \u001b[2mdim\u001b[22m\r\nnext', cols: 20, rows: 2 })).toEqual({ drawn: ['plain dim', 'next'], undimmed: ['plain', 'next'] });
    expect(bracketedPaste('a\nb')).toBe('\u001b[200~a\nb\u001b[201~');
  });

  it('replays a screen read again unchanged once, sharing its frozen rows, and reads a changed or resized one anew', async () => {
    const screen = { data: 'polled\r\nscreen', cols: 20, rows: 2 };
    const first = await screenLines(screen);

    expect(await screenLines({ ...screen })).toBe(first);
    expect(Object.isFrozen(first.drawn)).toBe(true);
    expect(await screenLines({ ...screen, data: 'polled\r\nchanged' })).toEqual({ drawn: ['polled', 'changed'], undimmed: ['polled', 'changed'] });
    expect(await screenLines({ ...screen, cols: 21 })).not.toBe(first);

    // Two reads of one screen at once share one replay.
    const both = { data: 'read\r\ntwice', cols: 20, rows: 2 };
    const [one, two] = await Promise.all([screenLines(both), screenLines({ ...both })]);

    expect(one).toBe(two);
  });

  it('keeps no snapshot longer than KEPT_SNAPSHOT_CHARS', async () => {
    const large = { data: `${'x'.repeat(KEPT_SNAPSHOT_CHARS)}\r\nend`, cols: 20, rows: 2 };
    const first = await screenLines(large);

    expect(first.drawn.at(-1)).toBe('end');
    expect(await screenLines({ ...large })).not.toBe(first);
  });

  it('blanks a drawn cursor over dim text with it, and keeps one over typed text', async () => {
    expect((await screenLines({ data: '> \u001b[7mP\u001b[27m\u001b[2mress up\u001b[22m', cols: 20, rows: 1 })).undimmed).toEqual(['>']);
    expect((await screenLines({ data: '> ab\u001b[7mc\u001b[27md', cols: 20, rows: 1 })).undimmed).toEqual(['> abcd']);
    expect((await screenLines({ data: '> /eff\u001b[7mo\u001b[27m\u001b[2mrt\u001b[22m', cols: 20, rows: 1 })).undimmed).toEqual(['> /eff']);
  });

  it('reads a wide character once, keeps blank cells as spaces, and reads the rows after scrolled-off output', async () => {
    expect(await screenLines({ data: '\u4e2d\u001b[3Cx', cols: 10, rows: 1 })).toEqual({ drawn: ['\u4e2d   x'], undimmed: ['\u4e2d   x'] });
    expect((await screenLines({ data: 'one\r\ntwo\r\nthree', cols: 10, rows: 2 })).drawn).toEqual(['two', 'three']);
  });
});
