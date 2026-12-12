import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEVICE_PAIRED } from '@volant/shared/routes/pageEvents';
import { pageApp } from '../app.js';
import type { PageAppDeps } from '../app.js';
import { migrated } from './migrated.js';

describe('pageApp', () => {
  it("tells this environment's own open pages, and no other environment's, of a device that pairs, by its ID", () => {
    const store = migrated.open();
    const hashOf = (cookie: string) => createHash('sha256').update(cookie).digest('hex');
    const signIns = new Map<string, string | null>();
    const sent: Array<[string, string, unknown]> = [];
    const app = pageApp({
      access: store.access,
      now: () => 1_000,
      scopes: { signInOf: (key: string) => signIns.get(key) ?? null },
      pageEvents: { pages: () => [...signIns.keys()], notify: (key: string, event: { name: string }, payload: unknown) => void sent.push([key, event.name, payload]) },
    } as unknown as PageAppDeps);
    const access = app.page!.access;
    const at = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' } as const;
    const local = access.exchange(access.token())!;
    const remote = access.exchangeCode(access.pair('pc.tail.ts.net').code, undefined, at, 'iPad · Safari')!;
    const otherPage = access.exchangeCode(access.pair('pc.tail.ts.net').code, undefined, at, 'Mac · Safari', 'https://laptop.tail.ts.net')!;

    // A sign-in on this computer pairs nothing.
    expect(sent).toEqual([]);
    signIns.set('local', hashOf(local)).set('remote', hashOf(remote)).set('other', hashOf(otherPage)).set('none', null);

    const phone = access.exchangeCode(access.pair('pc.tail.ts.net').code, undefined, at, 'Android · Chrome')!;

    // This computer's page at its tailnet name signs in as a remote host does, so its paired devices' pages hear too, and list nothing.
    const id = hashOf(phone).slice(0, 8);

    expect(sent).toEqual([
      ['local', DEVICE_PAIRED.name, { id }],
      ['remote', DEVICE_PAIRED.name, { id }],
    ]);
    store.close();
  });
});
