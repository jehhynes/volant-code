import { describe, expect, it } from 'vitest';
import { NotWritten, writeSteps } from '../sessionWrites.js';
import type { StagedScreen } from '../sessionWrites.js';

/**
 * A staged write over a fake screen: each step types one letter, which a write takes only at the screen's current revision, and takes once the
 * screen shows it. The test can make a step not take, a key be typed in the terminal after a write, the screen change or go unreadable after a
 * write, the check refuse after a write, a step's check throw, or the screen show another prompt.
 */
async function staged(options: { stall?: number; typedAfter?: number; changedAfter?: number; unreadableAfter?: number; refusedAfter?: number; throwsAt?: number; prompt?: string } = {}) {
  const written: string[] = [];
  let rows = 'dialog';
  let rev = 0;
  let keyAt: number | null = null;
  let unreadable = false;
  let refused = false;
  let now = 10_000;
  const steps = ['a', 'b', 'c'].map((data, index) => ({
    data,
    took: (shown: readonly string[]) => {
      if (index === options.throwsAt) throw new Error('unreadable dialog');
      return index === options.stall ? false : shown.join('').endsWith(data);
    },
  }));
  const outcome = await writeSteps((screen: StagedScreen & { prompt: string }) => screen.prompt === 'P', steps, {
    read: async () => (unreadable ? null : { rows: [rows], rev, keyAt, prompt: options.prompt ?? 'P' }),
    write: async (data, ifRev) => {
      // Another dialog replaced this one after the last step was seen to take.
      if (options.changedAfter === written.length) rev += 10;
      if (ifRev !== rev) throw new NotWritten('refused');
      written.push(data);
      rows += data;
      rev++;
      if (options.typedAfter === written.length) keyAt = now;
      if (options.unreadableAfter === written.length) unreadable = true;
      if (options.refusedAfter === written.length) refused = true;
      return { rev };
    },
    check: () => (refused ? 'The page shows another conversation now.' : null),
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  });

  return { outcome, written };
}

describe('a staged terminal write (design §6.2)', () => {
  it('writes every step, each on the screen where the one before was seen to take, and confirms it', async () => {
    expect(await staged()).toEqual({ outcome: 'confirmed', written: ['a', 'b', 'c'] });
  });

  it.each([
    ['a step does not take', { stall: 1 }, ['a', 'b']],
    ['a key is typed in the terminal', { typedAfter: 1 }, ['a']],
    ['the screen changes before the next key', { changedAfter: 2 }, ['a', 'b']],
    ['the screen cannot be read', { unreadableAfter: 1 }, ['a']],
    ['the check refuses', { refusedAfter: 2 }, ['a', 'b']],
    ["a step's check fails", { throwsAt: 0 }, ['a']],
  ])('stops for good once %s, and reports it partial', async (_case, options, written) => {
    expect(await staged(options)).toEqual({ outcome: 'partial', written });
  });

  it('writes nothing to a screen showing another prompt, and reports none', async () => {
    expect(await staged({ prompt: 'Q' })).toEqual({ outcome: 'none', written: [] });
  });
});
