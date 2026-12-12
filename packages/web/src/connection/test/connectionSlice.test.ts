import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { Store } from '../../shell/store.js';
import { GRACE_MS } from '../connection.js';
import type { Stream } from '../connection.js';
import { connectionSlices } from '../connectionSlice.js';
import type { ConnectionSlice } from '../connectionSlice.js';
import { ownEnvironment } from '../environment.js';
import type { Environment } from '../environment.js';
import { OTHER } from '../../test/pageKeys.js';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';

/** A stream whose events and failure the test sends. */
class FakeStream implements Stream {
  readonly listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();

  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, data: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) });
  }

  close(): void {}
}

/** A connection slice over fake streams, a clock and timers run by hand; the page's `hello` handler takes each hello's key, as the page does. */
function rig(local = true, environments: (own: Environment) => Environment[] = (own) => [own], ping: ((url: string) => unknown) | null = null) {
  let now = 0;
  const timers: Array<{ at: number; run: () => void; id: number }> = [];
  let ids = 0;
  const streams: FakeStream[] = [];
  const asked: string[] = [];
  let changes = 0;
  /** Whether commands could go as each hello's handler returned, before the connection went live on it. */
  const atHello: boolean[] = [];
  const ended = new AbortController();

  onTestFinished(() => ended.abort());

  const opened: Array<{ environment: Environment; stream: FakeStream }> = [];
  const credentials: Array<RequestCredentials | undefined> = [];
  const links: ConnectionSlice[] = [];
  const slices = connectionSlices(new Store(), {
    open: (environment) => {
      const stream = new FakeStream();

      streams.push(stream);
      opened.push({ environment, stream });
      return stream;
    },
    events: ['hello'],
    event: (environment, type, data) => {
      if (type === 'hello') {
        const to = links.find((one) => one.environment === environment)!;

        to.hello((JSON.parse(data) as { key?: string }).key);
        atHello.push(to.connected());
      }
    },
    fetch: (url, init) => {
      asked.push(url);
      credentials.push(init.credentials);
      return ping === null ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ ok: true, json: async () => ping(url) });
    },
    now: () => now,
    setTimeout: (run, ms) => {
      timers.push({ at: now + ms, run, id: ++ids });
      return ids;
    },
    clearTimeout: (id) => {
      const at = timers.findIndex((one) => one.id === id);

      if (at !== -1) timers.splice(at, 1);
    },
    random: () => 0.5,
    build: 'b1',
    reload: () => undefined,
    signal: ended.signal,
  });

  links.push(...environments(ownEnvironment({ origin: 'http://127.0.0.1:47600', hostname: '127.0.0.1' }, local)).map((environment) => slices.add(environment)));

  const link = links[0]!;

  link.subscribe(() => changes++);
  const advance = (ms: number): void => {
    now += ms;

    for (let due = timers.find((one) => one.at <= now); due !== undefined; due = timers.find((one) => one.at <= now)) {
      timers.splice(timers.indexOf(due), 1);
      due.run();
    }
  };

  return { link, links, streams, opened, asked, credentials, advance, atHello, changes: () => changes, end: () => ended.abort(), timers: () => timers.length };
}

