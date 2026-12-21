import { afterEach, describe, expect, it, vi } from 'vitest';
import { heldMicrophone } from '../heldMicrophone.js';
import type { HeldStream } from '../heldMicrophone.js';
import { FakeRecognition } from '../../test/fakeRecognition.js';

const IDLE_MS = 60_000;

/** A stream of one audio track, which `stop` ends. */
const stream = () => {
  const track = { readyState: 'live', stop: vi.fn(() => void (track.readyState = 'ended')) };

  return { track, stream: { getTracks: () => [track] } satisfies HeldStream };
};

/** A held microphone over a fake `getUserMedia` whose each call the test answers, on a clock the test moves. */
function start() {
  const clock = { at: 1_000 };
  const asked: Array<{ constraints: unknown; open: (one: HeldStream) => void; fail: (error: unknown) => void }> = [];
  const released: Array<[reason: string, heldMs: number, dictations: number]> = [];
  const page = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const closing = new AbortController();
  const microphone = heldMicrophone(
    {
      getUserMedia: (constraints) => new Promise((open, fail) => void asked.push({ constraints, open, fail })),
      now: () => clock.at,
      released: (...line) => void released.push(line),
      window: page,
      document: doc,
    },
    closing.signal,
    IDLE_MS,
  );
  const hide = (): void => {
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    doc.visibilityState = 'visible';
  };

  return { microphone, asked, released, clock, page, hide, closing };
}

/** Takes the stream for a dictation that opens it, opening it with `one` at `at`. */
async function open(held: ReturnType<typeof start>, one: HeldStream) {
  const taken = held.microphone.take();

  expect(taken.held).toBe('opened');
  held.asked.at(-1)!.open(one);
  if (taken.held === 'opened') await taken.ready;
  return held.microphone.age();
}

