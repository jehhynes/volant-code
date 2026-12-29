import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { volantFolderOf } from '@volant/core/folders/paths';
import { applySteps, desktopExec, startArguments, superviseArguments, supervisorName } from '../autostart.js';
import type { AutostartDeps, StartEntry } from '../autostart.js';
import { LSREGISTER, macAutostart, NOT_LOADED } from '../autostart/macos.js';
import { withinTest } from '../../../../../tools/vitest-wait.js';

/** Runs a program as server.js autostart does: its exit code and output. */
const run = (command: string, args: readonly string[]): Promise<{ code: number; stdout: string }> =>
  new Promise((done) => execFile(command, args, { timeout: 30_000 }, (error, stdout, stderr) => done({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, stdout: `${stdout}${stderr}` })));

/**
 * A stand-in server.js: records each run by its command, and its PATH. As `supervise` it keeps running, as the supervisor does, until launchd
 * ends it, and takes a moment to exit, so launchd still has the job when `bootout` answers.
 */
const BUNDLE = [
  "const { writeFileSync } = require('node:fs');",
  "const home = process.argv.find((arg) => arg.startsWith('--home='))?.slice('--home='.length);",
  "writeFileSync(`${home}/.volant/ran-${process.argv[2]}-path`, process.env.PATH);",
  "writeFileSync(`${home}/.volant/ran-${process.argv[2]}`, String(process.pid));",
  "if (process.argv[2] === 'supervise') { setInterval(() => {}, 1_000); process.on('SIGTERM', () => setTimeout(() => process.exit(0), 200)); }",
  '',
].join('\n');

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// These load real launchd agents into this user's GUI domain and write them, and the `volant:` link app, in the user's own home folder,
// where Launch Services binds a scheme to an app (it binds none to an app in a temporary folder). So they run only where macos.yml sets
// VOLANT_MACOS_RUNNER: on GitHub's macOS runner, the one Mac the project has, never on a developer's Mac. The Volant Code folder is
// a temporary one, so every name carries its hash.
describe.runIf(process.platform === 'darwin' && process.env['VOLANT_MACOS_RUNNER'] === '1')('autostart against the real launchd and Launch Services', () => {
  const osHome = homedir();
  let temp: string;
  let entry: StartEntry;
  let deps: AutostartDeps;

  /** What the steps write in the home folder, which the teardown removes. */
  const written = (): string[] => [
    join(osHome, 'Library', 'LaunchAgents', `${supervisorName(entry, osHome, 'darwin')}.plist`),
    join(osHome, 'Library', 'LaunchAgents', `${supervisorName(entry, osHome, 'darwin').replace('supervisor', 'start')}.plist`),
    join(osHome, 'Applications', 'Volant Code Link.app'),
    join(osHome, 'Applications', '.volant-link-new.app'),
    join(osHome, 'Applications', '.volant-link-old.app'),
    join(osHome, 'Applications', '.volant-link.applescript'),
  ];

  beforeEach(() => {
    temp = realpathSync(mkdtempSync(join(process.env['TMPDIR'] ?? '/tmp', 'volant-launchd-')));

    const home = join(temp, 'home');

    mkdirSync(volantFolderOf(home), { recursive: true });
    writeFileSync(join(volantFolderOf(home), 'server.js'), BUNDLE);
    entry = { runtime: process.execPath, bundle: join(volantFolderOf(home), 'server.js'), home };
    deps = { osHome, env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin' }, uid: process.getuid!(), run, supervisorRunning: async () => false, stopSupervisor: async () => false };
  });

  afterEach(async ({ task }) => {
    const label = `gui/${String(deps.uid)}/${supervisorName(entry, osHome, 'darwin')}`;
    const unloaded = await run('/bin/launchctl', ['bootout', label]);

    // Whatever the test reached, nothing of it stays loaded or registered: a KeepAlive job left loaded would start the stub again.
    expect([0, ...NOT_LOADED]).toContain(unloaded.code);
    await expect.poll(async () => (await run('/bin/launchctl', ['print', label])).code, withinTest()).not.toBe(0);
    await run(LSREGISTER, ['-u', join(osHome, 'Applications', 'Volant Code Link.app')]);

    const supervisor = join(volantFolderOf(entry.home), 'ran-supervise');

    if (existsSync(supervisor)) {
      await expect.poll(() => alive(Number(readFileSync(supervisor, 'utf8'))), withinTest()).toBe(false);
    }

    const log = join(volantFolderOf(entry.home), 'launchd.log');

    if (task.result?.state === 'fail' && existsSync(log)) {
      console.error(`launchd.log:\n${readFileSync(log, 'utf8')}`);
    }

    for (const path of written()) {
      rmSync(path, { recursive: true, force: true });
    }

    rmSync(temp, { recursive: true, force: true });
  });

  it('loads the new supervisor agent over a running one', async () => {
    const ran = join(volantFolderOf(entry.home), 'ran-supervise');
    const off = { login: null, link: null, supervisor: null, supervising: false };
    const path = `/reloaded:${deps.env['PATH']}`;

    expect(await applySteps(macAutostart.onSteps(entry, deps, off), deps)).toBeNull();
    await expect.poll(() => existsSync(ran), withinTest()).toBe(true);

    const first = Number(readFileSync(ran, 'utf8'));
    const again = { ...deps, env: { PATH: path } };

    expect(await applySteps(macAutostart.onSteps(entry, again, off), again)).toBeNull();
    // Only the new definition has this PATH, so launchd did not just start the old one again.
    await expect.poll(() => readFileSync(`${ran}-path`, 'utf8'), withinTest()).toBe(path);
    expect(alive(first)).toBe(false);
  }, 120_000);

  it('loads the supervisor agent, opens a volant: link through the link app, reads both back and unloads them', async () => {
    const ran = (command: string) => join(volantFolderOf(entry.home), `ran-${command}`);
    const label = supervisorName(entry, osHome, 'darwin');

    expect(await applySteps(macAutostart.onSteps(entry, deps, { login: null, link: null, supervisor: null, supervising: false }), deps)).toBeNull();

    // launchd starts the supervisor at load, and the link app runs server.js start for a link.
    await expect.poll(() => existsSync(ran('supervise')), withinTest()).toBe(true);
    expect((await run('/bin/launchctl', ['print', `gui/${String(deps.uid)}/${label}`])).code).toBe(0);
    expect((await run('/usr/bin/plutil', ['-lint', join(osHome, 'Library', 'LaunchAgents', `${label.replace('supervisor', 'start')}.plist`)])).code).toBe(0);
    // Launch Services may take a moment to take in an app lsregister has just registered, so a link is tried again until it opens.
    let opened = await run('/usr/bin/open', ['volant:start']);

    for (const deadline = Date.now() + 15_000; opened.code !== 0 && Date.now() < deadline; ) {
      await new Promise((done) => setTimeout(done, 500));
      opened = await run('/usr/bin/open', ['volant:start']);
    }

    const handlers = opened.code === 0 ? '' : (await run('/bin/sh', ['-c', `${LSREGISTER} -dump | grep -i -B3 -A3 volant | head -60`])).stdout;

    expect(opened.code, `open volant:start: ${opened.stdout}\nLaunch Services:\n${handlers}`).toBe(0);
    await expect.poll(() => existsSync(ran('start')), withinTest()).toBe(true);

    const state = await macAutostart.state(entry, deps);

    expect(state).toMatchObject({ login: desktopExec(startArguments(entry)), link: desktopExec(startArguments(entry)), supervisor: desktopExec(superviseArguments(entry)) });

    const supervisor = Number(readFileSync(ran('supervise'), 'utf8'));

    expect(await applySteps(macAutostart.offSteps(entry, state, deps), deps)).toBeNull();
    // bootout ends the supervisor, and a second finds no job, which launchctl answers with a code autostart counts as done.
    await expect.poll(() => alive(supervisor), withinTest()).toBe(false);
    expect(NOT_LOADED).toContain((await run('/bin/launchctl', ['bootout', `gui/${String(deps.uid)}/${label}`])).code);
    expect(existsSync(join(osHome, 'Applications', 'Volant Code Link.app'))).toBe(false);
  }, 120_000);
});
