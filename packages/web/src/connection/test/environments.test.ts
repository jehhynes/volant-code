import { describe, expect, it, onTestFinished } from 'vitest';
import { Store } from '../../shell/store.js';
import { pageEnvironments } from '../environments.js';
import type { Environment } from '../environment.js';
import { OTHER, OWN } from '../../test/pageKeys.js';

/** An `EventSource` that records where it opened and lets the test send its events. */
class FakeSource {
  static opened: FakeSource[] = [];
  readonly listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();

  constructor(
    readonly url: string,
    readonly init?: EventSourceInit,
  ) {
    FakeSource.opened.push(this);
  }

  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, data: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) });
  }

  close(): void {}
}

function build(installed = false, reads: (environment: Environment) => boolean = () => true) {
  FakeSource.opened = [];
  const ended = new AbortController();
  const events: Array<{ environment: Environment; type: string }> = [];
  const posted: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    posted.push({ url, init });
    return new Response(JSON.stringify({ done: true }), { status: 200 });
  }) as typeof globalThis.fetch;
  const timers = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };
  const environments = pageEnvironments(new Store(), [OWN, OTHER], {
    EventSource: FakeSource as unknown as typeof EventSource,
    installed: () => installed,
    requests: { fetch, ...timers },
    events: ['hello'],
    event: (environment, type) => {
      events.push({ environment, type });
      return reads(environment);
    },
    // No sign-in check answers, so the streams open only through `start`.
    fetch: () => new Promise(() => {}),
    now: () => 0,
    ...timers,
    build: null,
    reload: () => {},
    signal: ended.signal,
  });

  onTestFinished(() => {
    environments.close();
    ended.abort();
  });
  return { environments, events, posted };
}

describe("the page's environments (environments.ts)", () => {
  it("opens each environment's stream at its address, another's with its cookie, and sends each event with its environment", () => {
    const { environments, events } = build();

    environments.start();
    expect(FakeSource.opened.map((one) => [one.url, one.init])).toEqual([
      ['/v1/conversation/events?page=1', undefined],
      ['https://laptop.example.ts.net/v1/conversation/events?page=1', { withCredentials: true }],
    ]);
    FakeSource.opened[1]!.emit('hello', { key: 'k2' });
    FakeSource.opened[0]!.emit('hello', { key: 'k1' });
    expect(events).toEqual([
      { environment: OTHER, type: 'hello' },
      { environment: OWN, type: 'hello' },
    ]);
    expect([environments.own.environment, environments.of(OTHER.address)?.environment, environments.of('https://elsewhere.example.ts.net')]).toEqual([OWN, OTHER, null]);
  });

  it("goes live on an environment's hello only when the page could read it", () => {
    const { environments } = build(false, (environment) => environment !== OTHER);

    environments.start();
    FakeSource.opened[0]!.emit('hello', { key: 'k1' });
    FakeSource.opened[1]!.emit('hello', { key: 'k2' });
    expect([environments.own.link.state(), environments.of(OTHER.address)!.link.state()]).toEqual(['live', 'connecting']);
  });

  it('says the installed app in its streams', () => {
    build(true).environments.start();
    expect(FakeSource.opened[0]!.url).toBe('/v1/conversation/events?page=1&installed=1');
  });

  it("posts each environment's commands to it with its own page key", async () => {
    const { environments, posted } = build();

    environments.start();
    FakeSource.opened[0]!.emit('hello', { key: 'k1' });
    FakeSource.opened[1]!.emit('hello', { key: 'k2' });
    environments.own.link.hello('k1');
    environments.of(OTHER.address)!.link.hello('k2');
    await environments.own.post('scope', {});
    await environments.of(OTHER.address)!.post('scope', {});
    expect(posted.map(({ url, init }) => [url, init.credentials, (JSON.parse(String(init.body)) as { pageKey: string }).pageKey])).toEqual([
      ['/v1/conversation/scope', 'same-origin', 'k1'],
      ['https://laptop.example.ts.net/v1/conversation/scope', 'include', 'k2'],
    ]);
  });
});
