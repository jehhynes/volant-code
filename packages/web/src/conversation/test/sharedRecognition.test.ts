import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Recognition, RecognitionResults } from '../dictation.js';
import { LEASE_STOP_MS, sharedRecognition } from '../sharedRecognition.js';
import { FakeRecognition } from '../../test/fakeRecognition.js';

/** A lease's events, as its dictation would see them. */
const watch = (lease: Recognition) => {
  const seen: string[] = [];
  const results: RecognitionResults[] = [];

  lease.onstart = () => void seen.push('start');
  lease.onaudiostart = () => void seen.push('audio');
  lease.onresult = (event) => {
    results.push(event);
    seen.push(`result:${event.resultIndex}:${Array.from(event.results, (one) => `${one[0].transcript}${one.isFinal ? '.' : ''}`).join('|')}`);
  };
  lease.onerror = (event) => void seen.push(`error:${event.error}`);
  lease.onend = () => void seen.push('end');
  return { seen, results };
};

describe('one recognition shared by iPhone dictations', () => {
  let clock = 0;
  const ended = vi.fn<(reason: string) => void>();
  const shared = () => sharedRecognition(FakeRecognition, { now: () => clock, ended });
  const browser = () => FakeRecognition.last!;
  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    vi.useFakeTimers();
    FakeRecognition.made.length = 0;
    clock = 1_000;
    ended.mockClear();
  });
  afterEach(() => void vi.useRealTimers());

  it('starts the browser recognition at the first lease and keeps it, with no stop or abort, for the next', async () => {
    const { Lease } = shared();
    const first = new Lease();
    const one = watch(first);

    first.lang = 'en-GB';
    first.start();
    expect(FakeRecognition.made).toHaveLength(1);
    expect(browser()).toMatchObject({ started: true, continuous: true, interimResults: true, lang: 'en-GB' });
    expect(first.ageMs).toBe(0);
    browser().listen();
    browser().openMic();
    browser().hear(['port two', true]);
    first.stop();
    await settle();
    expect(one.seen).toEqual(['start', 'audio', 'result:0:port two.', 'end']);

    clock += 4_000;
    const second = new Lease();
    const two = watch(second);

    second.start();
    await settle();
    expect(second.ageMs).toBe(4_000);
    expect(two.seen).toEqual(['start', 'audio']);
    browser().heardFrom(1, ['port two', true], ['ship it', true]);
    second.stop();
    await settle();
    expect(two.seen).toEqual(['start', 'audio', 'result:0:ship it.', 'end']);
    expect(FakeRecognition.made).toHaveLength(1);
    expect(browser()).toMatchObject({ stopped: false, aborted: false });
  });

  it('gives a lease attached while the browser is still starting its start events when the browser sends them', async () => {
    const { Lease } = shared();
    const first = new Lease();

    first.start();
    first.abort();
    await settle();

    const second = new Lease();
    const two = watch(second);

    second.start();
    await settle();
    expect(two.seen).toEqual([]);
    browser().listen();
    expect(two.seen).toEqual(['start']);
  });

  it('keeps results final before the tap from the lease, and a phrase still being heard at the tap whole', async () => {
    const { Lease } = shared();
    const idle = new Lease();

    idle.start();
    browser().listen();
    idle.abort();
    await settle();
    browser().hear(['the kettle', true], ['first', false]);

    const lease = new Lease();
    const seen = watch(lease).seen;

    lease.start();
    await settle();
    browser().heardFrom(1, ['the kettle', true], ['first words', false]);
    browser().heardFrom(1, ['the kettle', true], ['first words here', true]);
    expect(seen).toEqual(['start', 'result:0:first words', 'result:0:first words here.']);
  });

  it('passes on a first result that comes after the tap', async () => {
    const { Lease } = shared();
    const lease = new Lease();
    const seen = watch(lease).seen;

    lease.start();
    browser().listen();
    clock += 2_000;
    browser().hear(['late', false]);
    expect(seen).toEqual(['start', 'result:0:late']);
  });

  it('passes on nothing before any words, so the wait for words goes on, then passes on words WebKit withdrew, so none are kept', async () => {
    const { Lease } = shared();
    const lease = new Lease();
    const seen = watch(lease).seen;

    lease.start();
    browser().hear(['', false]);
    expect(seen).toEqual([]);
    browser().hear(['maybe', false]);
    browser().hear();
    expect(seen).toEqual(['result:0:maybe', 'result:0:']);
  });

  it('leaves the boundary where it was when interim results drop off the list', async () => {
    const { Lease } = shared();
    const idle = new Lease();

    idle.start();
    browser().hear(['one', true], ['two', true], ['noise', false]);
    idle.abort();
    await settle();

    const lease = new Lease();
    const seen = watch(lease).seen;

    lease.start();
    browser().heardFrom(2, ['one', true], ['two', true]);
    browser().heardFrom(2, ['one', true], ['two', true], ['three', false]);
    expect(seen).toEqual(['result:0:three']);
  });

  it('gives no lease the phrase an earlier one took or cut off at its stop', async () => {
    const { Lease } = shared();
    const card = new Lease();

    card.start();
    browser().hear(['the card', false]);
    card.stop();
    await vi.advanceTimersByTimeAsync(LEASE_STOP_MS);

    const composer = new Lease();
    const seen = watch(composer).seen;

    composer.start();
    browser().hear(['the card words', true]);
    browser().heardFrom(1, ['the card words', true], ['composer', false]);
    expect(seen).toEqual(['result:0:composer']);
  });

  it('does not count an empty result an earlier lease saw as taken, so the next lease keeps its first phrase', async () => {
    const { Lease } = shared();
    const idle = new Lease();

    idle.start();
    browser().hear(['', false]);
    idle.abort();
    await settle();

    const lease = new Lease();
    const seen = watch(lease).seen;

    lease.start();
    browser().hear(['first', true], ['second', true]);
    expect(seen).toEqual(['result:0:first.|second.']);
  });

  it('gives the next lease a phrase that comes only after an earlier lease, stopped before any words, ended: results cannot tell it from new speech', async () => {
    const { Lease } = shared();
    const card = new Lease();

    card.start();
    card.stop();
    card.abort();
    await settle();

    const hold = new Lease();
    const seen = watch(hold).seen;

    hold.start();
    browser().hear(['card only', true]);
    expect(seen).toEqual(['result:0:card only.']);
  });

  describe('at a stop', () => {
    it('ends at once when every phrase it took is final', async () => {
      const { Lease } = shared();
      const lease = new Lease();
      const seen = watch(lease).seen;

      lease.start();
      browser().hear(['done', true]);
      lease.stop();
      expect(seen).toEqual(['result:0:done.']);
      await settle();
      expect(seen).toEqual(['result:0:done.', 'end']);
    });

    it('waits for its last phrase to go final, taking no result begun after the stop, even in the same event', async () => {
      const { Lease } = shared();
      const lease = new Lease();
      const seen = watch(lease).seen;

      lease.start();
      browser().hear(['send the', false]);
      lease.stop();
      await settle();
      expect(seen).toEqual(['result:0:send the']);
      browser().hear(['send the fix', true], ['and then', false]);
      await settle();
      expect(seen).toEqual(['result:0:send the', 'result:0:send the fix.', 'end']);
    });

    it('ends after a second when its last phrase never goes final', async () => {
      const { Lease } = shared();
      const lease = new Lease();
      const seen = watch(lease).seen;

      lease.start();
      browser().hear(['hanging', false]);
      lease.stop();
      await vi.advanceTimersByTimeAsync(LEASE_STOP_MS - 1);
      expect(seen).not.toContain('end');
      // The end comes in the next task, which the fake clock puts 1 ms on inside a timer.
      await vi.advanceTimersByTimeAsync(2);
      expect(seen).toEqual(['result:0:hanging', 'end']);
    });

    it('waits, after a release before any words, for the phrase said before it, and takes that one only', async () => {
      const { Lease } = shared();
      const lease = new Lease();
      const seen = watch(lease).seen;

      lease.start();
      lease.stop();
      await settle();
      expect(seen).toEqual([]);
      browser().hear(['quick', false]);
      browser().hear(['quick one', true], ['more', false]);
      await settle();
      expect(seen).toEqual(['result:0:quick', 'result:0:quick one.', 'end']);
    });

    it('keeps a release before any words to one phrase when WebKit withdraws a phrase before it', async () => {
      const { Lease } = shared();
      const earlier = new Lease();

      earlier.start();
      browser().hear(['noise', false]);
      earlier.abort();
      await settle();

      const lease = new Lease();
      const seen = watch(lease).seen;

      lease.start();
      lease.stop();
      browser().hear();
      browser().hear(['quick', true], ['unrelated', true]);
      await settle();
      expect(seen).toEqual(['result:0:quick.', 'end']);
    });

    it('ends after a second when nothing comes', async () => {
      const { Lease } = shared();
      const lease = new Lease();
      const seen = watch(lease).seen;

      lease.start();
      lease.stop();
      await vi.advanceTimersByTimeAsync(LEASE_STOP_MS + 1);
      expect(seen).toEqual(['end']);
    });
  });

  it('ends a lease at once on abort, its end once and in a later task', async () => {
    const { Lease } = shared();
    const lease = new Lease();
    const seen = watch(lease).seen;

    lease.start();
    lease.abort();
    lease.abort();
    lease.stop();
    expect(seen).toEqual([]);
    await settle();
    expect(seen).toEqual(['end']);
    browser().hear(['after', true]);
    expect(seen).toEqual(['end']);
  });

  it('tells the lease using it of an error once, then ends the recognition and has the stream released', async () => {
    const { Lease } = shared();
    const lease = new Lease();
    const seen = watch(lease).seen;

    lease.start();
    const failing = browser();

    failing.fail('audio-capture');
    expect(seen).toEqual(['error:audio-capture']);
    expect(failing.aborted).toBe(true);
    expect(ended.mock.calls).toEqual([['recognition-audio-capture']]);
    await settle();
    expect(seen).toEqual(['error:audio-capture', 'end']);
    // Late events from the ended recognition change nothing.
    failing.onresult?.({ resultIndex: 0, results: [] });
    failing.onend?.();
    expect(seen).toEqual(['error:audio-capture', 'end']);
    expect(ended).toHaveBeenCalledOnce();
  });

  it('has the stream released when the recognition ends or fails with no lease, and starts a new one for the next', async () => {
    const { Lease } = shared();
    const first = new Lease();

    first.start();
    first.abort();
    browser().end();
    expect(ended.mock.calls).toEqual([['recognition-end']]);

    const second = new Lease();

    second.start();
    expect(FakeRecognition.made).toHaveLength(2);
    expect(second.ageMs).toBe(0);
    second.abort();
    browser().fail('no-speech');
    expect(ended.mock.calls).toEqual([['recognition-end'], ['recognition-no-speech']]);
  });

  it('ends the recognition and the lease using it when retired, as when the stream is released, and starts a new one after', async () => {
    const recognition = shared();
    const lease = new recognition.Lease();
    const seen = watch(lease).seen;

    lease.start();
    const was = browser();

    recognition.retire();
    expect(was.aborted).toBe(true);
    expect(seen).toEqual([]);
    await settle();
    expect(seen).toEqual(['end']);
    expect(ended).not.toHaveBeenCalled();

    new recognition.Lease().start();
    expect(FakeRecognition.made).toHaveLength(2);
  });

  it('gives the caller a browser that throws on start, and starts a new one for the next lease', () => {
    const { Lease } = shared();
    const throwing = vi.spyOn(FakeRecognition.prototype, 'start').mockImplementationOnce(() => {
      throw new Error('busy');
    });

    expect(() => new Lease().start()).toThrow('busy');
    throwing.mockRestore();
    expect(FakeRecognition.last!.aborted).toBe(true);

    const next = new Lease();

    next.start();
    expect(FakeRecognition.made).toHaveLength(2);
    expect(next.ageMs).toBe(0);
  });
});
