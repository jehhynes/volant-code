import { spawn } from 'node:child_process';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseServerRecord } from '@volant/shared/folders/serverRecord';
import { serverBundlePath, serverLogPath, serverRecordPath, volantFolderOf } from '@volant/core/folders/paths';
import { HolderLink, SCHEMA_VERSION, buildOf } from '@volant/server';
import type { HolderConnection } from '@volant/server';
import { PROTOCOL, holderLockAddress, parseHolderRecord, recordPath } from '@volant/holder';
import { describeBuiltPrograms } from './builtPrograms.js';
import { homeLocks, withFakeAgents } from './serverProcess.js';
import { isolatedHarnesses } from '../../../../tools/isolated-harnesses.mjs';
import { endTestProcesses } from '../../../../tools/test-processes.mjs';

// apps/server's standalone build, which npm run build writes and npm run install-local installs, copied outside the checkout so no node_modules of
// the repository can be reached.
const BUILD = join(import.meta.dirname, '..', '..', 'dist', 'install');
let root: string;
let copy: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'server-install-'));
  copy = join(root, 'install');
  cpSync(BUILD, copy, { recursive: true });
}, 120_000);

// After each test's own teardown, which ends the servers and holders it started. Each folder in `root` is a test's OS home folder or the
// Volant Code folder of a holder it started.
afterEach(() => endTestProcesses({ addresses: readdirSync(root).flatMap((name) => [...homeLocks(join(root, name)), holderLockAddress(join(root, name))]) }));

afterAll(() => {
  // Windows releases a loaded native module's file a moment after its process exits.
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function run(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, args, { windowsHide: true, env });
  let stdout = '';
  let stderr = '';

  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));

  return new Promise((resolve) => child.on('exit', (code) => resolve({ code, stdout, stderr })));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A request to a loopback server, with its status, headers and body as text. */
function fetchText(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const sent = request(url, { method: options.method ?? 'GET', headers: options.headers ?? {} }, (response) => {
      let body = '';

      response.setEncoding('utf8').on('data', (chunk: string) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body }));
    });

    sent.on('error', reject);
    sent.end(options.body);
  });
}

/** An event stream's first event's data, with the stream left open until `close`, as a page keeps its stream. */
function openStream(url: string, headers: Record<string, string>): Promise<{ first: string; close: () => void }> {
  return new Promise((resolve, reject) => {
    const sent = request(url, { headers }, (response) => {
      let body = '';

      response.setEncoding('utf8').on('data', (chunk: string) => {
        body += chunk;

        if (body.includes('\n\n')) {
          resolve({ first: /^data: (.*)$/m.exec(body)?.[1] ?? '', close: () => sent.destroy() });
        }
      });
    });

    sent.on('error', reject);
    sent.end();
  });
}

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 10_000; !done() && Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 50)));
}

const manifestBuild =(dir: string): string => (JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { build: string }).build;

