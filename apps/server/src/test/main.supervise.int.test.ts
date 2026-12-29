import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serverBundlePath, serverLogPath, volantFolderOf } from '@volant/core/folders/paths';
import { buildOf, stableNode, stopSupervisor, supervisorAddress, supervisorOffPath } from '@volant/server';
import { describe, expect, it } from 'vitest';
import { main, home, useTestHome, start, startWith, launch, record, recorded, status, until, stopAndWait } from './serverProcess.js';

useTestHome();

describe('server entry point', () => {
  it('drops NO_COLOR and FORCE_COLOR at startup, so the servers that server.js start, a restart and the supervisor start run without them', async () => {
    const seen = join(home, 'seen.jsonl');
    const color = { NO_COLOR: '1', FORCE_COLOR: '0' };
    const lines = (): { argv: string[]; NO_COLOR: string | null; FORCE_COLOR: string | null }[] => (existsSync(seen) ? readFileSync(seen, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
    const clean = (from: number): boolean => lines().slice(from).every((line) => line.NO_COLOR === null && line.FORCE_COLOR === null);

    mkdirSync(volantFolderOf(home), { recursive: true });
    // The installed bundle notes the environment each process it runs was started with, servers and their snapshot workers, then runs the server.
    writeFileSync(
      serverBundlePath(home),
      `import('node:fs').then((fs) => { fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ argv: process.argv.slice(2), NO_COLOR: process.env.NO_COLOR ?? null, FORCE_COLOR: process.env.FORCE_COLOR ?? null }) + '\\n'); return import(${JSON.stringify(pathToFileURL(main).href)}); });\n`,
    );

    try {
      // The supervisor's server, before any deliberate stop, after which the supervisor starts none.
      const supervisor = startWith(color, 'supervise', '--grace-ms=0', '--check-ms=200');

      await recorded();
      expect(lines().length).toBeGreaterThan(0);
      expect(clean(0)).toBe(true);
      expect(await stopSupervisor(home)).toBe(true);
      expect((await supervisor.exited).code).toBe(0);
      await stopAndWait();
      await until(() => (record() === null ? true : null));

      // Started from a shell that has them, the server sees them; everything it starts, its successor on server.js restart included, does not.
      let from = lines().length;

      launch(serverBundlePath(home), color, ['--idle-ms=60000']);
      await recorded();
      expect(lines()[from]).toMatchObject(color);
      expect((await startWith(color, 'restart').exited).code).toBe(0);
      expect(lines().slice(from).some((line) => line.argv.some((argument) => argument.startsWith('--takeover=')))).toBe(true);
      expect(clean(from + 1)).toBe(true);
      await stopAndWait();
      await until(() => (record() === null ? true : null));

      from = lines().length;
      expect((await startWith(color, 'start').exited).code).toBe(0);
      expect(lines().length).toBeGreaterThan(from);
      expect(clean(from)).toBe(true);
    } finally {
      await stopSupervisor(home).catch(() => false);
      await stopAndWait();
      // The stopped server may still hold server.log for a moment; the Volant Code folder is deleted after the test.
      await until(() => (record() === null ? true : null));
    }
  }, 60_000);

  it('starts the installed server detached on server.js start, with this runtime and the --config folder, and reports a running one', async () => {
    const missing = await start('start').exited;

    expect(missing.code).toBe(1);
    expect(missing.stderr).toBe(`No server is installed in ${serverBundlePath(home)}; run npx volant-code@latest, or npm run install-local in the repository, first.\n`);
    expect((await start('start', '--takeover=1').exited).code).toBe(1);

    mkdirSync(volantFolderOf(home), { recursive: true });
    writeFileSync(serverBundlePath(home), `import(${JSON.stringify(pathToFileURL(main).href)});\n`);

    const configDir = join(home, 'config');
    const started = await start('start', `--config=${configDir}`).exited;
    const found = record()!;

    try {
      expect(started.stderr).toBe('');
      expect(started.code).toBe(0);
      expect(started.stdout).toBe(`Started the server: pid ${found.pid}, build ${buildOf(serverBundlePath(home))}, config folder ${resolve(configDir)}.\n`);
      // The server outlives the command, runs on the command's runtime, and logs to server.log.
      expect(found.pid).not.toBe(started.pid);
      expect(found.execPath).toBe(stableNode(process.execPath));
      expect(await status(found)).toBe(200);
      await until(() => (readFileSync(serverLogPath(home), 'utf8').includes(`as pid ${found.pid}`) ? true : null));

      const again = await start('start').exited;

      expect(again).toMatchObject({ code: 0, stdout: `The server is already running: pid ${found.pid}, build ${found.build}, config folder ${resolve(configDir)}.\n` });
    } finally {
      await stopAndWait();
    }

    await until(() => (record() === null ? true : null));

    const quick = await start('start', '--no-wait').exited;

    try {
      expect(quick.code).toBe(0);
      expect(quick.stdout).toMatch(/^Starting the server \(pid \d+\). The server writes its output to /);
      // The first start imported its --config into config.json, which every later start reads.
      expect((await recorded()).configDir).toBe(resolve(configDir));
    } finally {
      await until(() => (record() !== null ? true : null));
      await stopAndWait();
      await until(() => (record() === null ? true : null));
    }
  }, 60_000);

  it.skipIf(process.platform === 'win32')("starts a crashed server again after Homebrew replaced the Node.js that the supervisor runs on", async () => {
    const prefix = join(realpathSync(home), 'homebrew');
    const keg = (version: string): string => join(prefix, 'Cellar', 'node', version);
    const link = join(prefix, 'opt', 'node');
    const crash = join(home, 'crash-server');
    // A copy, since a hard link can break Homebrew's Node.js on macOS (`nodeOnly`). Homebrew's finds its libnode in the lib folder beside bin.
    const install = (version: string): void => {
      mkdirSync(join(keg(version), 'bin'), { recursive: true });
      copyFileSync(process.execPath, join(keg(version), 'bin', 'node'));
      symlinkSync(join(dirname(process.execPath), '..', 'lib'), join(keg(version), 'lib'));
      rmSync(link, { force: true });
      symlinkSync(keg(version), link);
    };

    mkdirSync(volantFolderOf(home), { recursive: true });
    mkdirSync(dirname(link), { recursive: true });
    install('1.0.0');
    // A server that finds its pid in the crash file kills itself, so the test signals no pid.
    writeFileSync(serverBundlePath(home), `
import { existsSync, readFileSync } from 'node:fs';
setInterval(() => {
  if (existsSync(${JSON.stringify(crash)}) && readFileSync(${JSON.stringify(crash)}, 'utf8') === String(process.pid)) process.kill(process.pid, 'SIGKILL');
}, 25).unref();
await import(${JSON.stringify(pathToFileURL(main).href)});
`);

    const supervisor = launch(main, {}, ['supervise', '--grace-ms=0', '--check-ms=200'], join(keg('1.0.0'), 'bin', 'node'));

    try {
      const first = await recorded();

      install('2.0.0');
      rmSync(keg('1.0.0'), { recursive: true });
      writeFileSync(crash, String(first.pid));

      const again = await until(() => {
        const found = record();

        return found !== null && found.token !== first.token ? found : null;
      }, 40_000);

      expect(await status(again)).toBe(200);
      expect(await stopSupervisor(home)).toBe(true);
      expect((await supervisor.exited).code).toBe(0);
    } finally {
      await stopSupervisor(home).catch(() => false);
      await stopAndWait();
      await until(() => (record() === null ? true : null));
    }
  }, 60_000);

  it('starts the server again on server.js supervise when it is killed, not when it restarts onto a new build or is stopped with --stop, runs one supervisor per Volant Code folder, and stops when asked', async () => {
    mkdirSync(volantFolderOf(home), { recursive: true });
    const ready = join(home, 'allow-server-start');
    const cancel = join(home, 'cancel-server-start');
    const crash = join(home, 'crash-server');
    const clock = join(home, 'supervisor-clock.mjs');
    const requested = join(home, 'supervisor-clock-requested');
    const checked = join(home, 'supervisor-clock-checked');
    const restartDelayMs = 15_000;
    const checkMs = 50;
    const checkAt = async (step: 'slow-start' | 'crash' | 'stopped'): Promise<void> => {
      writeFileSync(`${requested}-${step}`, '');
      await until(() => existsSync(`${checked}-${step}`) ? true : null);
    };
    // Hold the first start before it takes the lock to model a slow runner. An unexpected start after the stop exits before serving. A server
    // that finds the crash file removes it and kills itself, so the test forces an exit without signaling a pid.
    writeFileSync(serverBundlePath(home), `
import { existsSync, rmSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
const canceled = () => existsSync(${JSON.stringify(cancel)}) || existsSync(${JSON.stringify(`${requested}-stopped`)});
while (!existsSync(${JSON.stringify(ready)}) && !canceled()) await setTimeout(25);
if (!canceled()) {
  setInterval(() => {
    if (existsSync(${JSON.stringify(crash)})) {
      rmSync(${JSON.stringify(crash)});
      process.kill(process.pid, 'SIGKILL');
    }
  }, 25).unref();
  await import(${JSON.stringify(pathToFileURL(main).href)});
}
`);
    // Only the supervisor gets this preload. Detached servers drop NODE_OPTIONS and use the real clock.
    writeFileSync(clock, `
import { existsSync, writeFileSync } from 'node:fs';
const now = Date.now;
const began = now() - ${restartDelayMs};
let step;
let acknowledged;
Date.now = () => {
  if (step === 'stopped') return now() + ${2 * restartDelayMs + 1};
  if (step === 'crash') return now();
  return began + (step === 'slow-start' ? 6_000 : 0);
};
// Select the clock before a poll and acknowledge it when the completed poll schedules its next wait.
const schedule = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms, ...args) => {
  if (ms !== ${checkMs}) return schedule(callback, ms, ...args);
  if (step !== acknowledged) {
    writeFileSync(${JSON.stringify(checked)} + '-' + step, '');
    acknowledged = step;
  }
  return schedule(() => {
    step = ['stopped', 'crash', 'slow-start'].find((name) => existsSync(${JSON.stringify(requested)} + '-' + name));
    callback(...args);
  }, ms);
};
`);

    const usage = await start('supervise', '--grace-ms=soon').exited;

    expect(usage.code).toBe(1);
    expect(usage.stderr).toMatch(/^Usage: server\.js supervise \[--config=<dir>\]/);

    // The supervisor passes the serving flags on, here those that keep the test's servers off the fixed ports.
    const supervisor = startWith({ NODE_OPTIONS: `--import=${pathToFileURL(clock).href}` }, 'supervise', '--grace-ms=0', `--check-ms=${checkMs}`, `--restart-delay-ms=${restartDelayMs}`);
    const log = (): string => (existsSync(serverLogPath(home)) ? readFileSync(serverLogPath(home), 'utf8') : '');
    const starts = (): number => log().split('\n').filter((line) => /supervisor: (no server is running; starting one|the server stopped without server\.js --stop; starting it again)/.test(line)).length;

    try {
      await until(() => (log().includes('the server is not running; starting it again 15 seconds after the last start') ? true : null));
      await checkAt('slow-start');
      expect(record()).toBeNull();
      expect(starts()).toBe(1);
      writeFileSync(ready, '');
      const first = await recorded();

      expect(first.pid).not.toBe(supervisor.child.pid);
      expect(await status(first)).toBe(200);

      const second = await start('supervise').exited;

      expect(second).toMatchObject({ code: 0, stdout: `A supervisor is already running for this Volant Code folder on ${supervisorAddress(home)}.\n` });

      // A forced exit is a crash: the supervisor starts the server again. A new server is told by its record's token, since Windows can give it the
      // killed server's pid.
      writeFileSync(crash, '');
      await checkAt('crash');

      const again = await until(() => {
        const found = record();

        return found !== null && found.token !== first.token ? found : null;
      }, 40_000);

      expect(await status(again)).toBe(200);
      expect(log()).toContain('supervisor: the server stopped without server.js --stop; starting it again');
      expect(starts()).toBe(2);

      // A restart onto a new build hands over to a successor; the supervisor starts no server of its own meanwhile.
      const beforeRestart = log().length;
      const restarted = await start('restart').exited;

      expect(restarted.code).toBe(0);
      expect((await recorded()).token).not.toBe(again.token);

      // A deliberate stop stays stopped.
      await stopAndWait();
      await until(() => (log().includes('was stopped on purpose (a client asked it to stop)') ? true : null));
      await checkAt('stopped');
      expect(starts()).toBe(2);
      expect(record()).toBeNull();

      expect(await stopSupervisor(home)).toBe(true);
      expect((await supervisor.exited).code).toBe(0);
      expect(record()).toBeNull();
      expect(starts()).toBe(2);
      expect(log().slice(beforeRestart)).not.toContain('supervisor: the server is not running; starting it again');
      expect(log()).not.toContain('a second start found the server already running');
      expect(log()).toContain('supervisor: stopping: asked by server.js autostart');

      // After server.js autostart off, a supervisor its task had already launched exits once it holds its lock.
      writeFileSync(supervisorOffPath(home), 'off\n');

      const late = await start('supervise', '--grace-ms=0', '--check-ms=200').exited;

      expect(late).toMatchObject({ code: 0, stdout: 'server.js autostart off removed the supervisor. To turn autostart on again, run server.js autostart on.\n' });
      expect(record()).toBeNull();
    } finally {
      writeFileSync(cancel, '');
      await stopSupervisor(home).catch(() => false);
      await stopAndWait();
    }
  }, 90_000);
});
