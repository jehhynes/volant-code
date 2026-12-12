import { describe, expect, it, onTestFinished } from 'vitest';
import { Store } from '../../shell/store.js';
import { pageEnvironments } from '../environments.js';
import { otherHello } from '../../shell/pageFeatures.js';
import type { Environment } from '../environment.js';
import { OTHER, OWN } from '../../test/pageKeys.js';
import { otherEnvironment } from '../environment.js';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import { vi } from 'vitest';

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

function build(installed = false, reads: (environment: Environment) => boolean = () => true, ping: Record<string, unknown> = { build: '', signedIn: true, protocol: PROTOCOL }, other: Environment = OTHER) {
  FakeSource.opened = [];
  const ended = new AbortController();
  const events: Array<{ environment: Environment; type: string }> = [];
  const posted: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    posted.push({ url, init });
    return new Response(JSON.stringify({ done: true }), { status: 200 });
  }) as typeof globalThis.fetch;
  const timers = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };
  const environments = pageEnvironments(new Store(), [OWN, other], {
    EventSource: FakeSource as unknown as typeof EventSource,
    installed: () => installed,
    requests: { fetch, ...timers },
    events: ['hello'],
    event: (environment, type) => {
      events.push({ environment, type });
      return reads(environment);
    },
    // Another environment's ping, which its stream waits for.
    fetch: async () => ({ ok: true, json: async () => ping }),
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
  it("opens each environment's stream at its address, another's with its cookie once its ping answered, and sends each event with its environment", async () => {
    const { environments, events } = build();

    environments.start();
    await vi.waitFor(() => expect(FakeSource.opened).toHaveLength(2));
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

  it("goes live on an environment's hello only when the page could read it", async () => {
    const { environments } = build(false, (environment) => environment !== OTHER);

    environments.start();
    await vi.waitFor(() => expect(FakeSource.opened).toHaveLength(2));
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
    await vi.waitFor(() => expect(FakeSource.opened).toHaveLength(2));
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

  it('opens no stream to an address that answers with another environment\'s ID, or with a protocol outside the window, and says which computer to update', async () => {
    const paired = otherEnvironment('https://laptop.example.ts.net', 'id-1');
    const wrong = build(false, () => true, { build: '', signedIn: true, environment: 'id-2', protocol: PROTOCOL }, paired);

    wrong.environments.start();
    await vi.waitFor(() => expect(wrong.environments.of(paired.address)!.link.state()).toBe('otherEnvironment'));

    const older = build(false, () => true, { build: '', signedIn: true, environment: 'id-1', protocol: { version: PROTOCOL.oldest - 1, oldest: 0, capabilities: [] } }, paired);

    older.environments.start();
    await vi.waitFor(() => expect(older.environments.of(paired.address)!.link.view()).toMatchObject({ state: 'incompatible', outdated: 'environment' }));

    const newer = build(false, () => true, { build: '', signedIn: true, environment: 'id-1', protocol: { version: PROTOCOL.version + 5, oldest: PROTOCOL.version + 1, capabilities: [] } }, paired);

    newer.environments.start();
    await vi.waitFor(() => expect(newer.environments.of(paired.address)!.link.view()).toMatchObject({ state: 'incompatible', outdated: 'page' }));
    // Only the page's own stream opened, in each.
    expect(FakeSource.opened.map((one) => one.url)).toEqual(['/v1/conversation/events?page=1']);
  });

  it('adds and removes another environment, which closes its connection, and never removes its own', async () => {
    const { environments } = build();

    environments.start();
    await vi.waitFor(() => expect(FakeSource.opened).toHaveLength(2));

    const added = environments.add(otherEnvironment('https://desk.example.ts.net'));

    await vi.waitFor(() => expect(FakeSource.opened).toHaveLength(3));
    expect(environments.all().map((one) => one.environment.address)).toEqual([OWN.address, OTHER.address, 'https://desk.example.ts.net']);
    environments.remove(added.environment.address);
    environments.remove(OWN.address);
    expect(environments.all().map((one) => one.environment.address)).toEqual([OWN.address, OTHER.address]);
  });

  it("takes no command for another environment before its handshake fits, or once it named another ID, and reads a server older than the check as incompatible", async () => {
    const paired = otherEnvironment('https://laptop.example.ts.net', 'id-1');
    const legacy = build(false, () => true, { build: 'b0', signedIn: true }, paired);
    const client = legacy.environments.of(paired.address)!;

    expect((await client.post('scope', {})).failure).toBe('refused');
    legacy.environments.start();
    await vi.waitFor(() => expect(client.link.view()).toMatchObject({ state: 'incompatible', outdated: 'environment' }));
    expect((await client.post('scope', {})).failure).toBe('refused');
    expect(legacy.posted).toEqual([]);
  });

  it("gives another environment's connection the key of a hello it reads, and refuses one it cannot read or without a key", () => {
    const { environments } = build();
    const other = environments.of(OTHER.address)!;

    expect(otherHello(other, 'hello', 'null')).toBe(false);
    expect(otherHello(other, 'hello', '{"key": 7}')).toBe(false);
    expect(other.link.key()).toBeNull();
    expect(otherHello(other, 'hello', JSON.stringify({ key: 'k9', groups: [], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] }))).toBe(true);
    expect(other.link.key()?.value).toBe('k9');
    // Its other events wait for the merged list.
    expect(otherHello(other, 'list', '{}')).toBe(true);
  });
});
