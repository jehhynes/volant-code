import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { capture, RECOVER_MS, RESUME_RETRY_MS } from '../capture.js';

/** A browser whose microphone, audio and audio session the test plays. */
const browser = () => {
  const track = { muted: false, readyState: 'live', stop: vi.fn(), onmute: null as (() => void) | null, onunmute: null as (() => void) | null, onended: null as (() => void) | null };
  const context = { state: 'running', destination: {}, onstatechange: null as (() => void) | null, resume: vi.fn(async () => {}), close: vi.fn(async () => {}), audioWorklet: { addModule: vi.fn(async () => {}) }, createMediaStreamSource: () => ({ connect: () => {} }) };
  const session = { type: 'auto' };
  let open!: (stream: unknown) => void;
  let refuse!: (error: unknown) => void;
  const getUserMedia = vi.fn(() => {
    // An iPhone takes the route as the microphone opens.
    expect(session.type).toBe('play-and-record');
    return new Promise((resolve, reject) => ((open = resolve), (refuse = reject)));
  });
  const Node = vi.fn(function () {
    return { port: {}, connect: () => {} };
  });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };

  vi.stubGlobal('AudioContext', function () {
    return context;
  });
  vi.stubGlobal('AudioWorkletNode', Node);
  vi.stubGlobal('navigator', { audioSession: session, mediaDevices: { getUserMedia } });

  const events = { started: vi.fn(), interrupted: vi.fn(), frame: vi.fn(), failed: vi.fn() };
  const settle = () => vi.advanceTimersByTimeAsync(0);

  return { track, context, session, events, Node, stream, settle, allow: (given: unknown = stream) => (open(given), settle()), refuse: (name: string) => (refuse(new DOMException(name, name)), settle()), start: () => capture('page.mjs', events) };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("goes on after an iPhone interrupts the page's audio, as when earbuds connect, and gives up only once it stays stopped", async () => {
  const { context, events, track, session, allow, start } = browser();

  start();
  await allow();
  expect(events.started).toHaveBeenCalledOnce();

  context.state = 'interrupted';
  context.onstatechange!();
  await vi.advanceTimersByTimeAsync(RESUME_RETRY_MS * 3);
  // Asked at the press, then at once and every half second.
  expect(context.resume).toHaveBeenCalledTimes(5);
  context.state = 'running';
  context.onstatechange!();
  await vi.advanceTimersByTimeAsync(RECOVER_MS * 2);
  expect([events.interrupted.mock.calls.length, events.started.mock.calls.length, events.failed.mock.calls.length]).toEqual([1, 1, 0]);

  context.state = 'suspended';
  context.onstatechange!();
  await vi.advanceTimersByTimeAsync(RECOVER_MS);
  expect(events.failed).toHaveBeenCalledExactlyOnceWith('error:audio-suspended', expect.stringContaining('did not start again'));
  expect([track.stop.mock.calls.length, context.close.mock.calls.length, session.type]).toEqual([1, 1, 'auto']);
});

it('waits out a resume the press was refused, and a muted microphone, for the same time', async () => {
  const { context, track, events, allow, start } = browser();

  context.state = 'suspended';
  context.resume.mockRejectedValueOnce(new Error('interrupted'));
  start();
  await allow();
  expect(events.started).not.toHaveBeenCalled();
  context.state = 'running';
  await vi.advanceTimersByTimeAsync(RESUME_RETRY_MS);
  expect(events.started).toHaveBeenCalledOnce();

  track.muted = true;
  track.onmute!();
  await vi.advanceTimersByTimeAsync(RECOVER_MS - 1);
  track.muted = false;
  track.onunmute!();
  await vi.advanceTimersByTimeAsync(RECOVER_MS);
  expect(events.failed).not.toHaveBeenCalled();
  track.muted = true;
  track.onmute!();
  await vi.advanceTimersByTimeAsync(RECOVER_MS);
  expect(events.failed).toHaveBeenCalledExactlyOnceWith('error:muted', 'Dictation stopped: the microphone is muted.');
});

it('lets go of a microphone that opens after the dictation ended, saying nothing', async () => {
  const { track, events, Node, session, allow, start } = browser();

  start().stop();
  expect(session.type).toBe('auto');
  await allow();
  expect([track.stop.mock.calls.length, Node.mock.calls.length, events.started.mock.calls.length, events.failed.mock.calls.length]).toEqual([1, 0, 0, 0]);
});

it('says why when the microphone is refused, has no sound, ends, or its capture cannot be connected', async () => {
  const refused = browser();

  refused.start();
  await refused.refuse('NotAllowedError');
  expect(refused.events.failed).toHaveBeenCalledExactlyOnceWith('error:not-allowed', expect.stringContaining('Allow the microphone'));

  const none = browser();

  none.start();
  await none.allow({ getTracks: () => [], getAudioTracks: () => [] });
  expect(none.events.failed).toHaveBeenCalledExactlyOnceWith('error:no-microphone', expect.any(String));

  const ended = browser();

  ended.start();
  await ended.allow();
  ended.track.onended!();
  expect(ended.events.failed).toHaveBeenCalledExactlyOnceWith('error:microphone-ended', expect.any(String));

  const broken = browser();

  broken.Node.mockImplementation(function () {
    throw new Error('no worklet');
  });
  broken.start();
  await broken.allow();
  expect(broken.events.failed).toHaveBeenCalledExactlyOnceWith('error:capture', 'Could not start dictation: no worklet');
  expect(broken.track.stop).toHaveBeenCalled();
});
