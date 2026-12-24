// The page's connection to one environment's server: one state for every surface, the same on this computer and on a
// paired device. The page owns its stream: it closes it on any error and opens a new one with backoff, never leaving it to the browser's own
// reconnect, so a refused connection and the 502 `tailscale serve` answers for a stopped server behave the same. It never reloads the page.

import { environmentIcon, PAGE_PING, PROTOCOL, protocolFit } from '@volant/shared/routes/pageRoutes';
import type { EnvironmentIcon, PagePing } from '@volant/shared/routes/pageRoutes';
import { credentialsOf, environmentUrl } from './environment.js';
import type { Environment } from './environment.js';

/**
 * - `connecting`: no `hello` yet since the page started.
 * - `live`: events arrive; the last one, or the server's `tick`, is under {@link WATCHDOG_MS} old.
 * - `reconnecting`: lost under {@link GRACE_MS} ago; nothing the operator sees changes.
 * - `offline`: lost for longer, or never connected within {@link GRACE_MS} of the start ({@link FIRST_GRACE_MS} away from this computer).
 * - `signedOut`: the server answers, but this browser's sign-in is gone, or its device is turned off ({@link Connection.deviceOff}).
 * - `incompatible`: another environment answers with a protocol outside this page's window, or this page's is outside its window.
 * - `otherEnvironment`: another environment's address answers with another environment's ID.
 */
export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'signedOut' | 'incompatible' | 'otherEnvironment';

/** Which computer to update for an incompatible environment: that environment's, or the one that served this page. */
export type Outdated = 'environment' | 'page';

/** How long a lost connection may come back before the page says it is offline. */
export const GRACE_MS = 4_000;
/**
 * How long a page away from this computer may take to connect first before it says it is offline: a device just woken, or a page the
 * browser restored, waits for its network and tailnet to come back.
 */
export const FIRST_GRACE_MS = 15_000;
/** A live stream silent this long, the server's 15 s `tick` included, is taken for dead and opened again. */
export const WATCHDOG_MS = 40_000;
/** A page that comes back to the front, or online, with its last event older than this opens its stream again at once. */
export const WAKE_STALE_MS = 20_000;
/** How often the watchdog looks. */
export const WATCH_EVERY_MS = 5_000;
/** The waits between attempts, the last repeating, each varied by up to {@link JITTER} either way. */
export const BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000];
export const JITTER = 0.2;
/** How long one `/page/ping` may take. */
export const PING_TIMEOUT_MS = PAGE_PING.timeoutMs;
/** How long a stream may take to bring its `hello` before it is given up and tried again. */
export const HELLO_MS = 10_000;

/** The part of an `EventSource` the connection uses. */
export interface Stream {
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  close(): void;
}

export interface ConnectionDeps {
  /** The environment the connection reaches. */
  readonly environment: Environment;
  /** Opens the page's conversation stream at the environment. */
  open(): Stream;
  /** The stream's event types the page reads; each event goes to `event`, which answers false for one it could not read. */
  events: readonly string[];
  event(type: string, data: string): boolean | void;
  fetch(url: string, init: RequestInit): Promise<{ ok: boolean; json(): Promise<unknown> }>;
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
  /** 0 to 1; `Math.random` when left out. */
  random?(): number;
  /** The build of the server that served the page, or null when unknown. */
  build: string | null;
  /** The ID the device paired another environment's address with; null for the page's own environment, whose ID is not checked. */
  expectedId?: string | null;
  /** The state, `update` or `nextAt` changed. */
  changed(): void;
}

export class Connection {
  state: ConnectionState = 'connecting';
  /** When the state last changed. */
  since: number;
  /** When an event last arrived, or null before the first. */
  lastEventAt: number | null = null;
  /** When the connection was last live: the time it was lost while it is not. */
  lastLiveAt: number | null = null;
  /** The server's build, once it runs another than the page's: the page offers a reload and never reloads by itself. */
  update: string | null = null;
  /** When the next attempt runs, or null while none waits. */
  nextAt: number | null = null;
  /** For an incompatible environment, which computer to update. */
  outdated: Outdated | null = null;
  /** Whether the server said the page is on its computer, its own page there; null before it answered. */
  local: boolean | null = null;
  /** Whether the server said this device is turned off in Devices, as the cause of `signedOut`. */
  deviceOff = false;
  /** The environment's ID as its server last gave it; null before it answered. */
  environmentId: string | null = null;
  /** The environment's icon as its server last gave it, kept while it is not reached; the default before it answered. */
  icon: EnvironmentIcon = 'monitor';
  /** The capabilities the server's protocol names, such as `start-elsewhere`, as of its last ping; none before one. */
  capabilities: readonly string[] = [];
  #source: Stream | null = null;
  #attempts = 0;
  #retry: unknown = null;
  #grace: unknown = null;
  #watch: unknown = null;
  #hello: unknown = null;
  #asking = false;
  #closed = false;
  readonly #waiters = new Set<() => void>();

