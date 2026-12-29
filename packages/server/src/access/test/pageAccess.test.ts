import { request } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RemoteAccess } from '../pageAccess.js';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { Store } from '../../db/store.js';
import { PAGE_CSP, pageCsp, tailnetPage } from '../pageAccess.js';
import { cookieValue, deviceLabel, knownDevice, pairHtml, signedOutHtml, PAIR_CODE_TRIES, PAIR_MS, PAIR_SCRIPT, pageOrigin, loopbackHost, PageAccess, pageCookie, PAGE_LINK_MS, PAGE_SESSION_MS, PAGE_SESSIONS_KEPT } from '../pageAccess.js';
import { PAGE_ASSETS } from '@volant/web';
import { approvalOf, item, NOW, session, snapshot, triage } from '../../test/viewFixtures.js';
import { until } from '../../test/helpers.js';
import { migrated } from '../../test/migrated.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-page-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the signed-out and pairing pages', () => {
  it('draw at the device width with every text at its set size, which iOS would enlarge in landscape', () => {
    for (const html of [signedOutHtml(), pairHtml(false), pairHtml(true)]) {
      expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
      expect(html).toContain('<style>html{-webkit-text-size-adjust:100%;text-size-adjust:100%}');
    }
  });

  it('say why only in an app on an iOS home screen, which keeps its own sign-in, that it must pair', () => {
    const note = '<p class="app">Home screen apps keep their own sign-in, so pair this app once.</p>';

    expect(pairHtml(false)).toContain(note);
    expect(pairHtml(false)).toContain('.app{display:none}@media (display-mode:standalone){@supports (-webkit-touch-callout:none){.app{display:block}}}');
    expect(signedOutHtml()).not.toContain(note);
  });
});

describe("the page's cookie and the installed app", () => {
  /** A Set-Cookie value's attributes by name, lower-cased, with `true` for a flag. */
  const attributes = (cookie: string): Map<string, string | true> =>
    new Map(cookie.split(';').slice(1).map((part) => part.trim().split('=')).map(([name, value]) => [name!.toLowerCase(), value ?? true] as const));

  it('goes with a top-level navigation from another site, kept across browser sessions, and covers the installed app\'s start URL and scope', () => {
    const page = 'https://pc.tail.ts.net';
    const manifestUrl = `${page}/page/manifest.webmanifest`;
    const manifest = JSON.parse(PAGE_ASSETS['manifest.webmanifest']!.body) as { id: string; start_url: string; scope: string };

    for (const secure of [false, true]) {
      const own = attributes(pageCookie('ab', secure));

      // Lax, not Strict: a top-level GET from another site carries it, and a cross-site fetch or POST does not.
      expect(own.get('samesite')).toBe('Lax');
      expect(own.get('httponly')).toBe(true);
      expect(own.has('secure')).toBe(secure);
      expect(own.has('partitioned')).toBe(false);
      // Kept across browser sessions, as an app started on its own needs.
      expect(own.get('max-age')).toBe(String(PAGE_SESSION_MS / 1000));

      // The app starts, and stays, on the page's origin, under the cookie's path.
      for (const url of [manifest.start_url, manifest.scope, manifest.id]) {
        const resolved = new URL(url, manifestUrl);

        expect(resolved.origin).toBe(page);
        expect(resolved.pathname.startsWith(own.get('path') as string)).toBe(true);
      }
    }

    // Another environment's page's cookie goes only with that page's own requests.
    expect(attributes(pageCookie('ab', true, 'https://laptop.tail.ts.net')).get('samesite')).toBe('Strict');
  });
});

