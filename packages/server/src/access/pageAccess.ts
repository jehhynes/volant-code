import { createHash, randomBytes } from 'node:crypto';
import type { AccessQueries, PageDevice, Via } from '../db/access.js';
import type { IncomingHttpHeaders } from 'node:http';
import { PAGE_SCRIPT_HASHES } from '@volant/web';
import { DEVICE_OFF } from '@volant/shared/routes/deviceRoutes';


/** Output queued for a page's console stream beyond this ends the stream, as the holder drops a client that does not read. */
export const CONSOLE_QUEUE_BYTES = 8 * 1024 * 1024;

/** The cookie a page holds once it exchanged its one-time link. */
export const PAGE_COOKIE = 'vc_page';
/** How long a page link can be opened. */
export const PAGE_LINK_MS = 2 * 60_000;
/** A sign-in not used for this long is forgotten; also the cookie's Max-Age, renewed each time the page loads. */
export const PAGE_SESSION_MS = 30 * 24 * 60 * 60_000;
/** The most sign-ins kept; the one used longest ago is dropped past it. */
export const PAGE_SESSIONS_KEPT = 20;
/** How often a sign-in's latest use is written to the store. */
const PAGE_SESSION_TOUCH_MS = 60 * 60_000;

/** How long a pairing link and its code can be used. */
export const PAIR_MS = 5 * 60_000;
/** Wrong pairing codes after which every code given out is dropped, so a code cannot be guessed. */
export const PAIR_CODE_TRIES = 10;
/** The letters a pairing code is made of: no 0, 1, I or O, which read alike. */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Where the page's sign-ins are kept: the store's access queries, by each cookie's SHA-256. */
export type PageSessions = Pick<AccessQueries, 'pageSession' | 'pageSessions' | 'savePageSession' | 'renamePageSession' | 'setPageSessionName' | 'setPageSessionEnabled' | 'deletePageSessions' | 'trimPageSessions'>;

/**
 * The cookie that holds a sign-in: `vc_page` for this environment's own page, and for another environment's page at `pageOrigin` a name of
 * its own, so a device signed in to both keeps both.
 */
export function pageCookieName(pageOrigin: string | null): string {
  return pageOrigin === null ? PAGE_COOKIE : `${PAGE_COOKIE}_${createHash('sha256').update(pageOrigin).digest('hex').slice(0, 16)}`;
}

/**
 * The Set-Cookie value that signs a browser in with a cookie value, for this environment's own page or another's at `pageOrigin`; `Secure` for
 * a device that reaches the page through a remote host, which is always HTTPS. The own page's cookie is `SameSite=Lax`, so a navigation from
 * another site carries it, as Chrome on Android is reported to make an installed app's launch; the server takes it from such a navigation
 * only for the page itself, and refuses a `POST` from another origin by its `Origin`. Another page's cookie goes only with that page's own
 * requests, so it stays `Strict`.
 */
export function pageCookie(value: string, secure = false, pageOrigin: string | null = null): string {
  return `${pageCookieName(pageOrigin)}=${value}; HttpOnly;${secure ? ' Secure;' : ''} SameSite=${pageOrigin === null ? 'Lax' : 'Strict'}; Path=/; Max-Age=${PAGE_SESSION_MS / 1000}`;
}

/**
 * The Cookie header a request's sign-in is read from: none for a request a navigation from another site makes (`Sec-Fetch-Site: cross-site`),
 * as `SameSite=Strict` would send, except `GET /page/`, the installed app's launch, which the `Lax` cookie is for.
 */
export function pageCookieHeader(headers: IncomingHttpHeaders, method: string | undefined, path: string): string | undefined {
  return headers['sec-fetch-site'] === 'cross-site' && !(method === 'GET' && path === '/page/') ? undefined : headers.cookie;
}

/** The sign-in a request uses: its stored key, its cookie's value, and the other environment's page it serves, null for this one's. */
export interface PageSignIn {
  hash: string;
  value: string;
  pageOrigin: string | null;
}

