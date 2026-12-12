import { describe, expect, it } from 'vitest';
import type { Exec } from '@volant/domain/contract/harness';
import { keptWhois, linkCaller, tailscaleWhois } from '../linkCaller.js';
import type { WhoIs } from '../linkCaller.js';
import type { RemoteAccess } from '../pageAccess.js';

const REMOTE: RemoteAccess = { hosts: ['desk.example.ts.net'], logins: ['alex@example.com'], machine: { host: 'desk.example.ts.net', addresses: ['100.64.0.1'] } };
const SERVE = { host: 'desk.example.ts.net', 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.0.2', 'x-forwarded-host': 'desk.example.ts.net', 'tailscale-user-login': 'alex@example.com' };
const LAPTOP: WhoIs = { machine: 'laptop.example.ts.net', tagged: false, login: 'alex@example.com' };
const whoIs = (found: WhoIs | null) => async () => found;

describe('linkCaller', () => {
  it('names an untagged machine by its name and allowed login', async () => {
    expect(await linkCaller(SERVE, '127.0.0.1', REMOTE, whoIs(LAPTOP))).toEqual({ host: 'desk.example.ts.net', machine: 'laptop.example.ts.net', login: 'alex@example.com' });
  });

  it('names a tagged machine, which carries no login, by its name', async () => {
    const { 'tailscale-user-login': _login, ...headers } = SERVE;

    expect(await linkCaller(headers, '127.0.0.1', REMOTE, whoIs({ machine: 'build.example.ts.net', tagged: true, login: null }))).toEqual({ host: 'desk.example.ts.net', machine: 'build.example.ts.net', login: null });
    expect(await linkCaller(SERVE, '127.0.0.1', REMOTE, whoIs({ machine: 'build.example.ts.net', tagged: true, login: null }))).toHaveProperty('refused');
  });

  it.each([
    ['a direct loopback request, without serve', { host: '127.0.0.1:47616' }, '127.0.0.1', LAPTOP],
    ['another peer than the loopback', SERVE, '100.64.0.2', LAPTOP],
    ['a host not allowed', { ...SERVE, host: 'evil.example.com', 'x-forwarded-host': 'evil.example.com' }, '127.0.0.1', LAPTOP],
    ['plain HTTP', { ...SERVE, 'x-forwarded-proto': 'http' }, '127.0.0.1', LAPTOP],
    ['Funnel', { ...SERVE, 'tailscale-funnel-request': '?1' }, '127.0.0.1', LAPTOP],
    ["this machine's own address", { ...SERVE, 'x-forwarded-for': '100.64.0.1' }, '127.0.0.1', LAPTOP],
    ['two forwarded addresses', { ...SERVE, 'x-forwarded-for': '100.64.0.2, 100.64.0.3' }, '127.0.0.1', LAPTOP],
    ['a machine Tailscale does not name', SERVE, '127.0.0.1', null],
    ['a login not allowed', { ...SERVE, 'tailscale-user-login': 'sam@example.com' }, '127.0.0.1', { ...LAPTOP, login: 'sam@example.com' }],
    ["a login other than the machine owner's", SERVE, '127.0.0.1', { ...LAPTOP, login: 'sam@example.com' }],
    ['an untagged machine without a login', { ...SERVE, 'tailscale-user-login': undefined }, '127.0.0.1', LAPTOP],
  ])('refuses %s', async (_name, headers, peer, found) => {
    expect(await linkCaller(headers, peer, REMOTE, whoIs(found))).toHaveProperty('refused');
  });
});

describe('tailscaleWhois', () => {
  const answering = (stdout: string, code = 0): Exec => async () => ({ stdout, stderr: '', code, missing: false }) as never;

  it("reads the node's name, its tags and its owner's login", async () => {
    const cli = { installed: null };

    expect(await tailscaleWhois(answering(JSON.stringify({ Node: { Name: 'Laptop.example.ts.net.', Tags: [] }, UserProfile: { LoginName: 'Alex@example.com' } })), cli, '100.64.0.2')).toEqual(LAPTOP);
    expect(await tailscaleWhois(answering(JSON.stringify({ Node: { Name: 'build.example.ts.net.', Tags: ['tag:server'] }, UserProfile: { LoginName: 'tagged-devices' } })), cli, '100.64.0.3')).toEqual({ machine: 'build.example.ts.net', tagged: true, login: null });
    expect(await tailscaleWhois(answering('', 1), cli, '100.64.0.2')).toBeNull();
    expect(await tailscaleWhois(answering('not json'), cli, '100.64.0.2')).toBeNull();
    expect(await tailscaleWhois(answering('{}'), cli, '100.64.0.2; rm -rf /')).toBeNull();
  });

  it('keeps an answer a minute per address and asks again after a failure', async () => {
    let asked = 0;
    let now = 0;
    const answers: (WhoIs | null)[] = [null, LAPTOP];
    const whois = keptWhois(async () => answers[asked++] ?? null, () => now);

    expect(await whois('100.64.0.2')).toBeNull();
    expect(await whois('100.64.0.2')).toEqual(LAPTOP);
    expect(await whois('100.64.0.2')).toEqual(LAPTOP);
    expect(asked).toBe(2);
    now += 60_001;
    await whois('100.64.0.2');
    expect(asked).toBe(3);
  });
});