describe('PAIR_SCRIPT', () => {
  // Runs the pairing page's script against a fake for its input, which takes only `input` and `compositionend` listeners, as Android sends no
  // key events: each call sets the value and caret as the browser would before the event, an `input` with its `inputType` and `isComposing`.
  function codeBox() {
    type Event = { inputType?: string; isComposing?: boolean };
    const listeners = new Map<string, (event: Event) => void>();
    const input = {
      value: '',
      selectionStart: 0 as number | null,
      addEventListener(type: string, listener: (event: Event) => void) {
        expect(['input', 'compositionend']).toContain(type);
        listeners.set(type, listener);
      },
      setSelectionRange(start: number, end: number) {
        expect(end).toBe(start);
        input.selectionStart = start;
      },
    };

    runInNewContext(PAIR_SCRIPT, { document: { querySelector: (selector: string) => (selector === 'input[name=code]' ? input : null) } });

    const fire = (type: string, event: Event) => (value: string, caret = value.length) => {
      input.value = value;
      input.selectionStart = caret;
      listeners.get(type)!(event);
      return [input.value, input.selectionStart];
    };
    const type = (value: string, caret = value.length, inputType = 'insertText') => fire('input', { inputType, isComposing: false })(value, caret);

    return Object.assign(type, { composing: fire('input', { inputType: 'insertCompositionText', isComposing: true }), composed: fire('compositionend', {}) });
  }

  it('upper-cases the code and adds the dash once the fourth character is typed', () => {
    const type = codeBox();

    expect(type('abc')).toEqual(['ABC', 3]);
    expect(type('ABCd')).toEqual(['ABCD-', 5]);
    expect(type('ABCD-e')).toEqual(['ABCD-E', 6]);
    expect(type('ABCD-EFGHJ')).toEqual(['ABCD-EFGH', 9]);
    // A dash or space typed after the dash the script put in stays one dash; typed before it, it becomes the dash.
    expect(type('ABCD--')).toEqual(['ABCD-', 5]);
    expect(type('ABCD- ')).toEqual(['ABCD-', 5]);
    expect(codeBox()('abcd-')).toEqual(['ABCD-', 5]);
    expect(codeBox()('abcd ')).toEqual(['ABCD-', 5]);
  });

  it('formats as an Android keyboard types, with no key events, once it ends a composed word, and takes the dash or space that ends it', () => {
    const type = codeBox();

    // A word being composed is the keyboard's: rewriting it can make the keyboard type it again.
    expect(type.composing('a')).toEqual(['a', 1]);
    expect(type.composing('abcde')).toEqual(['abcde', 5]);
    expect(type.composed('abcde')).toEqual(['ABCD-E', 6]);
    // A typed dash ends the word, then is inserted.
    const dash = codeBox();

    expect(dash.composing('abcd')).toEqual(['abcd', 4]);
    expect(dash.composed('abcd')).toEqual(['ABCD-', 5]);
    expect(dash('ABCD--')).toEqual(['ABCD-', 5]);
    expect(dash.composing('ABCD-efgh')).toEqual(['ABCD-efgh', 9]);
    expect(dash.composed('ABCD-efgh')).toEqual(['ABCD-EFGH', 9]);
  });

  it('drops spaces, dashes and other characters from a paste and keeps 8', () => {
    const type = codeBox();

    expect(type(' abcd efgh ', 11, 'insertFromPaste')).toEqual(['ABCD-EFGH', 9]);
    expect(type('a-b c.d_e/f g h j k', 19, 'insertFromPaste')).toEqual(['ABCD-EFGH', 9]);
  });

  it('keeps the caret after the same characters on a backspace or an edit in the middle', () => {
    const type = codeBox();

    // Backspace over the dash the script put in after four characters takes it out, so the next one takes the fourth.
    expect(type('ABCD', 4, 'deleteContentBackward')).toEqual(['ABCD', 4]);
    expect(type('ABC', 3, 'deleteContentBackward')).toEqual(['ABC', 3]);
    // Backspace over the dash between both halves puts it back, the caret before it.
    expect(type('ABCDEFGH', 4, 'deleteContentBackward')).toEqual(['ABCD-EFGH', 4]);
    // Backspace over the character after the dash.
    expect(type('ABCD-FGH', 5, 'deleteContentBackward')).toEqual(['ABCD-FGH', 5]);
    // Backspace over the second character.
    expect(type('ACD-EFGH', 1, 'deleteContentBackward')).toEqual(['ACDE-FGH', 1]);
    // A character typed before the dash pushes the rest along.
    expect(type('ABXCD-EFG', 3)).toEqual(['ABXC-DEFG', 3]);
    expect(type('ABCDX-EFG', 5)).toEqual(['ABCD-XEFG', 6]);
  });

  it('leaves a value it would not change alone', () => {
    const type = codeBox();

    expect(type('ABCD-E', 2)).toEqual(['ABCD-E', 2]);
  });
});