/**
 * Whether `asked`, a request's `Origin`, is another page in this environment's tailnet, reached through a remote host: `https://`, no port,
 * and one machine name in the domain of this machine's Tailscale name, such as `https://laptop.example.ts.net` for `desktop.example.ts.net`.
 */
export function tailnetPage(asked: string | undefined, origin: PageOrigin, remote: RemoteAccess): asked is string {
  return origin.host !== null && asked !== origin.origin && tailnetOrigin(asked, remote);
}

/** Whether `asked` is `https://`, no port, and one machine name in the domain of this machine's Tailscale name. */
export function tailnetOrigin(asked: string | undefined, remote: RemoteAccess): asked is string {
  const domain = tailnetDomain(remote);
  const match = asked === undefined || domain === null ? null : /^https:\/\/[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.(.+)$/.exec(asked);

  return match !== null && match[2] === domain;
}

/** The names the page also answers as through `tailscale serve`, and the Tailscale logins a request through them must carry. */
export interface RemoteAccess {
  hosts: readonly string[];
  logins: readonly string[];
  /** This machine as Tailscale names it, once it answered: its name, whose domain is its tailnet's, and its Tailscale addresses. */
  machine?: { host: string; addresses: readonly string[] } | undefined;
}

/** This machine's tailnet's domain, such as `example.ts.net`, from its Tailscale name; null before Tailscale named it. */
export function tailnetDomain(remote: RemoteAccess): string | null {
  const host = remote.machine?.host ?? '';

  return host.includes('.') ? host.slice(host.indexOf('.') + 1) : null;
}

/**
 * Whether a request through `tailscale serve` came from this machine itself: `X-Forwarded-For`, which serve sets from the connection, names one
 * address, and it is one of this machine's Tailscale addresses. Anything missing or ambiguous is not.
 */
export function fromThisMachine(headers: IncomingHttpHeaders, remote: RemoteAccess): boolean {
  const forwarded = headers['x-forwarded-for'];

  return typeof forwarded === 'string' && !forwarded.includes(',') && (remote.machine?.addresses ?? []).includes(forwarded.trim());
}

/**
 * Where a page request came from: this computer, with no host or login, or a remote host through `tailscale serve` with the login Tailscale
 * named; `origin` is the `Origin` the page's posts must carry.
 */
export type PageOrigin = { host: null; login: null; origin: string } | { host: string; login: string; origin: string };

/** A request from this computer, where a sign-in is checked when no origin is named. */
const LOCAL_ORIGIN: PageOrigin = { host: null, login: null, origin: '' };

/** Headers only a proxy adds: a request with any of them came through one, so it is never taken as this computer's own. */
const PROXY_HEADERS = ['forwarded', 'via', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-real-ip', 'tailscale-user-login', 'tailscale-user-name', 'tailscale-user-profile-pic', 'tailscale-funnel-request', 'tailscale-headers-info', 'tailscale-app-capabilities'];

/** Whether a socket's peer address is this computer's loopback. */
function loopbackPeer(address: string | undefined): boolean {
  return address !== undefined && (/^127\./.test(address) || address === '::1' || /^::ffff:127\./.test(address));
}

/**
 * Where a page request came from, or why it is refused. The server listens on 127.0.0.1 only, so every request
 * comes from this computer, a proxy such as `tailscale serve` included. A request with no proxy header is this computer's own and must name
 * `127.0.0.1:<port>` or `localhost:<port>`, against DNS rebinding. One with a proxy header must name an allowed remote host, as HTTPS, not as a
 * Funnel request, and carry an allowed `Tailscale-User-Login`, which `tailscale serve` sets from the device's owner and removes when a client
 * sends it.
 */
export function pageOrigin(headers: IncomingHttpHeaders, peer: string | undefined, port: number, remote: RemoteAccess): PageOrigin | { refused: string } {
  const host = headers.host;

  if (!loopbackPeer(peer)) {
    return { refused: 'The page is served only through this computer.' };
  }

  if (!PROXY_HEADERS.some((name) => headers[name] !== undefined)) {
    return loopbackHost(host, port) ? { host: null, login: null, origin: `http://${host}` } : { refused: 'The page is served only as 127.0.0.1 or localhost.' };
  }

  const name = (host ?? '').toLowerCase().replace(/:443$/, '');
  const login = headers['tailscale-user-login'];

  if (!remote.hosts.includes(name)) {
    return { refused: 'The page is not served as this name. Turn on Tailscale or set Allowed hosts in Settings › Devices.' };
  }

  if (headers['x-forwarded-proto'] !== 'https' || (headers['x-forwarded-host'] !== undefined && headers['x-forwarded-host'] !== host)) {
    return { refused: 'The page is served to another device only over HTTPS through tailscale serve.' };
  }

  if (headers['tailscale-funnel-request'] !== undefined) {
    return { refused: 'The page is not served through Tailscale Funnel.' };
  }

  if (typeof login !== 'string' || !remote.logins.includes(login.toLowerCase())) {
    return { refused: 'This Tailscale login may not use the page. Set Allowed logins in Settings › Devices.' };
  }

  return { host: name, login: login.toLowerCase(), origin: `https://${name}` };
}

/** A short name for the device a browser runs on, from its User-Agent: its system and its browser, such as "Android · Chrome". */
export function deviceLabel(agent: string | undefined): string {
  const text = agent ?? '';
  const system = /iPhone/.test(text) ? 'iPhone' : /iPad/.test(text) ? 'iPad' : /Android/.test(text) ? 'Android' : /CrOS/.test(text) ? 'ChromeOS' : /Windows/.test(text) ? 'Windows' : /Macintosh|Mac OS X/.test(text) ? 'Mac' : /Linux/.test(text) ? 'Linux' : 'Unknown device';
  const browser = /Edg(A|iOS)?\//.test(text) ? 'Edge' : /SamsungBrowser/.test(text) ? 'Samsung Internet' : /Firefox\/|FxiOS/.test(text) ? 'Firefox' : /Chrome\/|CriOS/.test(text) ? 'Chrome' : /Safari\//.test(text) ? 'Safari' : 'browser';

  return `${system} · ${browser}`;
}

/** Whether `deviceLabel` recognized both the system and the browser in a name: false for none, as a sign-in made before names were kept has. */
export function knownDevice(label: string): boolean {
  return label !== '' && !label.startsWith('Unknown device') && !label.endsWith(' · browser');
}

/**
 * A remembered sign-in as the device list shows it: its ID, the start of its hash, its device, when it was made and last used, the name the
 * operator gave it (null for its label) and whether it may use the page.
 */
export interface PageDeviceView extends PageDevice {
  id: string;
  pageOrigin: string | null;
  via: Via | null;
  createdAt: number;
  usedAt: number;
  name: string | null;
  enabled: boolean;
}


/** A pairing link's parts: its URL on the remote host, its code, and when both stop working. */
export interface PagePairing {
  url: string;
  code: string;
  host: string;
  expiresAt: number;
}

function hashOf(cookie: string): string {
  return createHash('sha256').update(cookie).digest('hex');
}

/**
 * The web page's credential: a one-time token in a link, which the page exchanges for a cookie it
 * cannot read. Tokens live in the server's memory; a pairing token, for a remote host, also has a short code to type in its place. Each cookie is a
 * remembered sign-in for one device, kept in the store as its hash only with where it was made, so it outlives a server restart until it goes unused
 * for `PAGE_SESSION_MS` or is revoked, and it works only from where it was made: this computer, or the remote host and login it was paired through.
 */
export class PageAccess {
  // Each token's expiry and, for a pairing token, its remote host, its code and, for one relayed, where from; `handoff` or `opens` for one `handoff` or `opener` gave.
  readonly #tokens = new Map<string, { until: number; host: string | null; code: string | null; via: Via | null; handoff?: true; opens?: true }>();
  readonly #codes = new Map<string, string>();
  #wrongCodes = 0;

  constructor(
    private readonly sessions: PageSessions,
    private readonly now: () => number = Date.now,
    /** A device paired through a pairing link or code given here, by its ID; not one relayed through another environment. */
    private readonly paired: (id: string) => void = () => {},
  ) {}

  #prune(): void {
    for (const [old, entry] of this.#tokens) {
      if (entry.until < this.now()) {
        this.#drop(old);
      }
    }
  }

  #drop(token: string): void {
    const code = this.#tokens.get(token)?.code ?? null;

    this.#tokens.delete(token);

    if (code !== null) {
      this.#codes.delete(code);
    }
  }

  /** A new one-time token for this computer, good for `PAGE_LINK_MS`. */
  token(): string {
    this.#prune();

    const token = randomBytes(32).toString('hex');

    this.#tokens.set(token, { until: this.now() + PAGE_LINK_MS, host: null, code: null, via: null });
    return token;
  }

  /**
   * A new pairing link for a device on `host`, a remote host: a one-time token and its code, good for `PAIR_MS`; using either uses up both. A
   * code relayed to another environment's page carries `via`, which the sign-in keeps.
   */
  pair(host: string, via: Via | null = null): PagePairing {
    this.#prune();

    const token = randomBytes(32).toString('hex');
    let code = '';

    do {
      code = [...randomBytes(8)].map((byte) => CODE_LETTERS[byte % CODE_LETTERS.length]).join('');
    } while (this.#codes.has(code));

    const until = this.now() + PAIR_MS;

    const shown = `${code.slice(0, 4)}-${code.slice(4)}`;

    this.#tokens.set(token, { until, host, code, via });
    this.#codes.set(code, token);
    // `c` carries the code for another environment's page that scans the QR code; signing in by the link reads only `t`.
    return { url: `https://${host}/page?t=${token}&c=${shown}`, code: shown, host, expiresAt: until };
  }

  /** A new one-time token for this computer's page, good for `PAGE_LINK_MS`, that the tray opens (`opens`). */
  opener(): string {
    this.#prune();

    const token = randomBytes(32).toString('hex');

    this.#tokens.set(token, { until: this.now() + PAGE_LINK_MS, host: null, code: null, via: null, opens: true });
    return token;
  }

  /** Whether `token` is an unexpired token `opener` gave, which this uses up. */
  opens(token: string): boolean {
    const entry = this.#tokens.get(token);

    if (entry?.opens !== true || entry.until < this.now()) {
      return false;
    }

    this.#drop(token);
    return true;
  }

  /**
   * A one-time link that takes this computer's browser to its page at `host`, its own tailnet name, good for `PAIR_MS`: it signs the browser in
   * there unless the browser already holds a sign-in there (`keepsHandoff`). It has no code, and answers no Pair a device dialog.
   */
  handoff(host: string): string {
    this.#prune();

    const token = randomBytes(32).toString('hex');

    this.#tokens.set(token, { until: this.now() + PAIR_MS, host, code: null, via: null, handoff: true });
    return `https://${host}/page?t=${token}`;
  }

  /**
   * Whether `token` is an unexpired handoff link for where the request came from while the request's Cookie header holds a valid, turned-on sign-in
   * there: the token is then used up and the sign-in kept, so opening the link again makes no new sign-in.
   */
  keepsHandoff(token: string, header: string | undefined, origin: PageOrigin, label?: string): boolean {
    const entry = this.#tokens.get(token);

    if (entry?.handoff !== true || entry.until < this.now() || entry.host !== origin.host || this.signIn(header, origin, label) === null) {
      return false;
    }

    this.#drop(token);
    return true;
  }

  /**
   * A new cookie value for a token not used yet and not expired, given out for where the request came from, which it uses up; null otherwise.
   * The sign-in the request's Cookie header already holds is forgotten, so signing in again leaves no old cookie valid. A relayed code signs in
   * only another environment's page, the one it was relayed for.
   */
  exchange(token: string, header?: string, origin: PageOrigin = LOCAL_ORIGIN, label = '', pageOrigin: string | null = null): string | null {
    const entry = this.#tokens.get(token);

    this.#drop(token);

    if (entry === undefined || entry.until < this.now() || entry.host !== origin.host || (entry.via !== null && pageOrigin === null)) {
      return null;
    }

    const previous = cookieValue(header, pageCookieName(pageOrigin));

    if (previous !== null) {
      this.sessions.deletePageSessions(hashOf(previous));
    }

    const cookie = randomBytes(32).toString('hex');

    this.sessions.savePageSession(hashOf(cookie), this.now(), { label, host: origin.host, login: origin.login, pageOrigin, via: entry.via });
    this.sessions.trimPageSessions(this.now() - PAGE_SESSION_MS, PAGE_SESSIONS_KEPT);

    // A sign-in relayed through another environment, or made by a handoff link, answers no Pair a device dialog here.
    if (entry.host !== null && entry.via === null && entry.handoff !== true) {
      this.paired(deviceId(hashOf(cookie)));
    }

    return cookie;
  }

  /**
   * A typed pairing code, in any case and with or without its dash, exchanged as its token is, only through a remote host; null for a wrong one.
   * After `PAIR_CODE_TRIES` wrong codes every code given out is dropped, its link with it.
   */
  exchangeCode(code: string, header: string | undefined, origin: PageOrigin, label: string, pageOrigin: string | null = null): string | null {
    const token = origin.host === null ? undefined : this.#codes.get(code.toUpperCase().replace(/[^A-Z0-9]/g, ''));

    if (token === undefined) {
      if (++this.#wrongCodes >= PAIR_CODE_TRIES) {
        this.#wrongCodes = 0;

        for (const one of [...this.#codes.values()]) {
          this.#drop(one);
        }
      }

      return null;
    }

    return this.exchange(token, header, origin, label, pageOrigin);
  }

  /**
   * Whether `code` is a relayed code while the Cookie header holds a sign-in for the page at `pageOrigin` whose device is turned off: such a code
   * does not replace it, so a device turned off cannot undo it through a relay. Uses nothing up.
   */
  relayedOff(code: string, header: string | undefined, pageOrigin: string): boolean {
    const token = this.#codes.get(code.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    const held = cookieValue(header, pageCookieName(pageOrigin));
    const session = held === null ? null : this.sessions.pageSession(hashOf(held));

    return token !== undefined && this.#tokens.get(token)?.via != null && session !== null && !session.enabled;
  }

  /**
   * Whether a request's Cookie header carries a sign-in this server gave out, not revoked and used within `PAGE_SESSION_MS`, made where the request
   * comes from, which counts as a use. A sign-in whose name does not say its system and browser, as one made before names were kept, takes
   * `label` when that one does; a full name stays.
   */
  allows(header: string | undefined, origin: PageOrigin = LOCAL_ORIGIN, label?: string, asked?: string): boolean {
    return this.signIn(header, origin, label, asked) !== null;
  }

  /** The sign-in a request uses, as `check` finds it, or null, for a device turned off too. */
  signIn(header: string | undefined, origin: PageOrigin = LOCAL_ORIGIN, label?: string, asked?: string, keyOwner?: string | null): PageSignIn | null {
    const found = this.check(header, origin, label, asked, keyOwner);

    return found === 'off' ? null : found;
  }

  /**
   * The sign-in a request uses, as `allows` checks it, or null. A request whose `Origin` (`asked`) is another page's uses only the cookie named
   * for that page, given out for it. One without `Origin` that names a page key's stream (`keyOwner`, the stored key of the sign-in that opened
   * it), as a picture, media or a download on another environment's page, uses the cookie that holds that sign-in when it carries it. Any
   * other uses this environment's own page's cookie alone, and the key's check then refuses a key another sign-in holds. A valid sign-in whose
   * device Devices turned off is `off`, with no use counted.
   */
  check(header: string | undefined, origin: PageOrigin = LOCAL_ORIGIN, label?: string, asked?: string, keyOwner?: string | null): PageSignIn | 'off' | null {
    if (asked !== undefined && asked !== origin.origin) {
      return this.#valid(cookieValue(header, pageCookieName(asked)), pageCookieName(asked), origin, label, asked);
    }

    if (asked === undefined && keyOwner != null) {
      const name = cookieNames(header).find((one) => one.startsWith(PAGE_COOKIE) && hashOf(cookieValue(header, one) ?? '') === keyOwner);

      if (name !== undefined) {
        return this.#valid(cookieValue(header, name), name, origin, label, undefined);
      }
    }

    return this.#valid(cookieValue(header, PAGE_COOKIE), PAGE_COOKIE, origin, label, null);
  }

  /** The sign-in a cookie holds when it is valid for where the request comes from and the page it serves, counting a use; `off` for a device turned off; null otherwise. */
  #valid(given: string | null, name: string, origin: PageOrigin, label: string | undefined, pageOrigin: string | null | undefined): PageSignIn | 'off' | null {
    if (given === null || !/^[0-9a-f]{64}$/.test(given)) {
      return null;
    }

    const hash = hashOf(given);
    const session = this.sessions.pageSession(hash);
    const now = this.now();

    // A cookie holds only the sign-in given out under its name, for the page it serves.
    if (session === null || session.host !== origin.host || session.login !== origin.login || pageCookieName(session.pageOrigin) !== name || (pageOrigin !== undefined && session.pageOrigin !== pageOrigin)) {
      return null;
    }

    if (now - session.usedAt > PAGE_SESSION_MS) {
      this.sessions.deletePageSessions(hash);
      return null;
    }

    if (!session.enabled) {
      return 'off';
    }

    if (now - session.usedAt >= PAGE_SESSION_TOUCH_MS) {
      this.sessions.savePageSession(hash, now);
    }

    if (label !== undefined && !knownDevice(session.label) && knownDevice(label)) {
      this.sessions.renamePageSession(hash, session.label, label);
    }

    return { hash, value: given, pageOrigin: session.pageOrigin };
  }

  /**
   * The stored key of the sign-in a Cookie header's cookie for this environment's own page, or for another's at `pageOrigin`, names, whether or
   * not it is valid, or null for none.
   */
  sessionOf(header: string | undefined, pageOrigin: string | null = null): string | null {
    const given = cookieValue(header, pageCookieName(pageOrigin));

    return given === null ? null : hashOf(given);
  }

  /** The remembered sign-ins, the one used last first, each with its ID, the first 8 characters of its hash. */
  devices(): PageDeviceView[] {
    return this.sessions.pageSessions().map(({ hash, label, host, login, pageOrigin, via, createdAt, usedAt, name, enabled }) => ({ id: deviceId(hash), label, host, login, pageOrigin, via, createdAt, usedAt, name, enabled }));
  }

  /** The sign-ins a cookie could still use, within the lifetime `#valid` checks, as `devices` lists them; reading them counts as no use. */
  liveDevices(): PageDeviceView[] {
    const now = this.now();

    return this.devices().filter((one) => now - one.usedAt <= PAGE_SESSION_MS);
  }

  /** The environments and device IDs the relayed sign-ins came through, each once. */
  vias(): Via[] {
    const seen = new Map<string, Via>();

    for (const { via } of this.sessions.pageSessions()) {
      if (via !== null) {
        seen.set(`${via.environment}\n${via.device}`, via);
      }
    }

    return [...seen.values()];
  }

  /**
   * Follows the relaying environment's Devices list for the sign-ins relayed through it for one device: `on` turns them on, `off` turns them
   * off and `gone` forgets them. Answers the stored keys of those turned off or forgotten, whose open pages end.
   */
  applyVia(via: Via, state: 'on' | 'off' | 'gone'): string[] {
    const matching = this.sessions.pageSessions().filter((one) => one.via?.environment === via.environment && one.via.device === via.device);
    const ended: string[] = [];

    for (const one of matching) {
      if (state === 'gone') {
        this.sessions.deletePageSessions(one.hash);
        ended.push(one.hash);
      } else if (one.enabled !== (state === 'on')) {
        this.sessions.setPageSessionEnabled(one.hash, state === 'on');

        if (state === 'off') {
          ended.push(one.hash);
        }
      }
    }

    return ended;
  }

  /** The stored key of the one sign-in with this ID, or null when none or several have it. */
  find(id: string): string | null {
    const found = this.sessions.pageSessions().filter((one) => deviceId(one.hash) === id.toLowerCase());

    return found.length === 1 ? found[0]!.hash : null;
  }

  /** Forgets the sign-in with this ID; answers its stored key, or null when no one sign-in has it. */
  revoke(id: string): string | null {
    const hash = this.find(id);

    if (hash !== null) {
      this.sessions.deletePageSessions(hash);
    }

    return hash;
  }

  /** Gives the device of the sign-in with this stored key a name, trimmed, or its label again for an empty one; answers the name kept. */
  name(hash: string, name: string): string | null {
    const kept = name.trim() === '' ? null : name.trim();

    this.sessions.setPageSessionName(hash, kept);
    return kept;
  }

  /** Turns the device of the sign-in with this stored key on or off; one turned off keeps its sign-in but may not use the page. */
  enable(hash: string, enabled: boolean): void {
    this.sessions.setPageSessionEnabled(hash, enabled);
  }

  /**
   * Whether the sign-in with this stored key is still one this server gave out, turned on, made where `origin` names and used within `PAGE_SESSION_MS`, as
   * `allows` checks a request's, without counting a use.
   */
  signedIn(hash: string, origin: PageOrigin): boolean {
    const session = this.sessions.pageSession(hash);

    return session !== null && session.enabled && session.host === origin.host && session.login === origin.login && this.now() - session.usedAt <= PAGE_SESSION_MS;
  }

  /** Forgets every sign-in, so every browser needs a new link; answers how many there were. */
  revokeAll(): number {
    return this.sessions.deletePageSessions();
  }
}

/** A sign-in's ID in the device list: the first 8 characters of its stored hash, which tells nothing of the cookie. */
export function deviceId(hash: string): string {
  return hash.slice(0, 8);
}

/** The page's files a browser fetches without its cookie, for installing the page and for the offline page; none holds anything private. */
export const PUBLIC_PAGE_FILES = new Set(['manifest.webmanifest', 'sw.js', 'favicon.ico']);

/** Whether a file under /page/ is served without a sign-in: a public file, or an icon of the set's, `icons/<name>.png`. */
export function publicPageFile(name: string): boolean {
  return PUBLIC_PAGE_FILES.has(name) || /^icons\/[a-z0-9-]+\.png$/.test(name);
}

/** A page that says only why the browser may not use Volant Code: `title`, then `body`, which is HTML. */
function noticeHtml(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark light"><meta name="theme-color" content="#191a1b" media="(prefers-color-scheme: dark)"><meta name="theme-color" content="#fafafd" media="(prefers-color-scheme: light)"><title>Volant Code</title><style>html{-webkit-text-size-adjust:100%;text-size-adjust:100%}body{margin:0;display:grid;place-items:center;min-height:100vh;background:#191a1b;color:#bfbfbf;font:14px system-ui,sans-serif}main{max-width:28rem;padding:24px}h1{font-size:18px;font-weight:600;margin:0 0 8px}@media (prefers-color-scheme:light){body{background:#fafafd;color:#202020}}</style></head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;
}

/** What `/page/` answers a browser that is not signed in. */
export const SIGNED_OUT_HTML = noticeHtml('Not signed in', 'This browser is not signed in to Volant Code. Open the page with a link from <code>server.js web</code>.');

/** What `/page/` answers a device turned off in Devices, which keeps its sign-in. */
export const DEVICE_OFF_HTML = noticeHtml('Turned off', `${DEVICE_OFF} Turn it on there, then reload this page.`);

/**
 * The pairing page's script: it upper-cases the code, drops all but letters and digits, keeps 8 and puts the dash after the fourth, once four
 * are typed unless one was deleted, keeping the caret after the same letters. So a typed dash or space, a paste, or a backspace over the dash
 * works, and the dash need not be typed. It formats on `input` and `compositionend`, as Android keyboards send no key events and compose each
 * word, and leaves a word being composed to the keyboard, since rewriting it there can make the keyboard type it again.
 */
export const PAIR_SCRIPT = "(()=>{const input=document.querySelector('input[name=code]');const clean=(text)=>text.toUpperCase().replace(/[^A-Z0-9]/g,'');const format=(event)=>{const deleting=/^delete/.test(event.inputType??'');const caret=input.selectionStart??input.value.length;const before=Math.min(clean(input.value.slice(0,caret)).length,8);const code=clean(input.value).slice(0,8);const value=code.length>4||(code.length===4&&!deleting)?code.slice(0,4)+'-'+code.slice(4):code;if(event.isComposing||value===input.value)return;input.value=value;const at=before>4||(before===4&&!deleting)?before+1:before;input.setSelectionRange(at,at);};input.addEventListener('input',format);input.addEventListener('compositionend',format);})();";

/** The CSP of the pairing page: its own styles, its one script and a form that asks only this origin. */
export const PAIR_CSP = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(PAIR_SCRIPT).digest('base64')}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

