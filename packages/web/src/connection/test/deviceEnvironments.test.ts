import { describe, expect, it } from 'vitest';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import { ENVIRONMENTS_KEY, environmentAddress, keepEnvironments, keptEnvironments, pairEnvironment, pairingLink } from '../deviceEnvironments.js';
import { otherEnvironment, ownEnvironment } from '../environment.js';

const timers = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };
const storage = () => {
  const kept = new Map<string, string>();

  return { kept, read: (key: string) => kept.get(key) ?? null, write: (key: string, value: string) => void kept.set(key, value) };
};

describe("the device's environments (deviceEnvironments.ts)", () => {
  it('reads an address the operator types as an HTTPS origin, and refuses anything else', () => {
    expect(['laptop.example.ts.net', 'https://laptop.example.ts.net/', ' https://laptop.example.ts.net/page/ '].map(environmentAddress)).toEqual(Array(3).fill('https://laptop.example.ts.net'));
    expect(['http://laptop.example.ts.net', 'https://laptop.example.ts.net:8443', 'https://laptop.example.ts.net/other', 'https://a@laptop.example.ts.net', 'https://laptop.example.ts.net/?x=1', ''].map(environmentAddress)).toEqual(Array(6).fill(null));
  });

  it("reads a pairing link's environment address and code, and nothing from another link", () => {
    expect(pairingLink(`https://laptop.example.ts.net/page?t=${'a'.repeat(64)}&c=ABCD-EFGH`)).toEqual({ address: 'https://laptop.example.ts.net', code: 'ABCD-EFGH' });
    expect(
      [
        `https://laptop.example.ts.net/page?t=${'a'.repeat(64)}`,
        'http://laptop.example.ts.net/page?c=ABCD-EFGH',
        'https://laptop.example.ts.net:8443/page?c=ABCD-EFGH',
        'https://laptop.example.ts.net/page?c=%20',
        'otpauth://totp/acme?c=ABCD-EFGH',
        'ABCD-EFGH',
      ].map(pairingLink),
    ).toEqual(Array(6).fill(null));
  });

  it('keeps the environments added, by address and paired ID, never the page\'s own, and reads none from another form', () => {
    const device = storage();
    const own = ownEnvironment({ origin: 'https://pc.example.ts.net', hostname: 'pc.example.ts.net' });

    keepEnvironments(device, [own, otherEnvironment('https://laptop.example.ts.net', 'id-1')]);
    expect(JSON.parse(device.kept.get(ENVIRONMENTS_KEY)!)).toEqual([{ address: 'https://laptop.example.ts.net', id: 'id-1' }]);
    expect(keptEnvironments(device)).toEqual([otherEnvironment('https://laptop.example.ts.net', 'id-1')]);
    device.write(ENVIRONMENTS_KEY, '[{"address":"http://x","id":"1"},{"address":"https://y.example.ts.net"},7]');
    expect(keptEnvironments(device)).toEqual([]);
    device.write(ENVIRONMENTS_KEY, 'not json');
    expect(keptEnvironments(device)).toEqual([]);
  });

  it('pairs by posting the code to the environment with credentials, and takes its ID only when its protocol fits', async () => {
    const sent: Array<{ url: string; init: RequestInit }> = [];
    const answering = (status: number, body: unknown) => ({
      ...timers,
      fetch: (async (url: string, init: RequestInit) => (sent.push({ url, init }), new Response(JSON.stringify(body), { status }))) as typeof fetch,
    });

    expect(await pairEnvironment(answering(200, { environment: 'id-1', protocol: PROTOCOL }), 'https://laptop.example.ts.net', ' ABCD-EFGH ')).toEqual({ environment: otherEnvironment('https://laptop.example.ts.net', 'id-1') });
    expect([sent[0]!.url, sent[0]!.init.credentials, sent[0]!.init.body]).toEqual(['https://laptop.example.ts.net/v1/page/pair-page', 'include', '{"code":"ABCD-EFGH"}']);
    expect(await pairEnvironment(answering(403, { error: 'That code is wrong or has expired.' }), 'https://laptop.example.ts.net', 'X')).toEqual({ error: 'That code is wrong or has expired.' });
    expect(await pairEnvironment(answering(200, { environment: 'id-1', protocol: { version: 0, oldest: 0, capabilities: [] } }), 'https://laptop.example.ts.net', 'X')).toEqual({ error: expect.stringMatching(/too old for this page\. Update Volant Code on that computer\.$/) });
    expect(await pairEnvironment({ ...timers, fetch: (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch }, 'https://laptop.example.ts.net', 'X')).toEqual({ error: expect.stringMatching(/^https:\/\/laptop\.example\.ts\.net did not answer\./) });
  });
});