describe('the microphone held open between dictations', () => {
  afterEach(() => void vi.useRealTimers());

  it('opens one audio stream at the first dictation and reuses it for the next, until it goes unused for the idle time', async () => {
    vi.useFakeTimers();

    const held = start();
    const first = stream();

    expect(held.microphone.age()).toBeNull();
    expect(await open(held, first.stream)).toBe(0);
    expect(held.asked.map((one) => one.constraints)).toEqual([{ audio: true }]);
    held.microphone.done();

    // Each dictation within the idle time reuses the stream, and the time waited starts again from its end.
    for (let i = 0; i < 3; i++) {
      held.clock.at += IDLE_MS - 1;
      vi.advanceTimersByTime(IDLE_MS - 1);
      expect(held.microphone.take()).toEqual({ held: 'reused' });
      expect(held.microphone.age()).toBe((i + 1) * (IDLE_MS - 1));
      held.microphone.done();
    }

    expect(held.asked).toHaveLength(1);
    expect(first.track.stop).not.toHaveBeenCalled();

    // Unused for the idle time, it is released, saying why, how long it was held and how many dictations took it.
    held.clock.at += IDLE_MS;
    vi.advanceTimersByTime(IDLE_MS);
    expect(first.track.stop).toHaveBeenCalledOnce();
    expect(held.released).toEqual([['idle', 4 * IDLE_MS - 3, 4]]);

    // The next dictation opens a new stream.
    const second = stream();

    expect(held.microphone.age()).toBeNull();
    expect(await open(held, second.stream)).toBe(0);
    expect(held.asked).toHaveLength(2);
    expect(held.microphone.take()).toEqual({ held: 'reused' });
  });

  it('is not released while a dictation still has it, however long it runs', async () => {
    vi.useFakeTimers();

    const held = start();
    const first = stream();

    await open(held, first.stream);
    vi.advanceTimersByTime(IDLE_MS * 3);
    expect(first.track.stop).not.toHaveBeenCalled();
    held.microphone.done();
    vi.advanceTimersByTime(IDLE_MS);
    expect(held.released.map(([reason]) => reason)).toEqual(['idle']);
  });

  it('is released when the page is hidden or leaves, and opened again by the next dictation', async () => {
    const held = start();
    const first = stream();
    const second = stream();

    await open(held, first.stream);
    held.microphone.done();
    held.clock.at += 5_000;
    held.hide();
    expect(first.track.stop).toHaveBeenCalledOnce();
    expect(await open(held, second.stream)).toBe(0);
    held.microphone.done();
    held.page.dispatchEvent(new Event('pagehide'));
    expect(second.track.stop).toHaveBeenCalledOnce();
    expect(held.released).toEqual([
      ['hidden', 5_000, 1],
      ['pagehide', 0, 1],
    ]);
    expect(held.asked).toHaveLength(2);

    // Hidden with nothing held, it says nothing.
    held.hide();
    expect(held.released).toHaveLength(2);
  });

  it('does not hold a stream that opens after the page was hidden', async () => {
    const held = start();
    const late = stream();
    const taken = held.microphone.take();

    held.hide();
    held.asked[0]!.open(late.stream);
    await expect(taken.held === 'opened' ? taken.ready : null).rejects.toThrow('released');
    expect(late.track.stop).toHaveBeenCalledOnce();
    expect(held.released).toEqual([]);
    expect(held.microphone.take().held).toBe('opened');
    expect(held.asked).toHaveLength(2);
  });

  it('does not hold a stream that opens after the idle time from the end of the dictation that asked for it, and waits only the rest of it for one that opens sooner', async () => {
    vi.useFakeTimers();

    const held = start();
    const late = stream();
    const taken = held.microphone.take();

    // The dictation ends while the browser still asks for the microphone, and the answer comes after the idle time.
    held.microphone.done();
    vi.advanceTimersByTime(IDLE_MS);
    held.asked[0]!.open(late.stream);
    await expect(taken.held === 'opened' ? taken.ready : null).rejects.toThrow('released');
    expect(late.track.stop).toHaveBeenCalledOnce();
    expect(held.microphone.age()).toBeNull();

    const sooner = stream();
    const again = held.microphone.take();

    held.microphone.done();
    vi.advanceTimersByTime(IDLE_MS - 1_000);
    held.asked[1]!.open(sooner.stream);
    await (again.held === 'opened' ? again.ready : null);
    vi.advanceTimersByTime(999);
    expect(sooner.track.stop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(sooner.track.stop).toHaveBeenCalledOnce();
    expect(held.released.map(([reason]) => reason)).toEqual(['idle']);
  });

  it('gives the browser’s refusal to the dictation, and asks again at the next', async () => {
    const held = start();
    const taken = held.microphone.take();
    const refused = new DOMException('Permission denied', 'NotAllowedError');

    held.asked[0]!.fail(refused);
    await expect(taken.held === 'opened' ? taken.ready : null).rejects.toBe(refused);
    held.microphone.done();
    expect(held.microphone.take().held).toBe('opened');
    expect(held.asked).toHaveLength(2);
  });

  it('opens one stream for dictations that start while it opens', async () => {
    const held = start();
    const one = held.microphone.take();
    const two = held.microphone.take();

    expect(held.asked).toHaveLength(1);
    held.asked[0]!.open(stream().stream);
    await Promise.all([one, two].map((taken) => (taken.held === 'opened' ? taken.ready : null)));
    expect(held.asked).toHaveLength(1);
    expect(held.microphone.age()).toBe(0);
  });

  it('opens a new stream when the browser ended the one held, saying so', async () => {
    const held = start();
    const first = stream();

    await open(held, first.stream);
    held.microphone.done();
    first.track.readyState = 'ended';
    held.clock.at += 2_000;
    expect(await open(held, stream().stream)).toBe(0);
    expect(held.released).toEqual([['track-ended', 2_000, 1]]);
  });

  it('releases the stream when the page closes', async () => {
    const held = start();
    const first = stream();

    await open(held, first.stream);
    held.closing.abort();
    expect(first.track.stop).toHaveBeenCalledOnce();
  });

  it('gives every mic one recognition class, whose recognition a release ends and which releases the stream when it ends by itself', async () => {
    vi.useFakeTimers();
    FakeRecognition.made.length = 0;

    const held = start();
    const one = stream();
    const Lease = held.microphone.recognition(FakeRecognition);

    expect(held.microphone.recognition(FakeRecognition)).toBe(Lease);
    await open(held, one.stream);
    new Lease().start();
    expect(FakeRecognition.made).toHaveLength(1);
    held.hide();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(held.released.map(([reason]) => reason)).toEqual(['hidden']);

    const two = stream();

    await open(held, two.stream);
    new Lease().start();
    expect(FakeRecognition.made).toHaveLength(2);
    FakeRecognition.last!.end();
    expect(two.track.stop).toHaveBeenCalledOnce();
    expect(held.released.map(([reason]) => reason)).toEqual(['hidden', 'recognition-end']);
  });
});