describe('PageAccess', () => {
  let store: Store;

  beforeEach(() => {
    store = migrated.open();
  });

  afterEach(() => {
    store.close();
  });

  it('exchanges a token once, before it expires, for a cookie it then recognizes', () => {
    let now = 1_000;
    const access = new PageAccess(store.access, () => now);
    const token = access.token();
    const cookie = access.exchange(token);

    expect(cookie).toMatch(/^[0-9a-f]{64}$/);
    expect(access.exchange(token)).toBeNull();
    expect(access.allows(`a=1; vc_page=${cookie}`)).toBe(true);
    expect(access.allows('vc_page=forged')).toBe(false);
    expect(access.allows(undefined)).toBe(false);

    const late = access.token();

    now += PAGE_LINK_MS + 1;
    expect(access.exchange(late)).toBeNull();
    expect(access.exchange('never-given')).toBeNull();
  });

  it('remembers a sign-in across a server restart by its hash only, until it goes unused for 30 days, renewing it with use', () => {
    let now = 1_000;
    const first = new PageAccess(store.access, () => now);
    const cookie = first.exchange(first.token())!;
    const hash = createHash('sha256').update(cookie).digest('hex');

    expect(store.access.pageSession(hash)).toMatchObject({ createdAt: 1_000, usedAt: 1_000, host: null, login: null });
    expect(store.access.pageSession(cookie)).toBeNull();

    // A new server reads the same store; its tokens are its own.
    const second = new PageAccess(store.access, () => now);

    now += PAGE_SESSION_MS - 1;
    expect(second.allows(`vc_page=${cookie}`)).toBe(true);
    expect(store.access.pageSession(hash)?.usedAt).toBe(now);
    now += PAGE_SESSION_MS;
    expect(second.allows(`vc_page=${cookie}`)).toBe(true);
    now += PAGE_SESSION_MS + 1;
    expect(second.allows(`vc_page=${cookie}`)).toBe(false);
    expect(store.access.pageSession(hash)).toBeNull();
    // A hash itself, sent as the cookie, is not a sign-in.
    const other = second.exchange(second.token())!;

    expect(second.allows(`vc_page=${createHash('sha256').update(other).digest('hex')}`)).toBe(false);
  });

  it('replaces the sign-in a browser already holds when it signs in again, keeps the 20 used last, and revokes them all', () => {
    let now = 1_000;
    const access = new PageAccess(store.access, () => now);
    const old = access.exchange(access.token())!;
    const renewed = access.exchange(access.token(), `x=1; vc_page=${old}`)!;

    expect(access.allows(`vc_page=${old}`)).toBe(false);
    expect(access.allows(`vc_page=${renewed}`)).toBe(true);

    const cookies = Array.from({ length: PAGE_SESSIONS_KEPT }, () => {
      now += 1;
      return access.exchange(access.token())!;
    });

    expect(access.allows(`vc_page=${renewed}`)).toBe(false);
    expect(cookies.every((cookie) => access.allows(`vc_page=${cookie}`))).toBe(true);
    expect(access.revokeAll()).toBe(PAGE_SESSIONS_KEPT);
    expect(cookies.some((cookie) => access.allows(`vc_page=${cookie}`))).toBe(false);
    expect(pageCookie('ab')).toBe(`vc_page=ab; HttpOnly; SameSite=Lax; Path=/; Max-Age=${PAGE_SESSION_MS / 1000}`);
  });

  it('takes a full name once for a sign-in without one and keeps it', () => {
    let now = 1_000;
    const access = new PageAccess(store.access, () => now);
    const hashOf = (cookie: string) => createHash('sha256').update(cookie).digest('hex');
    // A sign-in made before names were kept has none; one made without a User-Agent has the fallback.
    const unnamed = access.exchange(access.token())!;
    const fallback = access.exchange(access.token(), undefined, undefined, deviceLabel(undefined))!;
    const named = access.exchange(access.token(), undefined, undefined, 'Mac · Safari')!;

    expect([unnamed, fallback, named].map((one) => store.access.pageSession(hashOf(one))?.label)).toEqual(['', 'Unknown device · browser', 'Mac · Safari']);
    // A name that is not full names nothing.
    for (const label of [undefined, '', 'Unknown device · browser', 'Windows · browser', 'Unknown device · Edge']) {
      expect(access.allows(`vc_page=${unnamed}`, undefined, label)).toBe(true);
    }

    expect(store.access.pageSession(hashOf(unnamed))?.label).toBe('');

    for (const one of [unnamed, fallback, named]) {
      expect(access.allows(`vc_page=${one}`, undefined, 'Windows · Edge')).toBe(true);
    }

    expect([unnamed, fallback, named].map((one) => store.access.pageSession(hashOf(one))?.label)).toEqual(['Windows · Edge', 'Windows · Edge', 'Mac · Safari']);
    // Once named, it keeps the name.
    expect(access.allows(`vc_page=${unnamed}`, undefined, 'Linux · Firefox')).toBe(true);
    expect(store.access.pageSession(hashOf(unnamed))?.label).toBe('Windows · Edge');

    // A refused request names nothing: from another origin, or after the sign-in expired.
    const remote = access.exchange(access.token(), undefined, undefined, '')!;
    const elsewhere = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' };

    expect(access.allows(`vc_page=${remote}`, elsewhere, 'Windows · Edge')).toBe(false);
    expect(store.access.pageSession(hashOf(remote))?.label).toBe('');
    now += PAGE_SESSION_MS + 1;
    expect(access.allows(`vc_page=${remote}`, undefined, 'Windows · Edge')).toBe(false);
    expect(store.access.pageSession(hashOf(remote))).toBeNull();
  });

  it('does not recognize a device by a fallback or empty name', () => {
    expect(['Windows · Edge', 'iPhone · Safari', 'Android · Samsung Internet'].map(knownDevice)).toEqual([true, true, true]);
    expect(['', 'Unknown device · browser', 'Unknown device · Chrome', 'Linux · browser'].map(knownDevice)).toEqual([false, false, false, false]);
  });

  it('reads a cookie by its name and answers the loopback names only', () => {
    expect(cookieValue('x=1; vc_page=abc=; y=2', 'vc_page')).toBe('abc=');
    expect(cookieValue('x=1', 'vc_page')).toBeNull();
    expect(loopbackHost('127.0.0.1:5000', 5000)).toBe(true);
    expect(loopbackHost('localhost:5000', 5000)).toBe(true);
    expect(loopbackHost('evil.example:5000', 5000)).toBe(false);
    expect(loopbackHost('127.0.0.1:5001', 5000)).toBe(false);
  });
});

