import { describe, expect, it } from 'vitest';
import { PipeLog } from '../pipeLog.js';

const text = (value: string): Buffer => Buffer.from(value, 'utf8');
const seqs = (log: PipeLog, after: number | null = null): number[] => log.replay(after).lines.map((line) => line.seq);

describe('PipeLog', () => {
  it('numbers lines from 1 across chunks, keeping empty lines and carriage returns as written', () => {
    const log = new PipeLog(1000, 2000);

    expect(log.push(text('{"a":1}\n{"b"'))).toEqual([{ seq: 1, data: '{"a":1}' }]);
    expect(log.push(text(':2}\r\n\nlast'))).toEqual([
      { seq: 2, data: '{"b":2}\r' },
      { seq: 3, data: '' },
    ]);
    expect(log.end()).toEqual({ seq: 4, data: 'last' });
    expect(log.end()).toBeNull();
    expect(log.last).toBe(4);
  });

  it('decodes a character whose bytes arrive in two chunks', () => {
    const log = new PipeLog(1000, 2000);
    const bytes = text('é€\n');

    log.push(bytes.subarray(0, 1));
    log.push(bytes.subarray(1, 4));

    expect(log.push(bytes.subarray(4))).toEqual([{ seq: 1, data: 'é€' }]);
  });

  it('replays the lines after a seq, or after the floor for null', () => {
    const log = new PipeLog(1000, 2000);

    log.push(text('a\nb\nc\n'));

    expect(log.replay(null)).toEqual({ gap: null, lines: [{ seq: 1, data: 'a' }, { seq: 2, data: 'b' }, { seq: 3, data: 'c' }] });
    expect(seqs(log, 2)).toEqual([3]);
    expect(seqs(log, 3)).toEqual([]);

    log.ack(1);

    // A restarted reader that knows no seq gets what it has not acked; one that names a seq gets what is kept after it.
    expect(seqs(log)).toEqual([2, 3]);
    expect(seqs(log, 0)).toEqual([1, 2, 3]);
  });

  it('keeps every line above the floor past the keep budget, with no client reading them', () => {
    const log = new PipeLog(4, 1000);

    log.push(text('aaa\nbbb\nccc\n'));

    expect(seqs(log)).toEqual([1, 2, 3]);
    // Each line counts its newline.
    expect(log.bytes).toBe(12);
  });

  it('drops lines at or below the floor, oldest first, once the kept lines pass the keep budget', () => {
    const log = new PipeLog(8, 1000);

    log.push(text('aaa\nbbb\nccc\nddd\n'));

    expect(log.ack(2)).toBeNull();
    // Lines 1 and 2 are at or below the floor; 3 and 4 hold 8 bytes, within the budget once 1 and 2 are gone.
    expect(seqs(log, 0)).toEqual([3, 4]);
    expect(log.replay(0).gap).toBeNull();
  });

  it('keeps lines below the floor while all kept lines fit the keep budget', () => {
    const log = new PipeLog(100, 1000);

    log.push(text('aaa\nbbb\n'));
    log.ack(2);

    expect(seqs(log, 0)).toEqual([1, 2]);
  });

  it('never moves the floor backwards and refuses an ack past the last line', () => {
    const log = new PipeLog(100, 1000);

    log.push(text('a\nb\nc\n'));
    log.ack(2);

    expect(log.ack(1)).toBeNull();
    expect(log.floor).toBe(2);
    expect(log.ack(4)).toBe('Line 4 has not been written; the last line is 3.');
    expect(log.floor).toBe(2);
  });

  it('drops lines above the floor only past the cap, and reports the gap to a replay from before it', () => {
    const log = new PipeLog(2, 10);

    log.push(text('aaa\nbbb\nccc\n'));

    // 12 bytes pass the cap of 10, so line 1 goes although no ack passed it.
    expect(seqs(log)).toEqual([2, 3]);
    expect(log.replay(null).gap).toBe(2);
    expect(log.replay(0).gap).toBe(2);
    // A reader that already had line 1 missed nothing.
    expect(log.replay(1)).toEqual({ gap: null, lines: [{ seq: 2, data: 'bbb' }, { seq: 3, data: 'ccc' }] });
  });

  it('reports no gap for a line the cap dropped once the floor has passed it', () => {
    const log = new PipeLog(2, 10);

    log.push(text('aaa\nbbb\nccc\n'));
    log.ack(2);

    expect(log.replay(null)).toEqual({ gap: null, lines: [{ seq: 3, data: 'ccc' }] });
    // A reader from before the floor still learns that line 1 is gone, but not lines it acked.
    expect(log.replay(0).gap).toBeNull();
  });

  it('numbers a complete line longer than the cap as lost and keeps the lines around it', () => {
    const log = new PipeLog(1000, 8);

    expect(log.push(text('ab\nthis line is too long\ncd\n'))).toEqual([
      { seq: 1, data: 'ab' },
      { seq: 2, lost: true },
      { seq: 3, data: 'cd' },
    ]);
    expect(log.replay(null)).toEqual({ gap: null, lines: [{ seq: 1, data: 'ab' }, { seq: 2, lost: true }, { seq: 3, data: 'cd' }] });
    expect(log.bytes).toBe(6);
  });

  it('replays no gap for a lost line the floor has passed', () => {
    const log = new PipeLog(1000, 8);

    log.push(text('this line is too long\nab\n'));
    log.ack(1);

    expect(log.replay(0)).toEqual({ gap: null, lines: [{ seq: 2, data: 'ab' }] });
  });

  it('keeps a final unterminated line exactly at the cap, and counts the newline of a terminated one', () => {
    const log = new PipeLog(1000, 4);

    log.push(text('abcd'));
    expect(log.end()).toEqual({ seq: 1, data: 'abcd' });
    expect(log.push(text('wxyz\n'))).toEqual([{ seq: 2, lost: true }]);
  });

  it('stops holding an unterminated line once it passes the cap', () => {
    const log = new PipeLog(1000, 64);

    for (let index = 0; index < 1000; index++) {
      log.push(text('x'.repeat(50)));
    }

    expect(log.bytes).toBe(0);
    expect(log.push(text('end\nnext\n'))).toEqual([
      { seq: 1, lost: true },
      { seq: 2, data: 'next' },
    ]);
    log.push(text('x'.repeat(100)));
    expect(log.end()).toEqual({ seq: 3, lost: true });
  });

  it('frees the dropped lines of a long run', () => {
    const log = new PipeLog(12, 100);

    for (let index = 0; index < 5000; index++) {
      log.push(text('xx\n'));
      log.ack(log.last);
    }

    expect(log.last).toBe(5000);
    expect(log.bytes).toBeLessThanOrEqual(12);
    expect(seqs(log, 0).at(-1)).toBe(5000);
  });
});