/**
 * What a remote host answers a device that is not signed in: a form that sends a pairing code to `/page`, and
 * after a wrong or expired one, says so. In an app added to an iOS home screen, which keeps cookies apart from Safari's (`-webkit-touch-callout`
 * is iOS's alone), it says why the app asks to pair again.
 */
export function pairHtml(wrong: boolean): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark light"><meta name="theme-color" content="#191a1b" media="(prefers-color-scheme: dark)"><meta name="theme-color" content="#fafafd" media="(prefers-color-scheme: light)"><title>Volant Code</title><style>html{-webkit-text-size-adjust:100%;text-size-adjust:100%}body{margin:0;display:grid;place-items:center;min-height:100vh;background:#191a1b;color:#bfbfbf;font:16px system-ui,sans-serif}main{max-width:24rem;padding:24px}h1{font-size:20px;font-weight:600;margin:0 0 8px}p{line-height:1.4}.wrong{color:#f48771}input,button{font:inherit;font-size:20px;padding:10px 12px;border-radius:4px;box-sizing:border-box;width:100%;margin-top:8px}input{background:#121314;color:#bfbfbf;border:1px solid #333536;text-transform:uppercase;letter-spacing:2px}button{background:#2f5eea;color:#ffffff;border:0}button:active{opacity:.7}.app{display:none}@media (display-mode:standalone){@supports (-webkit-touch-callout:none){.app{display:block}}}@media (prefers-color-scheme:light){body{background:#fafafd;color:#202020}.wrong{color:#ad0707}input{background:#ffffff;color:#202020;border-color:#d8d8d8}}</style></head><body><main><h1>Pair this device</h1><p>On the computer that runs Volant Code, open the web page's Settings › Devices › Pair a device…, and scan its code, or type the code it shows here.</p><p class="app">Home screen apps keep their own sign-in, so pair this app once.</p>${wrong ? '<p class="wrong" role="alert">That code is wrong or has expired. Get a new one from Pair a device.</p>' : ''}<form method="get" action="/page"><input name="code" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" inputmode="text" enterkeyhint="go" placeholder="ABCD-EFGH" aria-label="Pairing code" required><button type="submit">Pair</button></form></main><script>${PAIR_SCRIPT}</script></body></html>`;
}