describe('remote access', () => {
  let store: Store;

  beforeEach(() => {
    store = migrated.open();
  });

  afterEach(() => {
    store.close();
  });

  const remote: RemoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
  const proxied = { host: 'pc.tail.ts.net', 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.0.2', 'x-forwarded-host': 'pc.tail.ts.net', 'tailscale-user-login': 'Alex@Example.com' };

  it('takes a request with no proxy header as local by its loopback Host, and a proxied one as remote only from an allowed host and login over HTTPS', () => {
    expect(pageOrigin({ host: '127.0.0.1:5000' }, '127.0.0.1', 5000, remote)).toEqual({ host: null, login: null, origin: 'http://127.0.0.1:5000' });
    expect(pageOrigin({ host: 'localhost:5000' }, '::1', 5000, remote)).toEqual({ host: null, login: null, origin: 'http://localhost:5000' });
    expect(pageOrigin({ host: 'pc.tail.ts.net' }, '127.0.0.1', 5000, remote)).toEqual({ refused: 'The page is served only as 127.0.0.1 or localhost.' });
    expect(pageOrigin(proxied, '127.0.0.1', 5000, remote)).toEqual({ host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' });
    expect(pageOrigin({ ...proxied, host: 'PC.tail.ts.net:443', 'x-forwarded-host': 'PC.tail.ts.net:443' }, '::ffff:127.0.0.1', 5000, remote)).toMatchObject({ host: 'pc.tail.ts.net', origin: 'https://pc.tail.ts.net' });
    // A peer that is not this computer is refused, though the server listens on the loopback only.
    expect(pageOrigin({ host: '127.0.0.1:5000' }, '192.168.1.5', 5000, remote)).toHaveProperty('refused');
    // A proxied request is never local, even when it names the loopback, so a tailnet client cannot pass for this computer.
    expect(pageOrigin({ ...proxied, host: '127.0.0.1:5000', 'x-forwarded-host': '127.0.0.1:5000' }, '127.0.0.1', 5000, remote)).toHaveProperty('refused');
    expect(pageOrigin({ host: '127.0.0.1:5000', forwarded: 'for=1.2.3.4' }, '127.0.0.1', 5000, remote)).toHaveProperty('refused');
    expect(pageOrigin({ ...proxied, host: 'other.tail.ts.net', 'x-forwarded-host': 'other.tail.ts.net' }, '127.0.0.1', 5000, remote)).toEqual({ refused: 'The page is not served under this name. Turn on "Tailscale" or set "Allowed hosts" in Settings › Devices.' });
    expect(pageOrigin({ ...proxied, 'x-forwarded-proto': 'http' }, '127.0.0.1', 5000, remote)).toEqual({ refused: 'The page is served to another device only over HTTPS through tailscale serve.' });
    expect(pageOrigin({ ...proxied, 'x-forwarded-proto': undefined }, '127.0.0.1', 5000, remote)).toHaveProperty('refused');
    expect(pageOrigin({ ...proxied, 'x-forwarded-host': 'evil.example' }, '127.0.0.1', 5000, remote)).toHaveProperty('refused');
    expect(pageOrigin({ ...proxied, 'tailscale-funnel-request': '?1' }, '127.0.0.1', 5000, remote)).toEqual({ refused: 'The page is not served through Tailscale Funnel.' });
    const login = { refused: 'This Tailscale login may not use the page. Set "Allowed logins" in Settings › Devices.' };

    expect(pageOrigin({ ...proxied, 'tailscale-user-login': undefined }, '127.0.0.1', 5000, remote)).toEqual(login);
    expect(pageOrigin({ ...proxied, 'tailscale-user-login': 'mallory@example.com' }, '127.0.0.1', 5000, remote)).toEqual(login);
    // With no login allowed, no remote request is let in.
    expect(pageOrigin(proxied, '127.0.0.1', 5000, { hosts: remote.hosts, logins: [] })).toEqual(login);
  });

  it('gives a pairing link for its remote host only, uses its token or its code once, and binds the sign-in to that host and login', () => {
    let now = 1_000;
    const access = new PageAccess(store.access, () => now);
    const at = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' } as const;
    const local = { host: null, login: null, origin: 'http://127.0.0.1:1' } as const;
    const pairing = access.pair('pc.tail.ts.net');
    const token = new URL(pairing.url).searchParams.get('t')!;

    expect(pairing).toMatchObject({ host: 'pc.tail.ts.net', expiresAt: 1_000 + PAIR_MS });
    expect(pairing.url).toBe(`https://pc.tail.ts.net/page?t=${token}&c=${pairing.code}`);
    expect(pairing.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    // Tried on this computer, a pairing token is refused and used up.
    expect(access.exchange(token, undefined, local, 'x')).toBeNull();
    expect(access.exchange(token, undefined, at, 'x')).toBeNull();
    expect(access.exchangeCode(pairing.code, undefined, at, 'x')).toBeNull();

    const second = access.pair('pc.tail.ts.net');
    const cookie = access.exchangeCode(second.code.toLowerCase().replace('-', ' '), undefined, at, 'Android · Chrome')!;

    expect(cookie).toMatch(/^[0-9a-f]{64}$/);
    expect(access.exchange(new URL(second.url).searchParams.get('t')!, undefined, at, 'x')).toBeNull();
    expect(access.allows(`vc_page=${cookie}`, at)).toBe(true);
    expect(access.allows(`vc_page=${cookie}`, local)).toBe(false);
    expect(access.allows(`vc_page=${cookie}`, { ...at, login: 'other@example.com' })).toBe(false);
    expect(access.allows(`vc_page=${cookie}`, { ...at, host: 'other.tail.ts.net' })).toBe(false);

    // A local token works only on this computer.
    const localToken = access.token();

    expect(access.exchange(localToken, undefined, at, 'x')).toBeNull();

    now += 1;

    const own = access.exchange(access.token(), undefined, local, 'Windows · Edge')!;

    expect(access.allows(`vc_page=${own}`, at)).toBe(false);
    expect(access.allows(`vc_page=${own}`)).toBe(true);
    // A code is never taken on this computer, and expires with its link.
    const third = access.pair('pc.tail.ts.net');

    expect(access.exchangeCode(third.code, undefined, local, 'x')).toBeNull();
    now += PAIR_MS + 1;
    expect(access.exchangeCode(third.code, undefined, at, 'x')).toBeNull();

    const devices = access.devices();

    expect(devices.map((one) => [one.label, one.host, one.login])).toEqual([
      ['Windows · Edge', null, null],
      ['Android · Chrome', 'pc.tail.ts.net', 'alex@example.com'],
    ]);
    expect(devices[1]!.id).toBe(createHash('sha256').update(cookie).digest('hex').slice(0, 8));
    expect(access.revoke('00000000')).toBeNull();
    expect(access.revoke(devices[1]!.id.toUpperCase())).toBe(createHash('sha256').update(cookie).digest('hex'));
    expect(access.allows(`vc_page=${cookie}`, at)).toBe(false);
    expect(access.devices()).toHaveLength(1);
  });

  it('refuses a device turned off, counting no use, keeps its sign-in and name, and lets it in again once turned on', () => {
    let now = 1_000;
    const access = new PageAccess(store.access, () => now);
    const at = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' } as const;
    const cookie = access.exchangeCode(access.pair('pc.tail.ts.net').code, undefined, at, 'Android · Chrome')!;
    const hash = createHash('sha256').update(cookie).digest('hex');
    const id = access.devices()[0]!.id;

    expect(access.find(id)).toBe(hash);
    expect(access.name(hash, '  Work phone  ')).toBe('Work phone');
    access.enable(hash, false);
    now += 2 * 60 * 60_000;
    expect(access.check(`vc_page=${cookie}`, at)).toBe('off');
    expect(access.signIn(`vc_page=${cookie}`, at)).toBeNull();
    expect(access.allows(`vc_page=${cookie}`, at)).toBe(false);
    expect(access.signedIn(hash, at)).toBe(false);
    // A cookie that is not this device's is not called off.
    expect(access.check('vc_page=forged', at)).toBeNull();
    expect(access.devices()).toEqual([expect.objectContaining({ id, label: 'Android · Chrome', name: 'Work phone', enabled: false, usedAt: 1_000 })]);

    access.enable(hash, true);
    expect(access.signIn(`vc_page=${cookie}`, at)).toMatchObject({ hash });
    expect(access.signedIn(hash, at)).toBe(true);
    // An empty name gives it its label again.
    expect(access.name(hash, '   ')).toBeNull();
    expect(access.devices()).toEqual([expect.objectContaining({ id, name: null, enabled: true, usedAt: now })]);
  });

  it('signs a browser in by a handoff link only where it holds no sign-in, keeping one it holds, and answers no Pair a device dialog', () => {
    const paired: string[] = [];
    let now = 1_000;
    const access = new PageAccess(store.access, () => now, (id) => paired.push(id));
    const at = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' } as const;
    const tokenOf = (url: string) => new URL(url).searchParams.get('t')!;
    const link = access.handoff('pc.tail.ts.net');

    expect(new URL(link).origin).toBe('https://pc.tail.ts.net');
    // No sign-in held: nothing kept, and the token signs in, once.
    expect(access.keepsHandoff(tokenOf(link), undefined, at)).toBe(false);
    const cookie = access.exchange(tokenOf(link), undefined, at, 'Windows · Chrome')!;

    expect(access.devices()).toHaveLength(1);
    expect(access.exchange(tokenOf(link), undefined, at)).toBeNull();
    expect(paired).toEqual([]);

    // Held: kept, the token used up, no new sign-in.
    const again = tokenOf(access.handoff('pc.tail.ts.net'));

    expect(access.keepsHandoff(again, `vc_page=${cookie}`, at)).toBe(true);
    expect(access.exchange(again, undefined, at)).toBeNull();
    expect(access.devices()).toHaveLength(1);
    expect(access.allows(`vc_page=${cookie}`, at)).toBe(true);

    // Another host, a login the sign-in was not made for, a turned-off sign-in, an expired or ordinary pairing token: not kept.
    const other = tokenOf(access.handoff('laptop.tail.ts.net'));

    expect(access.keepsHandoff(other, `vc_page=${cookie}`, at)).toBe(false);
    expect(access.keepsHandoff(tokenOf(access.handoff('pc.tail.ts.net')), `vc_page=${cookie}`, { ...at, login: 'other@example.com' })).toBe(false);
    expect(access.keepsHandoff(tokenOf(access.pair('pc.tail.ts.net').url), `vc_page=${cookie}`, at)).toBe(false);
    const late = tokenOf(access.handoff('pc.tail.ts.net'));

    now += PAIR_MS + 1;
    expect(access.keepsHandoff(late, `vc_page=${cookie}`, at)).toBe(false);
    access.enable(createHash('sha256').update(cookie).digest('hex'), false);
    expect(access.keepsHandoff(tokenOf(access.handoff('pc.tail.ts.net')), `vc_page=${cookie}`, at)).toBe(false);
  });

  it("keeps a relayed code's environment and device with the sign-in, signs in only another environment's page with it, and lists, turns and forgets by it", () => {
    const paired: string[] = [];
    const access = new PageAccess(store.access, Date.now, (id) => paired.push(id));
    const at = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' } as const;
    const via = { environment: 'env-m', device: 'abcd1234' };
    const desktop = 'https://desktop.tail.ts.net';

    // Not on this environment's own page, which only Pair a device's code signs in.
    expect(access.exchangeCode(access.pair('pc.tail.ts.net', via).code, undefined, at, 'Android · Chrome')).toBeNull();

    const relayed = access.exchangeCode(access.pair('pc.tail.ts.net', via).code, undefined, at, 'Android · Chrome', desktop)!;
    const byHand = access.exchangeCode(access.pair('pc.tail.ts.net').code, undefined, at, 'iPad · Safari', 'https://laptop.tail.ts.net')!;
    const hashOf = (cookie: string) => createHash('sha256').update(cookie).digest('hex');

    expect(store.access.pageSession(hashOf(relayed))?.via).toEqual(via);
    expect(store.access.pageSession(hashOf(byHand))?.via).toBeNull();
    expect(access.vias()).toEqual([via]);
    expect(access.devices().find((one) => one.id === hashOf(relayed).slice(0, 8))?.via).toEqual(via);
    // Only the code typed by hand completes a Pair a device dialog.
    expect(paired).toEqual([hashOf(byHand).slice(0, 8)]);

    // A relayed code does not replace a turned-off sign-in of that page; Pair a device's code is not held back.
    const header = `vc_page_${createHash('sha256').update(desktop).digest('hex').slice(0, 16)}=${relayed}`;

    expect(access.applyVia(via, 'off')).toEqual([hashOf(relayed)]);
    expect(access.relayedOff(access.pair('pc.tail.ts.net', via).code, header, desktop)).toBe(true);
    expect(access.relayedOff(access.pair('pc.tail.ts.net').code, header, desktop)).toBe(false);
    expect(access.applyVia({ environment: 'env-other', device: 'abcd1234' }, 'gone')).toEqual([]);
    expect(access.applyVia(via, 'on')).toEqual([]);
    expect(store.access.pageSession(hashOf(relayed))?.enabled).toBe(true);
    expect(access.relayedOff(access.pair('pc.tail.ts.net', via).code, header, desktop)).toBe(false);
    expect(access.applyVia(via, 'gone')).toEqual([hashOf(relayed)]);
    expect(access.vias()).toEqual([]);
    expect(store.access.pageSession(hashOf(byHand))).not.toBeNull();
  });

  it(`drops every code given out after ${PAIR_CODE_TRIES} wrong ones`, () => {
    const access = new PageAccess(store.access);
    const at = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' } as const;
    const pairing = access.pair('pc.tail.ts.net');

    for (let wrong = 0; wrong < PAIR_CODE_TRIES; wrong++) {
      expect(access.exchangeCode('AAAA-AAAA', undefined, at, 'x')).toBeNull();
    }

    expect(access.exchangeCode(pairing.code, undefined, at, 'x')).toBeNull();
    expect(access.exchange(new URL(pairing.url).searchParams.get('t')!, undefined, at, 'x')).toBeNull();
    // A new code after that works.
    expect(access.exchangeCode(access.pair('pc.tail.ts.net').code, undefined, at, 'x')).toMatch(/^[0-9a-f]{64}$/);
    expect(pageCookie('ab', true)).toBe(`vc_page=ab; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${PAGE_SESSION_MS / 1000}`);
  });

  it('names the system and browser from a reduced user agent', () => {
    // User-Agent strings as current browsers send them, Chrome's and Edge's reduced to a fixed system and version.
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0')).toBe('Windows · Edge');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36')).toBe('Windows · Chrome');
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36')).toBe('Mac · Chrome');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36')).toBe('Android · Chrome');
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1')).toBe('iPhone · Safari');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0')).toBe('Windows · Firefox');
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0')).toBe('Linux · Firefox');
  });

  it('names a device by its system and browser', () => {
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36')).toBe('Android · Chrome');
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1')).toBe('iPhone · Safari');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0')).toBe('Windows · Edge');
    expect(deviceLabel('Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0')).toBe('Android · Firefox');
    expect(deviceLabel(undefined)).toBe('Unknown device · browser');
  });
});