  constructor(private readonly deps: ConnectionDeps) {
    this.since = deps.now();
  }

  /**
   * Opens the stream; the page is offline if no `hello` comes within its grace period. Another environment's stream opens only after its ping
   * has said which environment answers and that its protocol fits.
   */
  start(): void {
    if (this.deps.environment.own) {
      this.#open();

      // Whether a page at a tailnet name is this computer's own, which only its server can tell.
      if (!this.deps.environment.local) {
        this.#ask(false);
      }
    } else {
      this.#attempt();
    }

    this.#startGrace();
    this.#watchLater();
  }

  /** Whether commands can go now: live, or lost only within the grace period. */
  get usable(): boolean {
    return this.state === 'live' || this.state === 'reconnecting';
  }

  /** Tries at once, as Retry or Try now asks, and starts the backoff again. */
  retryNow(): void {
    if (this.#closed || this.state === 'live') {
      return;
    }

    // A stream still opening may hang as long as the network lets it: it is given up for a new one.
    this.#drop();
    this.#attempts = 0;
    this.#clearRetry();

    // Signed out, as before pairing: it connects again, and a failed attempt waits its turn as any lost connection's does.
    if (this.#stopped()) {
      this.#set('connecting');
      this.#startGrace();
    }

    this.#attempt();
  }

  /**
   * The page came to the front, back online or out of the back-forward cache: a live stream silent for {@link WAKE_STALE_MS} is opened again,
   * and a lost one is tried at once.
   */
  wake(): void {
    if (this.#closed || this.#stopped()) {
      return;
    }

    if (this.state === 'live') {
      if (this.deps.now() - (this.lastEventAt ?? 0) > WAKE_STALE_MS) {
        this.#lost(this.#source);
        this.retryNow();
      }

      return;
    }

    this.retryNow();
  }

  /** Asks the server whether this browser is still signed in, as after a 401, leaving a live stream open unless it is not. */
  check(): void {
    if (!this.#closed && !this.#stopped()) {
      this.#ask(false);
    }
  }

  /** Resolves true once live, or false after `ms` or when the connection is offline or signed out. */
  whenLive(ms: number): Promise<boolean> {
    if (this.state === 'live') {
      return Promise.resolve(true);
    }

    if (this.state === 'offline' || this.#stopped() || this.#closed) {
      return Promise.resolve(false);
    }

    return new Promise((done) => {
      const finish = (): void => {
        this.deps.clearTimeout(timer);
        this.#waiters.delete(finish);
        done(this.state === 'live');
      };
      const timer = this.deps.setTimeout(finish, ms);

      this.#waiters.add(finish);
    });
  }

  close(): void {
    this.#closed = true;
    this.#drop();
    this.#clearRetry();
    this.deps.clearTimeout(this.#grace);
    this.deps.clearTimeout(this.#watch);
    this.#settle();
  }

  #open(): void {
    const source = this.deps.open();

    this.#source = source;
    this.deps.clearTimeout(this.#hello);
    this.#hello = this.deps.setTimeout(() => this.#lost(source), HELLO_MS);

    for (const type of [...this.deps.events, 'tick']) {
      source.addEventListener(type, (event) => {
        if (this.#source !== source) {
          return;
        }

        this.lastEventAt = this.deps.now();

        // A `hello` the page could not read gives it no state, so the stream is not live on it.
        const read = type === 'tick' || this.deps.event(type, String(event.data)) !== false;

        if (type === 'hello' && read) {
          this.#live();
        }
      });
    }

    source.addEventListener('error', () => this.#lost(source));
  }

  #live(): void {
    const changed = this.state !== 'live';

    this.deps.clearTimeout(this.#hello);
    this.#hello = null;
    this.#attempts = 0;
    this.#clearRetry();
    this.deps.clearTimeout(this.#grace);
    this.#grace = null;
    this.lastLiveAt = this.deps.now();

    if (changed) {
      this.#set('live');
    }

    this.#settle();
  }

  /** The stream failed or went silent: it is closed, and an attempt waits its turn. */
  #lost(source: Stream | null): void {
    if (this.#closed || source !== this.#source) {
      return;
    }

    this.#drop();

    if (this.state === 'live') {
      this.lastLiveAt = this.deps.now();
      this.#set('reconnecting');
      this.#startGrace();
    }

    this.#later();
  }

  /** Closes the stream, opened or still opening. */
  #drop(): void {
    this.deps.clearTimeout(this.#hello);
    this.#hello = null;
    this.#source?.close();
    this.#source = null;
  }

  #startGrace(): void {
    const ms = this.lastLiveAt === null && !this.deps.environment.local ? FIRST_GRACE_MS : GRACE_MS;

    this.deps.clearTimeout(this.#grace);
    this.#grace = this.deps.setTimeout(() => {
      this.#grace = null;

      if (this.state === 'connecting' || this.state === 'reconnecting') {
        this.#set('offline');
        this.#settle();
      }
    }, ms);
  }

  /** Waits the backoff's next wait, then tries. */
  #later(): void {
    if (this.#retry !== null || this.#asking || this.#stopped()) {
      return;
    }

    const base = BACKOFF_MS[Math.min(this.#attempts, BACKOFF_MS.length - 1)]!;
    const wait = Math.round(base * (1 + JITTER * (2 * (this.deps.random?.() ?? Math.random()) - 1)));

    this.#attempts++;
    this.nextAt = this.deps.now() + wait;
    this.#retry = this.deps.setTimeout(() => {
      this.#retry = null;
      this.#attempt();
    }, wait);
    this.deps.changed();
  }

