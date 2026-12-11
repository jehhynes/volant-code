import { afterEach, describe, expect, it, vi } from 'vitest';
import { RUNAWAY_LIMIT, runaways, soon } from '../soon.js';
import { NESTED_CHANGES_LIMIT, Store } from '../store.js';

/** Waits until the microtasks queued so far, and those they queue, have run. */
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

describe('the guard against loops', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs a microtask, and a chain of them, each queued by the one before, up to the limit', async () => {
    const ran: number[] = [];
    const chain = (left: number): void => {
      ran.push(left);

      if (left > 1) {
        soon(() => chain(left - 1));
      }
    };

    soon(() => chain(RUNAWAY_LIMIT));
    await settled();
    expect(ran).toHaveLength(RUNAWAY_LIMIT);
    expect(runaways).toEqual([]);
  });

  it('stops a microtask that queues itself without end, says so, and lets the page take its next task', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let ran = 0;
    const again = (): void => {
      ran++;
      soon(again, 'The look');
    };

    soon(again);
    await settled();
    expect(ran).toBe(RUNAWAY_LIMIT);
    expect(runaways.splice(0)).toEqual(['The look']);
    expect(error).toHaveBeenCalledWith('Volant Code: The look looped and was stopped.');
  });

  it('counts chains apart: microtasks queued from separate tasks each start a chain', async () => {
    let ran = 0;

    for (let task = 0; task < 3; task++) {
      soon(() => {
        ran++;
      });
      await settled();
    }

    expect(ran).toBe(3);
    expect(runaways).toEqual([]);
  });

  it('stops changes of slices that set each other back and forth without end, keeping the last value', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new Store();
    const ping = store.own('ping', 0);
    const pong = store.own('pong', 0);

    ping.subscribe((next) => pong.set(next + 1));
    pong.subscribe((next) => ping.set(next + 1));
    ping.set(1);

    expect(ping.get() + pong.get()).toBeGreaterThan(NESTED_CHANGES_LIMIT);
    expect(runaways.splice(0)).toEqual([expect.stringMatching(/^Changes of the (ping|pong) slice$/)]);
  });
});