describe('another page of the tailnet', () => {
  const remote: RemoteAccess = { hosts: ['pc.tail.ts.net', 'alias.example.com'], logins: ['alex@example.com'], machine: { host: 'pc.tail.ts.net', addresses: ['100.64.0.1'] } };
  const through = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' };

  it("is an HTTPS machine name, without a port, in this machine's tailnet domain, from Tailscale's name and not the request's", () => {
    expect(tailnetPage('https://laptop.tail.ts.net', through, remote)).toBe(true);
    expect([
      tailnetPage('https://pc.tail.ts.net', through, remote),
      tailnetPage('http://laptop.tail.ts.net', through, remote),
      tailnetPage('https://laptop.tail.ts.net:8443', through, remote),
      tailnetPage('https://a.b.tail.ts.net', through, remote),
      tailnetPage('https://laptop.example.com', { ...through, host: 'alias.example.com', origin: 'https://alias.example.com' }, remote),
      tailnetPage('https://laptop.tail.ts.net', { host: null, login: null, origin: 'http://127.0.0.1:1' }, remote),
      tailnetPage('https://laptop.tail.ts.net', through, { hosts: remote.hosts, logins: remote.logins }),
      tailnetPage(undefined, through, remote),
    ]).toEqual([false, false, false, false, false, false, false, false]);
  });

  it("lets the page served at a tailnet name load the tailnet's other machines, and keeps the 127.0.0.1 page to its own", () => {
    expect(pageCsp(through, remote)).toContain("connect-src 'self' https://*.tail.ts.net;");
    expect(pageCsp(through, remote)).toContain("img-src 'self' data: blob: https://*.tail.ts.net;");
    expect(pageCsp(through, remote)).toContain("frame-src 'self' https://*.tail.ts.net;");
    expect(pageCsp(through, remote)).toContain("media-src 'self' https://*.tail.ts.net;");
    expect(pageCsp(through, remote)).toContain("script-src 'self' ");
    expect(pageCsp(through, remote)).not.toMatch(/script-src[^;]*tail\.ts\.net/);
    expect(pageCsp({ host: null, login: null, origin: 'http://127.0.0.1:1' }, remote)).toBe(PAGE_CSP);
  });
});
