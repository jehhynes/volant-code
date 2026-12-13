import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import { Store } from '../../db/store.js';
import { LinkAccess, linkProof, proofHolds, tokenHash } from '../linkAccess.js';
import { PageAccess, PAIR_CODE_TRIES, PAIR_MS } from '../pageAccess.js';

const HOST = 'desk.example.ts.net';
const ISSUER = '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f';
const LAPTOP = { host: HOST, machine: 'laptop.example.ts.net', login: 'alex@example.com' };

let dir: string;
let store: Store;
let now: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'link-access-'));
  store = Store.open(join(dir, 'volant.db'));
  now = 1_000_000;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('LinkAccess', () => {
  it('gives a code for its host and projects that works once, in any case and without its dash, until it expires', () => {
    const access = new LinkAccess(store.link, () => ISSUER, () => now);
    const given = access.code(HOST, ['acme']);

    expect(given).toEqual({ code: expect.stringMatching(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/), host: HOST, projects: ['acme'], expiresAt: now + PAIR_MS });
    expect(access.use(given.code.replace('-', '').toLowerCase(), 'other.example.ts.net')).toBeNull();
    expect(access.use(given.code.replace('-', '').toLowerCase(), HOST)).toEqual(['acme']);
    expect(access.use(given.code, HOST)).toBeNull();

    const late = access.code(HOST, ['acme']);

    now += PAIR_MS + 1;
    expect(access.use(late.code, HOST)).toBeNull();
  });

  it(`drops every code after ${PAIR_CODE_TRIES} wrong ones`, () => {
    const access = new LinkAccess(store.link, () => ISSUER, () => now);
    const given = access.code(HOST, ['acme']);

    for (let index = 0; index < PAIR_CODE_TRIES; index++) {
      expect(access.use('AAAA-AAAA', HOST)).toBeNull();
    }

    expect(access.use(given.code, HOST)).toBeNull();
  });

  it("does not take a device's pairing code, and a link code signs no page in", () => {
    const access = new LinkAccess(store.link, () => ISSUER, () => now);
    const page = new PageAccess(store.access, () => now);
    const device = page.pair(HOST);
    const link = access.code(HOST, ['acme']);
    const origin = { host: HOST, login: 'alex@example.com', origin: `https://${HOST}` };

    expect(access.use(device.code, HOST)).toBeNull();
    expect(page.exchangeCode(link.code, undefined, origin, 'Laptop')).toBeNull();
  });

  it('keeps one grant per sender, held only from the machine it was given to', () => {
    const access = new LinkAccess(store.link, () => ISSUER, () => now);
    const first = access.grant('env-b', LAPTOP, ['acme']);
    const second = access.grant('env-b', LAPTOP, ['acme']);

    expect(store.link.grant(ISSUER, tokenHash(first.token))).toBeNull();
    expect(access.holder(second.token, LAPTOP)?.sender).toBe('env-b');
    expect(access.holder(second.token, { ...LAPTOP, machine: 'other.example.ts.net' })).toBeNull();
    expect(access.holder(second.token, { ...LAPTOP, login: 'sam@example.com' })).toBeNull();
    expect(access.grantOf('env-b', LAPTOP)?.secret).toBe(second.grant.secret);
    expect(access.grantOf('env-b', { ...LAPTOP, machine: 'other.example.ts.net' })).toBeNull();
    // The token is stored as its hash only.
    expect(JSON.stringify(store.link.grants(ISSUER))).not.toContain(second.token);

    expect(access.revoke('env-b')).toBe(true);
    expect(access.holder(second.token, LAPTOP)).toBeNull();
    expect(access.revoke('env-b')).toBe(false);
  });
});

describe('linkProof', () => {
  const secret = 'ab'.repeat(32);
  const parts = { manager: 'env-a', sender: 'env-b', origin: `https://${HOST}`, nonce: 'cd'.repeat(32), protocol: PROTOCOL };

  it('holds for the same parts and secret only', () => {
    const proof = linkProof(secret, parts);

    expect(proofHolds(secret, parts, proof)).toBe(true);
    expect(proofHolds('ef'.repeat(32), parts, proof)).toBe(false);

    for (const changed of [{ manager: 'env-x' }, { sender: 'env-x' }, { origin: 'https://other.example.ts.net' }, { nonce: 'ef'.repeat(32) }, { protocol: { ...PROTOCOL, capabilities: [] } }]) {
      expect(proofHolds(secret, { ...parts, ...changed }, proof)).toBe(false);
    }

    expect(proofHolds(secret, parts, 'not hex')).toBe(false);
  });
});