describe('the standalone build (npm run install-local)', () => {
  it('runs in place, as npm run install-local runs it, although apps/server makes .js files modules', async () => {
    const usage = await run([join(BUILD, 'server.js'), 'install', '--now', `--home=${join(root, 'home-usage')}`]);

    expect(usage).toMatchObject({ code: 1, stdout: '', stderr: 'Usage: <build folder>/server.js install [--wait] [--home=<dir>]\n' });
  });
  it('installs every carried build into a new home with no server running', async () => {
    // Before any test below takes a native binary out of the copy.
    const home = join(root, 'home-install');

    mkdirSync(home);

    const installed = await run([join(copy, 'server.js'), 'install', '--wait', `--home=${home}`]);
    const web = join(volantFolderOf(home), 'web');

    expect(installed.stderr).toBe('');
    expect(installed.code).toBe(0);
    expect(installed.stdout).toBe(`Installed server build ${buildOf(join(BUILD, 'server.js'))} in ${serverBundlePath(home)}.\nConfig folder: ${volantFolderOf(home)}.\n`);
    expect(readFileSync(serverBundlePath(home)).equals(readFileSync(join(BUILD, 'server.js')))).toBe(true);

    for (const program of ['holder']) {
      const build = manifestBuild(join(BUILD, program));

      expect(JSON.parse(readFileSync(join(volantFolderOf(home), program, 'current.json'), 'utf8'))).toEqual({ build });
      expect(existsSync(join(volantFolderOf(home), program, build, `${program}.js`))).toBe(true);
    }

    expect(readFileSync(join(web, 'mermaid.min.js')).equals(readFileSync(join(BUILD, 'mermaid', 'mermaid.min.js')))).toBe(true);
    expect(existsSync(join(web, 'diff', manifestBuild(join(BUILD, 'diff')), 'manifest.json'))).toBe(true);
    expect(readFileSync(join(web, 'chrome', 'manifest.json'), 'utf8')).toBe(readFileSync(join(BUILD, 'chrome', 'manifest.json'), 'utf8'));

    // The installed copy is not a build folder.
    expect((await run([serverBundlePath(home), 'install', `--home=${home}`])).code).toBe(1);
  }, 60_000);
  it('starts the installed holder as the server does, which welcomes a connection with its build', async () => {
    const home = join(root, 'home-holder');

    mkdirSync(home);
    expect((await run([join(copy, 'server.js'), 'install', `--home=${home}`])).code).toBe(0);

    const holderFolder = volantFolderOf(home);
    const link = new HolderLink({ volantFolder: holderFolder, nodePath: () => process.execPath, log: () => undefined, now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) });
    const log = (): string => (existsSync(link.logPath) ? readFileSync(link.logPath, 'utf8') : '');
    const exited = async (pid: number): Promise<boolean> => {
      for (const deadline = Date.now() + 10_000; alive(pid); await new Promise((resolve) => setTimeout(resolve, 50))) {
        if (Date.now() > deadline) return false;
      }

      return true;
    };

    let started: HolderConnection | null = null;

    try {
      const found = await link.find(true);

      expect(found, log()).toHaveProperty('holder');

      const { holder } = found as { holder: HolderConnection };

      started = holder;
      expect(holder.welcome).toMatchObject({ protocol: PROTOCOL, build: manifestBuild(join(BUILD, 'holder')) });
      expect(holder.compatible).toBe(true);
      await holder.shutdown();
      expect(await exited(holder.welcome.pid)).toBe(true);
    } finally {
      // A holder that started but failed the test is asked to exit over the connection the test started it with, never ended by its id, so
      // it holds no file of the Volant Code folder when the Volant Code folder is removed.
      await started?.shutdown().catch(() => undefined);
      link.close();
    }
  }, 60_000);
  it("refuses a release without the holder's native module and leaves the installed release in place", async () => {
    const home = join(root, 'home-incomplete');
    const incomplete = join(root, 'incomplete');

    mkdirSync(home);
    expect((await run([join(copy, 'server.js'), 'install', `--home=${home}`])).code).toBe(0);

    // A newer server bundle, listed in the release manifest, in a build that lacks the native module.
    cpSync(BUILD, incomplete, { recursive: true });
    writeFileSync(join(incomplete, 'server.js'), `${readFileSync(join(incomplete, 'server.js'), 'utf8')}\n// newer\n`);

    const release = JSON.parse(readFileSync(join(incomplete, 'release.json'), 'utf8')) as { parts: Record<string, Record<string, string>> };

    release.parts['server'] = { 'server.js': createHash('sha256').update(readFileSync(join(incomplete, 'server.js'))).digest('hex') };
    writeFileSync(join(incomplete, 'release.json'), JSON.stringify(release));

    const binaries = Object.keys(release.parts['holderNative']!);

    expect(binaries.length).toBeGreaterThan(0);
    rmSync(join(incomplete, binaries[0]!));

    const installed = await run([join(incomplete, 'server.js'), 'install', `--home=${home}`]);

    expect(installed).toMatchObject({ code: 3, stdout: '' });
    expect(installed.stderr).toBe(`The release in ${incomplete} is incomplete: ${binaries[0]} is missing or differs from release.json.\nThe installed server bundle is unchanged.\n`);
    expect(readFileSync(serverBundlePath(home)).equals(readFileSync(join(BUILD, 'server.js')))).toBe(true);
    expect(readdirSync(join(volantFolderOf(home), 'holder')).filter((entry) => /^[0-9a-f]{16}$/.test(entry))).toEqual([manifestBuild(join(BUILD, 'holder'))]);
  }, 60_000);
  it('lets one of two installs started together run, leaving a server and holder from one release', async () => {
    const home = join(root, 'home-race');
    const first = join(root, 'race-first');
    const second = join(root, 'race-second');

    mkdirSync(home);
    cpSync(BUILD, first, { recursive: true });
    cpSync(BUILD, second, { recursive: true });

    // A second release, with its own server bundle and holder build.
    const secondHolder = manifestBuild(join(BUILD, 'holder')) === 'ffffffffffffffff' ? 'eeeeeeeeeeeeeeee' : 'ffffffffffffffff';
    const holderManifest = JSON.parse(readFileSync(join(second, 'holder', 'manifest.json'), 'utf8')) as { build: string; files: string[] };

    writeFileSync(join(second, 'server.js'), `${readFileSync(join(second, 'server.js'), 'utf8')}\n// second\n`);
    writeFileSync(join(second, 'holder', 'holder.js'), `${readFileSync(join(second, 'holder', 'holder.js'), 'utf8')}\n// second\n`);
    writeFileSync(join(second, 'holder', 'manifest.json'), JSON.stringify({ ...holderManifest, build: secondHolder }));

    const release = JSON.parse(readFileSync(join(second, 'release.json'), 'utf8')) as { parts: Record<string, Record<string, string>> };

    for (const part of Object.values(release.parts)) {
      for (const file of Object.keys(part)) {
        part[file] = createHash('sha256').update(readFileSync(join(second, file))).digest('hex');
      }
    }

    writeFileSync(join(second, 'release.json'), JSON.stringify(release));

    const results = await Promise.all([run([join(first, 'server.js'), 'install', `--home=${home}`]), run([join(second, 'server.js'), 'install', `--home=${home}`])]);

    for (const result of results) {
      if (result.code !== 0) {
        expect(result).toEqual({ code: 3, stdout: '', stderr: `Another install into ${volantFolderOf(home)} is running. Run this install again when the other install ends.\nThe installed server bundle is unchanged.\n` });
      }
    }

    expect(results.some((result) => result.code === 0)).toBe(true);

    const serverIsSecond = readFileSync(serverBundlePath(home)).equals(readFileSync(join(second, 'server.js')));

    expect(serverIsSecond || readFileSync(serverBundlePath(home)).equals(readFileSync(join(first, 'server.js')))).toBe(true);
    expect(JSON.parse(readFileSync(join(volantFolderOf(home), 'holder', 'current.json'), 'utf8'))).toEqual({ build: serverIsSecond ? secondHolder : manifestBuild(join(BUILD, 'holder')) });
  }, 60_000);
});