/** The names of a Cookie header's cookies. */
function cookieNames(header: string | undefined): string[] {
  return (header ?? '').split(';').map((part) => part.trim().split('=')[0]!).filter((name) => name !== '');
}

/** A cookie's value from a Cookie header, or null. */
export function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');

    if (key === name) {
      return value.join('=');
    }
  }

  return null;
}

/** The page's own CSP: its own scripts and its inline boot script by hash, styles and fonts, its artifact frames from this origin, and no network beyond the server. */
export const PAGE_CSP = "default-src 'self'; script-src 'self' " + PAGE_SCRIPT_HASHES.join(' ') + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; font-src 'self' data:; frame-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * The page's CSP where it is served: on a remote host, its streams, reads, pictures, media and artifact frames may also come from the other
 * machines of this machine's tailnet, the environments the page reaches; this computer's `127.0.0.1` page reaches only its own.
 */
export function pageCsp(origin: PageOrigin, remote: RemoteAccess): string {
  const domain = tailnetDomain(remote);

  if (origin.host === null || domain === null) {
    return PAGE_CSP;
  }

  const others = `https://*.${domain}`;

  return PAGE_CSP.replace(/(img-src|media-src|frame-src|connect-src) ([^;]+)/g, `$1 $2 ${others}`);
}

/** Whether a request's Host header names this server on the loopback, so a page reached through another name (DNS rebinding) is refused. */
export function loopbackHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}
