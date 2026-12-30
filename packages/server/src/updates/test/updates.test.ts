import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Exec, ExecResult } from '@volant/domain/contract/harness';
import { CHECK_EVERY_MS, laterVersion, Updates } from '../updates.js';

const PACKAGE = Buffer.from('the package file');
const OK: ExecResult = { code: 0, stdout: '', stderr: '', missing: false, timedOut: false };
let server: Server;
let registry: string;
/** What the registry answers, and each path asked. */
let latest: { version: string; status: number; integrity: string };
let asked: string[];

beforeEach(async () => {
  latest = { version: '1.3.0', status: 200, integrity: `sha512-${createHash('sha512').update(PACKAGE).digest('base64')}` };
  asked = [];
  server = createServer((request, response) => {
    asked.push(request.url!);
    response.statusCode = latest.status;
    response.end(request.url!.endsWith('.tgz') ? PACKAGE : JSON.stringify({ version: latest.version, dist: { tarball: `${registry}/volant-code/-/volant-code.tgz`, integrity: latest.integrity } }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => new Promise((done) => server.close(done)));

function setup(exec: Exec = async () => OK) {
  const state = { enabled: true, now: 1_000, runs: [] as { file: string; args: string[]; cwd: string }[] };
  const updates = new Updates({
    version: '1.2.0', registry, tar: 'tar', home: '/home/ada', enabled: () => state.enabled, changed: () => {}, now: () => state.now, log: () => {},
    exec: async (file, args, options) => { state.runs.push({ file, args, cwd: options.cwd! }); return exec(file, args, options); },
  });

  return { state, updates };
}

describe('laterVersion', () => {
  it('compares the parts as numbers', () => {
    expect([['1.10.0', '1.9.9'], ['2.0.0', '1.9.9'], ['1.2.0', '1.2.0'], ['1.1.9', '1.2.0']].map(([a, b]) => laterVersion(a!, b!))).toEqual([true, true, false, false]);
  });
});

describe('an update check', () => {
  it('offers a newer version, and neither the same nor an older one', async () => {
    const { updates } = setup();

    expect(await updates.check()).toEqual({ version: '1.2.0', latest: '1.3.0', installed: null, checkedAt: 1_000, error: null });
    expect(updates.notice()).toEqual({ version: '1.3.0', installed: false });

    for (const version of ['1.2.0', '1.1.0']) {
      latest.version = version;
      expect((await updates.check()).latest).toBeNull();
      expect(updates.notice()).toBeNull();
    }
  });

  it('runs by itself once a day while the setting is on, and only when asked while it is off', async () => {
    const { state, updates } = setup();

    state.enabled = false;
    await updates.checkDue();
    expect(asked).toEqual([]);
    await updates.check();
    expect(asked).toEqual(['/volant-code/latest']);

    state.enabled = true;
    await updates.checkDue();
    expect(asked).toHaveLength(1);
    state.now += CHECK_EVERY_MS;
    await updates.checkDue();
    expect(asked).toHaveLength(2);
  });

  it('says why it failed, and is due again', async () => {
    const { updates } = setup();

    latest.status = 503;
    await updates.checkDue();
    expect(updates.info()).toMatchObject({ latest: null, checkedAt: null, error: 'Could not get the latest version from the npm registry: the registry answered 503' });
    latest.status = 200;
    await updates.checkDue();
    expect(updates.info()).toMatchObject({ latest: '1.3.0', error: null });
  });
});

describe('an update', () => {
  it('unpacks the checked file and runs its installer for this home, then says it is installed', async () => {
    const { state, updates } = setup();

    await updates.check();
    expect(await updates.install('1.3.0')).toBeNull();
    expect(state.runs.map(({ args }) => args)).toEqual([['-xzf', 'package.tgz'], [expect.stringMatching(/package[\\/]bin\.js$/), 'install', '--home=/home/ada']]);
    expect(state.runs[1]!.file).toBe(process.execPath);
    expect(dirname(dirname(state.runs[1]!.args[0]!))).toBe(state.runs[0]!.cwd);
    expect(existsSync(state.runs[0]!.cwd)).toBe(false);
    expect(updates.notice()).toEqual({ version: '1.3.0', installed: true });
    // The server that installed it is still the old one, which must not offer it again.
    expect(await updates.check()).toMatchObject({ latest: null, installed: '1.3.0' });
  });

  it('runs nothing from a file that does not match its checksum', async () => {
    const { state, updates } = setup();

    latest.integrity = `sha512-${createHash('sha512').update('another file').digest('base64')}`;
    await updates.check();
    expect(await updates.install('1.3.0')).toBe('Could not install version 1.3.0: the downloaded file does not match its checksum');
    expect(state.runs).toEqual([]);
    expect(updates.notice()).toEqual({ version: '1.3.0', installed: false });
  });

  it("gives the installer's reason, and can be tried again", async () => {
    let code = 3;
    const { updates } = setup(async (_file, args) => (args.includes('install') ? { ...OK, code, stderr: 'Another install is running.\n' } : OK));

    await updates.check();
    expect(await updates.install('1.3.0')).toBe('Could not install version 1.3.0: the installer of the update failed: Another install is running.');
    code = 0;
    expect(await updates.install('1.3.0')).toBeNull();
  });

  it('refuses a version the last check did not find', async () => {
    const { updates } = setup();

    expect(await updates.install('1.3.0')).toMatch(/no longer the latest version/);
  });
});
