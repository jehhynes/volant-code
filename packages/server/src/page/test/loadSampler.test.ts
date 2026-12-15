import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HELLO, LOAD } from '@volant/shared/routes/pageEvents';
import { LoadSampler, LOAD_MS } from '../loadSampler.js';
import { PageEvents } from '../pageEvents.js';

const GB = 1024 ** 3;

/** Two cores whose busy and idle milliseconds since boot are `busy` and `idle` each, split over the fields `os.cpus()` gives. */
const cores = (busy: number, idle: number) => [0, 1].map(() => ({ times: { user: busy / 2, nice: 0, sys: busy / 4, irq: busy / 4, idle } }));

/** A sampler on a machine whose CPU times are read from `times` in turn, with 16 GB of which `free` is free, over pages `p1` and `p2`. */
function setup(times: Array<ReturnType<typeof cores>>) {
  const pageEvents = new PageEvents({ isPage: (key) => key === 'p1' || key === 'p2', now: () => 1_000 });
  const reads = { cpus: 0 };
  const machine = {
    cpus: () => times[Math.min(reads.cpus++, times.length - 1)]!,
    totalmem: () => 16 * GB,
    freemem: () => 4 * GB,
    hostname: () => 'atlas',
    rss: () => 300 * 1024 ** 2,
  };
  const sampler = new LoadSampler({ events: pageEvents, holder: () => 140 * 1024 ** 2, sessions: () => ({ bytes: 2 * GB, count: 3 }), machine });

  pageEvents.register(sampler);

  const open = (key: string) => {
    const frames: Array<{ name: string; data: Record<string, unknown> }> = [];
    const stream = pageEvents.open(key, (frame) => frames.push({ name: /^event: (.*)$/m.exec(frame)![1]!, data: JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as Record<string, unknown> }));

    return { stream: stream!, frames, loads: () => frames.filter((frame) => frame.name === LOAD.name).map((frame) => LOAD.payload.parse(frame.data)) };
  };

  return { sampler, open, reads };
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
    const { open, reads } = setup([cores(1_000, 3_000), cores(1_600, 3_200), cores(1_800, 3_800)]);

    vi.advanceTimersByTime(LOAD_MS * 3);
    expect(reads.cpus).toBe(0);

    const one = open('p1');
    const two = open('p2');

    expect(HELLO.payload.parse(one.frames[0]!.data)).toMatchObject({ value: { host: 'atlas' } });
    expect(one.loads()).toEqual([]);

    vi.advanceTimersByTime(LOAD_MS);

    const first = { cpu: 75, memUsed: 12 * GB, memTotal: 16 * GB, server: 300 * 1024 ** 2, holder: 140 * 1024 ** 2, sessions: 2 * GB, sessionCount: 3 };

    expect(one.loads()).toEqual([{ value: { load: first } }]);
    expect(two.loads()).toEqual([{ value: { load: first } }]);

    vi.advanceTimersByTime(LOAD_MS);
    expect(one.loads().at(-1)).toEqual({ value: { load: { ...first, cpu: 25 } } });
  });

  it('gives a page that opens the last reading at once', () => {
    const { open } = setup([cores(0, 0), cores(200, 200)]);

    open('p1');
    vi.advanceTimersByTime(LOAD_MS);

    expect(open('p2').loads()).toEqual([{ value: { load: expect.objectContaining({ cpu: 50 }) } }]);
  });

  it('stops reading once the last page closes, and starts afresh from a new baseline when one opens again', () => {
    const { open, reads } = setup([cores(0, 0), cores(400, 0), cores(400, 0), cores(400, 400), cores(800, 400)]);
    const one = open('p1');
    const two = open('p2');

    vi.advanceTimersByTime(LOAD_MS);
    one.stream.close();
    vi.advanceTimersByTime(LOAD_MS);
    expect(two.loads()).toHaveLength(2);

    two.stream.close();
    const read = reads.cpus;

    vi.advanceTimersByTime(LOAD_MS * 4);
    expect(reads.cpus).toBe(read);
    expect(vi.getTimerCount()).toBe(0);

    // No reading is kept for the next page, and its first is measured from a baseline read as it opened: from 400 busy and 400 idle to 800 busy
    // and 400 idle is 100%, where the baseline before the close would give 50%.
    const again = open('p1');

    expect(again.loads()).toEqual([]);
    vi.advanceTimersByTime(LOAD_MS);
    expect(again.loads()).toEqual([{ value: { load: expect.objectContaining({ cpu: 100 }) } }]);
  });
});