describe('the connection slice', () => {
  it("holds the page key each hello names, keeps it through a hello that names none, and lets commands go from a hello until the grace period after the stream's loss ends", () => {
    const { link, streams, advance, atHello, changes } = rig();

    expect([link.state(), link.connected(), link.key()]).toEqual(['connecting', false, null]);
    link.start();
    streams[0]!.emit('hello', { key: 'k1' });
    expect([link.state(), link.connected(), link.key()]).toEqual(['live', true, { environment: link.environment, value: 'k1' }]);
    // The hello itself lets commands go, before the connection marks itself live.
    expect(atHello).toEqual([true]);
    expect(changes()).toBeGreaterThan(0);
    const key = link.key();

    streams[0]!.emit('hello', {});
    streams[0]!.emit('hello', { key: 'k1' });
    // The same key is the same object, so what compares keys sees no change.
    expect(link.key()).toBe(key);

    // Lost: commands still go within the grace period, not after it.
    streams[0]!.emit('error');
    expect([link.state(), link.connected()]).toEqual(['reconnecting', true]);
    advance(GRACE_MS);
    expect([link.state(), link.connected(), link.key()?.value]).toEqual(['offline', false, 'k1']);
    expect(link.view()).toMatchObject({ state: 'offline', lastLiveAt: 0, update: false });

    link.close();
  });

  it("asks the server whether the page is still signed in on a command's 401, and says whether the page is this computer's", async () => {
    const { link, streams, asked } = rig(false);

    link.start();
    streams[0]!.emit('hello', { key: 'k1' });
    // A page off the loopback asks at once whether it is this computer's own, which only its server can tell.
    expect(asked).toHaveLength(1);
    await Promise.resolve();
    link.check();
    expect(asked).toHaveLength(2);
    expect(link.local()).toBe(false);
    expect(rig(true).link.local()).toBe(true);
    link.close();
  });

  it("tries a lost stream when the window comes back online, gets the focus, shows again or leaves the back-forward cache, after the event's other listeners, and not once the page is gone", async () => {
    const { link, streams, asked, advance, end } = rig();
    let duringEvent = 0;
    const tries = async (send: () => void): Promise<number> => {
      const before = asked.length;

      send();
      await Promise.resolve();
      // The page's other listeners for the event send their commands with the stream's page key before a wake may close that stream.
      duringEvent += asked.length - before;
      advance(0);
      await Promise.resolve();
      return asked.length - before;
    };

    link.start();
    streams[0]!.emit('hello', { key: 'k1' });
    streams[0]!.emit('error');
    expect(link.state()).toBe('reconnecting');

    expect(await tries(() => window.dispatchEvent(new Event('online')))).toBe(1);
    expect(await tries(() => window.dispatchEvent(new Event('focus')))).toBe(1);
    expect(await tries(() => window.dispatchEvent(new Event('pageshow')))).toBe(1);
    expect(await tries(() => document.dispatchEvent(new Event('visibilitychange')))).toBe(1);

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    expect(await tries(() => document.dispatchEvent(new Event('visibilitychange')))).toBe(0);
    visibility.mockRestore();
    end();
    expect(await tries(() => window.dispatchEvent(new Event('online')))).toBe(0);
    expect(duringEvent).toBe(0);
    link.close();
  });

  it('leaves the window and the document once closed, as when its environment is removed, while the page goes on', () => {
    const { link, timers } = rig();

    link.start();
    link.close();

    const before = timers();

    for (const type of ['online', 'focus', 'pageshow']) window.dispatchEvent(new Event(type));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(timers()).toBe(before);
  });

  it("keeps each environment's connection apart: its own stream, state, page key and listeners, and its sign-in check at its own address", async () => {
    const { links, opened, asked, credentials } = rig(true, (own) => [own, OTHER], () => ({ build: 'b1', signedIn: true, protocol: PROTOCOL }));
    const [own, other] = links as [ConnectionSlice, ConnectionSlice];
    let otherChanges = 0;

    other.subscribe(() => otherChanges++);
    own.start();
    other.start();
    // Another environment's stream opens only once its ping answered.
    expect(opened.map((one) => one.environment)).toEqual([own.environment]);
    await vi.waitFor(() => expect(opened.map((one) => one.environment)).toEqual([own.environment, OTHER]));
    otherChanges = 0;
    opened[0]!.stream.emit('hello', { key: 'same' });
    expect([own.state(), other.state(), other.key()]).toEqual(['live', 'connecting', null]);
    expect(otherChanges).toBe(0);

    opened[1]!.stream.emit('hello', { key: 'same' });
    // Two environments may give the same key; each key names its own environment.
    expect([own.key()?.environment, other.key()?.environment]).toEqual([own.environment, OTHER]);
    expect(other.local()).toBe(false);

    own.check();
    other.check();
    expect(asked).toEqual(['https://laptop.example.ts.net/page/ping', '/page/ping', 'https://laptop.example.ts.net/page/ping']);
    expect(credentials).toEqual(['include', 'same-origin', 'include']);
    own.close();
    other.close();
  });
});
