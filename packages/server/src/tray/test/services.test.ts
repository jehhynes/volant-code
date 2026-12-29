import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { serverLogPath, serverRecordPath, volantFolderOf } from '@volant/core/folders/paths';
import { holderLockAddress, recordPath } from '@volant/holder';
import { START_WAIT_MS } from '../../lifecycle/start.js';
import { holdServerLock, releaseServerLock } from '../../lifecycle/serverLock.js';
import { writeStopped } from '../../lifecycle/supervise.js';
import { failedStart, readHolder, readServer, startFailure } from '../services.js';
import type { StartWatch } from '../services.js';

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const homes: string[] = [];
const locks: Server[] = [];

afterEach(async () => {
  await Promise.all(locks.splice(0).map((lock) => releaseServerLock(lock)));

  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

function testHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'tray-services-'));

  homes.push(home);
  mkdirSync(volantFolderOf(home), { recursive: true });
  return home;
}

const line = (at: number, level: string, text: string): string => `${new Date(at).toISOString()} ${level.padEnd(5)} ${text}\n`;
const read = (home: string, watch: StartWatch = { since: null }, now = NOW) => readServer(home, join(volantFolderOf(home), 'server.js'), () => null, watch, now);

/** A server.json naming this process, alive, on a loopback port nothing answers. */
function staleRecord(home: string, pid = process.pid): void {
  writeFileSync(serverRecordPath(home), JSON.stringify({ protocol: 1, version: '0.9.0', build: 'b', configDir: home, execPath: process.execPath, port: 9, token: 't', pid, startedAt: new Date(NOW).toISOString() }));
}

describe('failedStart', () => {
  it("finds the last failed start, the server's or the tray's, only while it is newer than the last start", () => {
    const failed = line(NOW, 'error', 'server: did not start: C:\\me\\.volant\\settings.json is not valid JSON');
    const started = line(NOW + 1000, 'info', 'server: started on build 4f2a91c, local control port on 127.0.0.1:5000 as pid 7');
    const tray = line(NOW + 2000, 'warn', 'tray: the server did not start: Not starting: config.json is not valid JSON.');

    expect(failedStart(failed)).toEqual({ at: NOW, reason: 'C:\\me\\.volant\\settings.json is not valid JSON' });
    expect(failedStart(failed + started)).toBeNull();
    expect(failedStart(failed + started + tray)).toEqual({ at: NOW + 2000, reason: 'Not starting: config.json is not valid JSON.' });
    expect(failedStart(line(NOW, 'info', 'supervisor: could not start the server: no server is installed'))).toBeNull();
  });

  it('reads every line of a reason up to the next log entry, without a stack', () => {
    const errors = `${line(NOW, 'error', 'server: did not start: settings.json has errors:\n- 1 is not a port\n- web 2\n    at load (main.js:1:2)')}${line(NOW + 1, 'info', 'supervisor: waiting')}not of the reason\n`;

    expect(failedStart(errors)).toEqual({ at: NOW, reason: 'settings.json has errors:\n- 1 is not a port\n- web 2' });
  });
});

describe('startFailure', () => {
  it('gives the reason of a start that failed since the given time, not of an earlier one', () => {
    const home = testHome();

    expect(startFailure(home, NOW)).toBeNull();
    writeFileSync(serverLogPath(home), line(NOW, 'error', 'server: did not start: the store is locked'));
    expect(startFailure(home, NOW)).toBe('the store is locked');
    expect(startFailure(home, NOW + 1)).toBeNull();
  });
});

describe('readServer', () => {
  it('finds no server running in an empty Volant Code folder, nor behind a server.json whose server does not answer', async () => {
    const home = testHome();

    expect(await read(home)).toEqual({ kind: 'not-running' });
    staleRecord(home);
    expect(await read(home)).toEqual({ kind: 'not-running' });
  });

  it('reads a server stopped on purpose, and a failed start newer than that stop, naming settings.json when the reason does', async () => {
    const home = testHome();

    writeStopped(home, 'server.js --stop', NOW - 60_000);
    expect(await read(home)).toEqual({ kind: 'stopped', at: NOW - 60_000 });

    writeFileSync(serverLogPath(home), line(NOW - 120_000, 'error', 'server: did not start: older than the stop'));
    expect(await read(home)).toEqual({ kind: 'stopped', at: NOW - 60_000 });

    writeFileSync(serverLogPath(home), line(NOW, 'error', 'server: did not start: C:\\me\\settings.json has errors, so the server did not start:'));
    expect(await read(home)).toEqual({ kind: 'did-not-start', reason: 'C:\\me\\settings.json has errors, so the server did not start:', settings: true });
  });

  it('shortens a long reason of several lines to one menu line', async () => {
    const home = testHome();

    writeFileSync(serverLogPath(home), line(NOW, 'error', `server: did not start: ${'x'.repeat(300)}\n- second line`));
    expect(await read(home)).toEqual({ kind: 'did-not-start', reason: `${'x'.repeat(79)}…`, settings: false });
  });

  it('shows a start the tray made as starting until it answers or fails, and a failure since then at once', async () => {
    const home = testHome();
    const watch: StartWatch = { since: NOW };

    expect(await read(home, watch, NOW + 1000)).toEqual({ kind: 'starting' });

    writeFileSync(serverLogPath(home), line(NOW + 500, 'error', 'server: did not start: the store is locked'));
    expect(await read(home, watch, NOW + 1000)).toEqual({ kind: 'did-not-start', reason: 'the store is locked', settings: false });
    expect(watch.since).toBeNull();
  });

  it('shows a server that holds its lock without answering as starting for the start wait, then not answering with its pid', async () => {
    const home = testHome();
    const lock = await holdServerLock(home);

    locks.push(lock!);
    staleRecord(home);

    const watch: StartWatch = { since: null };

    expect(await read(home, watch, NOW)).toEqual({ kind: 'starting' });
    expect(watch.since).toBe(NOW);
    expect(await read(home, watch, NOW + START_WAIT_MS)).toEqual({ kind: 'not-answering', pid: process.pid });
  });

  it('shows a server stopping on purpose as stopped while it still holds its lock', async () => {
    const home = testHome();
    const lock = await holdServerLock(home);

    locks.push(lock!);
    staleRecord(home);
    writeStopped(home, 'Stop server', NOW);

    expect(await read(home)).toEqual({ kind: 'stopped', at: NOW });
  });
});

describe('readHolder', () => {
  it('finds no terminal host while nothing holds its lock, saying whether one wrote its log, and one that holds it without answering as not answering, with the pid holder.json names', async () => {
    const home = testHome();
    const folder = volantFolderOf(home);

    expect(await readHolder(folder)).toEqual({ kind: 'not-running', logged: false });
    writeFileSync(join(folder, 'holder.log'), '');
    expect(await readHolder(folder)).toEqual({ kind: 'not-running', logged: true });

    const lock = await new Promise<Server>((done) => {
      const server = createServer((socket) => socket.destroy());

      server.listen(holderLockAddress(folder), () => done(server));
    });

    locks.push(lock);
    writeFileSync(recordPath(folder), JSON.stringify({ protocol: 4, build: 'b', port: 9, token: 't', pid: 9120, startedAt: new Date(NOW).toISOString() }));

    expect(await readHolder(folder)).toEqual({ kind: 'not-answering', pid: 9120 });
  });
});
