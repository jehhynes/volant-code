import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginPorts } from '@volant/core';
import { memoryReader } from '../memory.js';
import { LoadSampler, LOAD_MS } from '../server.js';

const GB = 1024 ** 3;

/** Two cores whose busy and idle milliseconds since boot are `busy` and `idle` each, split over the fields `os.cpus()` gives. */
const cores = (busy: number, idle: number) => [0, 1].map(() => ({ times: { user: busy / 2, nice: 0, sys: busy / 4, irq: busy / 4, idle } }));

/**
 * A sampler on a machine whose CPU times are read from `times` in turn, with 16 GB of which `freemem` reads the free part, over the pages `page`
 * opens, which hear what it sends them; `before` names the pages open as the plugin is turned on.
 */
function setup(times: Array<ReturnType<typeof cores>>, before: string[] = [], freemem = () => 4 * GB) {
  const reads = { cpus: 0 };
  const open = new Map<string, unknown[]>(before.map((key) => [key, []]));
  const opened: Array<(key: string, send: (data: unknown) => void) => void> = [];
  const closed: Array<(key: string) => void> = [];
  const pages: PluginPorts['pages'] = {
    opened: (handler) => void opened.push(handler),
    closed: (handler) => void closed.push(handler),
    pages: () => [...open.keys()],
    send: (key, data) => void open.get(key)?.push(data),
  };
  const machine = {
    cpus: () => times[Math.min(reads.cpus++, times.length - 1)]!,
    totalmem: () => 16 * GB,
    freemem,
    rss: () => 300 * 1024 ** 2,
  };
  const sampler = new LoadSampler({ pages, usage: { holder: () => 140 * 1024 ** 2, sessions: () => ({ bytes: 2 * GB, count: 3 }) } }, machine);
  const page = (key: string) => {
    const sent: unknown[] = [];

    open.set(key, sent);
    for (const handler of opened) handler(key, (data) => sent.push(data));
    return { sent, close: () => (open.delete(key), closed.forEach((handler) => handler(key))) };
  };

  return { sampler, page, reads, open };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('LoadSampler', () => {
  it('reads nothing until a page opens, then sends every page the CPU in use since the last reading and the memory in use', () => {
    // Between readings both cores spend 300 ms busy and 100 ms idle (75%), then 100 ms busy and 300 ms idle (25%).
    const { page, reads } = setup([cores(1_000, 3_000), cores(1_600, 3_200), cores(1_800, 3_800)]);

    vi.advanceTimersByTime(LOAD_MS * 3);
    expect(reads.cpus).toBe(0);

    const one = page('p1');
    const two = page('p2');

    expect(one.sent).toEqual([]);
    vi.advanceTimersByTime(LOAD_MS);

    const first = { cpu: 75, memUsed: 12 * GB, memTotal: 16 * GB, server: 300 * 1024 ** 2, holder: 140 * 1024 ** 2, sessions: 2 * GB, sessionCount: 3 };

    expect(one.sent).toEqual([first]);
    expect(two.sent).toEqual([first]);

    vi.advanceTimersByTime(LOAD_MS);
    expect(one.sent.at(-1)).toEqual({ ...first, cpu: 25 });
  });

  it.each([
    ['darwin', 6],
    ['win32', 12],
    ['linux', 12],
  ] as const)('on %s, with 4 GB free and 10 GB available, reads %i GB of RAM in use', (platform, used) => {
    const { page } = setup([cores(0, 0), cores(200, 200)], [], memoryReader(platform, { freemem: () => 4 * GB, availableMemory: () => 10 * GB }));
    const { sent } = page('p1');

    vi.advanceTimersByTime(LOAD_MS);
    expect(sent).toEqual([expect.objectContaining({ memUsed: used * GB, memTotal: 16 * GB })]);
  });

  it('gives a page that opens the last reading at once', () => {
    const { page } = setup([cores(0, 0), cores(200, 200)]);

    page('p1');
    vi.advanceTimersByTime(LOAD_MS);

    expect(page('p2').sent).toEqual([expect.objectContaining({ cpu: 50 })]);
  });

  it('starts reading at once when turned on while a page is open, and stops with its instance', () => {
    const { sampler, open, reads } = setup([cores(0, 0), cores(200, 200)], ['p1']);

    vi.advanceTimersByTime(LOAD_MS);
    expect(open.get('p1')).toEqual([expect.objectContaining({ cpu: 50 })]);

    sampler.stop();
    const read = reads.cpus;

    vi.advanceTimersByTime(LOAD_MS * 2);
    expect([reads.cpus, vi.getTimerCount()]).toEqual([read, 0]);
  });

  it('stops reading once the last page closes, and starts afresh from a new baseline when one opens again', () => {
    const { page, reads } = setup([cores(0, 0), cores(400, 0), cores(400, 0), cores(400, 400), cores(800, 400)]);
    const one = page('p1');
    const two = page('p2');

    vi.advanceTimersByTime(LOAD_MS);
    one.close();
    vi.advanceTimersByTime(LOAD_MS);
    expect(two.sent).toHaveLength(2);

    two.close();
    const read = reads.cpus;

    vi.advanceTimersByTime(LOAD_MS * 4);
    expect(reads.cpus).toBe(read);
    expect(vi.getTimerCount()).toBe(0);

    // No reading is kept for the next page, and its first is measured from a baseline read as it opened: from 400 busy and 400 idle to 800 busy
    // and 400 idle is 100%, where the baseline before the close would give 50%.
    const again = page('p1');

    expect(again.sent).toEqual([]);
    vi.advanceTimersByTime(LOAD_MS);
    expect(again.sent).toEqual([expect.objectContaining({ cpu: 100 })]);
  });
});
