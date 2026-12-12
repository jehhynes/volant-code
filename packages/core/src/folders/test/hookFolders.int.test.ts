import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answers } from '../answers.js';
import { lockAddress } from '../hookFolders.js';

/** On macOS a listener holds the flock beside its socket, which a full socket's refusals leave the only sign of it; the hung fixture takes it too. */
const HUNG_FLOCK = process.platform === 'darwin' ? "const fs = require('node:fs'); fs.openSync(process.env.ADDRESS.replace(/\\.sock$/, '.lock'), fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NONBLOCK | 0x20, 0o600); " : '';

describe('a busy server lock', () => {
  let profile: string;

  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'volant-hook-home-'));
    mkdirSync(join(profile, '.volant'));
  });

  afterEach(() => {
    rmSync(profile, { recursive: true, force: true });
  });

  it('answers within its timeout that a hung listener holds the lock, once its pipe or socket queue is full', async () => {
    const address = lockAddress(profile);
    // A server whose event loop is blocked: the OS accepts the first few connections for it (four pipe instances on Windows, the backlog on
    // Linux), and the next one waits on Windows and is refused with EAGAIN on Linux.
    const hung = spawn(process.execPath, ['-e', `${HUNG_FLOCK}require('node:net').createServer().listen({ path: process.env.ADDRESS, backlog: 1 }, () => process.send('ready', () => { for (;;); }))`], {
      env: { ...process.env, ADDRESS: address },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });

    const closed = new Promise((done) => hung.once('close', done));

    try {
      await new Promise((done) => hung.once('message', done));

      for (let check = 0; check < 8; check++) {
        const started = Date.now();

        expect(await answers(address, 500)).toBe(true);
        expect(Date.now() - started).toBeLessThan(2_000);
      }
    } finally {
      hung.kill('SIGKILL');
      await closed;
    }
  }, 15_000);
});

describe('withSettingsLock across processes', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'volant-settings-lock-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps every update when two servers read and rewrite one settings file at once', async () => {
    const file = join(dir, 'settings.json');
    const built = fileURLToPath(new URL('../../../dist/folders/hookFolders.js', import.meta.url));
    const script = `
      const { readFileSync, writeFileSync } = await import('node:fs');
      const { pathToFileURL } = await import('node:url');
      const { withSettingsLock } = await import(pathToFileURL(process.env.BUILT).href);
      for (let i = 0; i < 100; i++) {
        withSettingsLock(process.env.FILE, () => writeFileSync(process.env.FILE, String(Number(readFileSync(process.env.FILE, 'utf8')) + 1)));
      }`;

    writeFileSync(file, '0');

    const runs = [0, 1].map(() => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, BUILT: built, FILE: file }, stdio: ['ignore', 'ignore', 'inherit'] });

      return new Promise<number | null>((done) => child.once('close', done));
    });

    expect(await Promise.all(runs)).toEqual([0, 0]);
    expect(readFileSync(file, 'utf8')).toBe('200');
  }, 30_000);
});