describe('a fresh install', () => {
  it('starts in a new home: writes server.json and server.log, answers GET /server, serves the page through a web link, launches its holder in the Volant Code folder, stops on --stop and prints login entries that run server.js', async () => {
    const home = join(root, 'home-fresh');
    const folder = volantFolderOf(home);
    const work = join(home, 'work');
    // Its own harness configuration, no real Antigravity, and a PATH with fake Claude and Codex programs, which New session takes as Ready and
    // whose launch fails.
    const env = { ...withFakeAgents(join(home, 'bin')), ...isolatedHarnesses(home) };
    const server = serverBundlePath(home);
    let holderPid: number | null = null;
    // The page's stream stays open until the server stops, so a needs-you alert from the failed start goes to it; the server shows no system
    // notification of its own, and this page shows none.
    let stream: { first: string; close: () => void } | null = null;

    mkdirSync(work, { recursive: true });
    expect((await run([join(copy, 'server.js'), 'install', `--home=${home}`], env)).code).toBe(0);

    try {
      const started = await run([server, 'start', `--home=${home}`, '--page-port=0', '--extension-port=0'], env);

      expect(started.code, started.stderr).toBe(0);
      expect(existsSync(serverLogPath(home))).toBe(true);

      const record = parseServerRecord(readFileSync(serverRecordPath(home), 'utf8'))!;
      const identity = await fetchText(`http://127.0.0.1:${record.port}/server`);

      expect(JSON.parse(identity.body)).toMatchObject({ server: 'volant', pid: record.pid });

      // The page, through a link server.js web prints: the link signs the browser in and the page loads.
      const web = await run([server, 'web', `--home=${home}`], env);
      const link = /http:\/\/127\.0\.0\.1:\d+\/page\?t=[0-9a-f]{64}/.exec(web.stdout)?.[0];

      expect(link, web.stdout + web.stderr).toBeDefined();

      const origin = new URL(link!).origin;
      const signedIn = await fetchText(link!);
      const cookie = String(signedIn.headers['set-cookie']?.[0] ?? '').split(';')[0]!;

      expect([signedIn.status, signedIn.headers.location]).toEqual([303, '/page/']);
      expect(await fetchText(`${origin}/page/`, { headers: { Cookie: cookie } })).toMatchObject({ status: 200, body: expect.stringContaining('<title>Volant Code</title>') });

      // Choose a model explicitly: the fake CLI lists none. This starts the installed holder, which takes only the Volant Code folder.
      stream = await openStream(`${origin}/v1/conversation/events?page=1`, { Cookie: cookie });
      const hello = JSON.parse(stream.first) as { key: string };
      const post = (path: string, body: object) => fetchText(`${origin}${path}`, { method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ pageKey: hello.key, ...body }) });

      const made = await post('/v1/conversation/page-new-session', { opId: 'o1', folder: work, harness: 'claude', model: 'claude-opus-5-5', permissionMode: 'acceptEdits', run: 'now' });

      expect(made.status, made.body).toBe(200);

      for (const deadline = Date.now() + 20_000; holderPid === null; await new Promise((resolve) => setTimeout(resolve, 100))) {
        const holder = existsSync(recordPath(folder)) ? parseHolderRecord(readFileSync(recordPath(folder), 'utf8')) : null;

        holderPid = holder !== null && alive(holder.pid) ? holder.pid : null;
        expect(Date.now(), readFileSync(serverLogPath(home), 'utf8').slice(-4000)).toBeLessThan(deadline);
      }

      expect(parseHolderRecord(readFileSync(recordPath(folder), 'utf8'))).toMatchObject({ build: manifestBuild(join(BUILD, 'holder')) });
      // The holder ends through the server, as the install sequence ends it, so it holds no file of the home when the test removes it.
      const holderStopped = await run([server, 'holder', 'stop', '--all', '--yes', `--home=${home}`], env);

      expect(holderStopped.code, holderStopped.stderr).toBe(0);
      await until(() => !alive(holderPid!));

      const stopped = await run([server, '--stop', `--home=${home}`], env);

      expect(stopped.code, stopped.stderr).toBe(0);
      expect(existsSync(join(folder, 'server-stopped.json'))).toBe(true);

      // A dry run reads the login entries and changes none.
      const entries = await run([server, 'autostart', 'on', '--dry-run', `--home=${home}`], env);
      // A launchd agent lists its arguments one to a line, so its lines are read as the command they make.
      const agents = [...entries.stdout.matchAll(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/g)].map((match) => [...match[1]!.matchAll(/<string>([^<]*)<\/string>/g)].map((one) => one[1]).join(' '));
      const starts = [...entries.stdout.replace(/<key>ProgramArguments<\/key>\s*<array>[\s\S]*?<\/array>/g, '').split('\n'), ...agents].filter((line) => line.includes(server));

      expect(entries.code, entries.stderr).toBe(0);
      expect(starts.length, entries.stdout).toBeGreaterThan(0);

      for (const line of starts) {
        expect(line).toContain(`--home=${home}`);
      }
    } finally {
      // After a failure, the holder and the server are asked to stop as the test asks them, never ended by an id.
      await run([server, 'holder', 'stop', '--all', '--yes', `--home=${home}`], env);
      await run([server, '--stop', `--home=${home}`], env);
      stream?.close();
    }
  }, 120_000);
});