  #clearRetry(): void {
    this.deps.clearTimeout(this.#retry);
    this.#retry = null;
    this.nextAt = null;
  }

  #attempt(): void {
    this.#ask(true);
  }

  /** Asks `/page/ping` whether the server answers, which build it runs and whether this browser is signed in, then opens the stream when `open`. */
  #ask(open: boolean): void {
    if (this.#closed) {
      return;
    }

    // Before the check below: an attempt that finds a ping out waits on that ping, and the page shows it.
    if (open) {
      this.nextAt = null;
      this.deps.changed();
    }

    if (this.#asking) {
      return;
    }

    this.#asking = true;

    const abort = new AbortController();
    const timer = this.deps.setTimeout(() => abort.abort(), PING_TIMEOUT_MS);
    const done = (answer: PagePing | null): void => {
      this.deps.clearTimeout(timer);
      this.#asking = false;

      if (this.#closed) {
        return;
      }

      if (answer === null) {
        this.#resumeAfterCheck(open);
        return;
      }

      if (answer.build !== '' && this.deps.build !== null && answer.build !== this.deps.build && answer.build !== this.update) {
        this.update = answer.build;
        this.deps.changed();
      }

      const local = answer.signedIn ? (answer.local ?? null) : null;

      if (local !== this.local) {
        this.local = local;
        this.deps.changed();
      }

      this.environmentId = answer.environment ?? null;

      if (environmentIcon(answer.icon) !== this.icon) {
        this.icon = environmentIcon(answer.icon);
        this.deps.changed();
      }

      this.deviceOff = answer.signedIn === false && answer.deviceOff === true;

      const capabilities = answer.protocol?.capabilities ?? [];

      if (capabilities.join(' ') !== this.capabilities.join(' ')) {
        this.capabilities = capabilities;
        this.deps.changed();
      }

      // Another environment is checked before anything goes to it: its ID, then its protocol (the page's own is today's Update ready).
      const fit = this.deps.environment.own ? 'fits' : protocolFit(PROTOCOL, answer.protocol ?? null);
      const expected = this.deps.expectedId ?? null;
      // A server older than the version check names neither its ID nor its protocol: it is incompatible, not another environment.
      const stop: ConnectionState | null = fit !== 'fits' ? 'incompatible' : !this.deps.environment.own && expected !== null && answer.environment !== expected ? 'otherEnvironment' : answer.signedIn === false ? 'signedOut' : null;

      if (stop !== null) {
        this.outdated = fit === 'fits' ? null : fit;
        this.#drop();
        this.#clearRetry();
        this.deps.clearTimeout(this.#grace);
        this.#grace = null;
        this.#set(stop);
        this.#settle();
        return;
      }

      if (open) {
        this.#open();
      } else {
        this.#resumeAfterCheck(false);
      }
    };

    void this.deps.fetch(environmentUrl(this.deps.environment, PAGE_PING.path), { cache: 'no-store', credentials: credentialsOf(this.deps.environment), signal: abort.signal }).then(
      async (response) => {
        const answer = PAGE_PING.response.parse(response.ok ? await response.json().catch(() => null) : null);

        done('value' in answer ? answer.value : null);
      },
      () => done(null),
    );
  }

  /** After a sign-in check, a stream lost while it ran, whose attempt the check held back, gets its attempt. */
  #resumeAfterCheck(open: boolean): void {
    if (open || (this.#source === null && this.#retry === null && this.state !== 'live' && !this.#stopped())) {
      this.#later();
    }
  }

  #watchLater(): void {
    this.#watch = this.deps.setTimeout(() => {
      if (this.#closed) {
        return;
      }

      if (this.state === 'live' && this.deps.now() - (this.lastEventAt ?? 0) > WATCHDOG_MS) {
        this.#lost(this.#source);
      }

      this.#watchLater();
    }, WATCH_EVERY_MS);
  }

  /** Signed out, incompatible or another environment: nothing more goes to the server until the page reloads or the operator acts. */
  #stopped(): boolean {
    return this.state === 'signedOut' || this.state === 'incompatible' || this.state === 'otherEnvironment';
  }

  #set(state: ConnectionState): void {
    this.state = state;
    this.since = this.deps.now();
    this.deps.changed();
  }

  #settle(): void {
    for (const waiter of [...this.#waiters]) {
      waiter();
    }
  }
}