describe('setup and uninstall', () => {
  it('sets up a new home, keeps a running server on a second run, and uninstalls the program but not the data', async () => {
    const home = join(root, 'home-setup');
    const folder = volantFolderOf(home);
    const env = { ...withFakeAgents(join(home, 'bin')), ...isolatedHarnesses(home) };
    // Autostart writes entries of the operating system's user, whatever --home says, so a test leaves it off.
    const setup = () => run([join(copy, 'server.js'), 'setup', '--no-autostart', '--no-open', '--page-port=0', '--extension-port=0', `--home=${home}`], env);

    mkdirSync(home, { recursive: true });

    try {
      const first = await setup();

      expect(first.code, first.stderr).toBe(0);
      expect(first.stdout).toMatch(/Started the server: pid \d+/);
      expect(first.stdout).toContain('found    Claude Code');
      expect(first.stdout).toContain('missing  GitHub CLI');
      expect(first.stdout).toContain(`run this command in a new terminal:\n  node "${serverBundlePath(home)}" restart\n`);
      // Without a terminal nothing is asked or changed.
      expect(first.stdout).toContain('press "Set up Tailscale" in Settings › Devices');
      expect(first.stdout).not.toContain('[Y/n]');
      expect(readFileSync(join(folder, 'settings.json'), 'utf8')).not.toContain('"tailscale": true');
      expect(first.stdout).toMatch(/http:\/\/127\.0\.0\.1:\d+\/page\?t=[0-9a-f]{64}/);

      const { pid } = parseServerRecord(readFileSync(serverRecordPath(home), 'utf8'))!;
      const second = await setup();

      expect(second.code, second.stderr).toBe(0);
      expect(second.stdout).toContain(`The server is already running: pid ${pid}`);
      expect(second.stdout).toContain(`node "${serverBundlePath(home)}" restart\n`);

      // Only the first install offers it.
      expect(second.stdout).not.toContain('Set up Tailscale');

      const settings = readFileSync(join(folder, 'settings.json'), 'utf8');
      const removed = await run([serverBundlePath(home), 'uninstall', `--home=${home}`], env);

      expect(removed.code, removed.stderr).toBe(0);
      expect(alive(pid)).toBe(false);
      expect(['server.js', 'holder', 'web', 'included'].filter((name) => existsSync(join(folder, name)))).toEqual([]);
      expect(readFileSync(join(folder, 'settings.json'), 'utf8')).toBe(settings);

      const claudeSettings = join(env.CLAUDE_CONFIG_DIR!, 'settings.json');

      expect(existsSync(claudeSettings) ? readFileSync(claudeSettings, 'utf8') : '').not.toContain('hook.mjs');

      const db = new DatabaseSync(join(folder, 'volant.db'), { readOnly: true });

      expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION });
      db.close();
      // The data a removed install left is taken up again.
      expect((await setup()).code).toBe(0);
    } finally {
      await run([join(copy, 'server.js'), 'uninstall', '--yes', `--home=${home}`], env);
    }
  }, 120_000);

  it('says why the first start failed, and at the next run that start at login is off', async () => {
    const home = join(root, 'home-fail');
    const env = { ...withFakeAgents(join(home, 'bin')), ...isolatedHarnesses(home) };
    const settings = join(volantFolderOf(home), 'settings.json');
    const setup = (...flags: string[]) => run([join(copy, 'server.js'), 'setup', '--no-open', '--page-port=0', '--extension-port=0', `--home=${home}`, ...flags], env);

    mkdirSync(volantFolderOf(home), { recursive: true });
    writeFileSync(settings, JSON.stringify({ projects: { app: { name: 7 } } }));

    try {
      const failed = await setup('--no-autostart');

      expect(failed.code).toBe(4);
      expect(failed.stderr).toContain(`The server did not start: ${settings} has errors`);
      // The error itself is on a later line of the log entry.
      expect(failed.stderr).toMatch(/^- .*projects\.app\.name/m);
      expect(failed.stderr).toContain(`See ${serverLogPath(home)}.`);

      writeFileSync(settings, '{}');

      // Without --no-autostart: a later run only reads autostart, so it writes no entry of the operating system's user.
      const next = await setup();

      expect(next.code, next.stderr).toBe(0);
      expect(next.stdout).toContain(`Start at login is off. To turn it on, run: node "${serverBundlePath(home)}" autostart on\n`);
      expect((await setup('--no-autostart')).stdout).not.toContain('Start at login');
    } finally {
      await run([join(copy, 'server.js'), 'uninstall', '--yes', `--home=${home}`], env);
    }
  }, 120_000);

  it('refuses a build older than the database, leaving the installed server', async () => {
    const home = join(root, 'home-newer');

    mkdirSync(volantFolderOf(home), { recursive: true });
    writeFileSync(serverBundlePath(home), '// newer\n');

    const db = new DatabaseSync(join(volantFolderOf(home), 'volant.db'));

    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();

    const refused = await run([join(copy, 'server.js'), 'setup', '--no-autostart', '--no-open', `--home=${home}`]);

    expect(refused.code).toBe(3);
    expect(refused.stderr).toContain('A newer build wrote it');
    expect(readFileSync(serverBundlePath(home), 'utf8')).toBe('// newer\n');
  }, 60_000);
});

describeBuiltPrograms(() => copy, () => root);
