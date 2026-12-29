import { homedir, uptime } from 'node:os';
import { parseInvocation, USAGE } from './cli.js';
import { runSession } from './sessionCommand.js';
import { runPlugin, runSettings, runSource } from './settingsCommand.js';
import type { SettingsCommandDeps } from './settingsCommand.js';
import { askTailscale, terminalAsk } from './tailscaleQuestion.js';
import { CONTROL_TAILSCALE, TAILSCALE_SETUP_MS } from '@volant/shared/routes/tailscaleRoutes';
import { dirname, join, resolve } from 'node:path';
import { answers } from '@volant/core/folders/answers';
import { spawnExec } from '@volant/core/exec';
import { findProgram, programResolver } from '@volant/core/program';
import { holderLockAddress, onLogout } from '@volant/holder';
import { serverBundlePath, serverLogPath, volantFolderOf } from '@volant/core/folders/paths';
import { isProfileFolder, lockAddress } from '@volant/core/folders/hookFolders';
import { logLine } from '@volant/core/log';
import { PreflightStop, SchemaVersionRefused } from '@volant/server';
import { reportTools, reportUsage } from '@volant/domain/reports/reports';
import { canonicalReport } from '@volant/shared/reports/reportArgs';
import { CREDENTIAL_VARIABLE } from '@volant/domain/reports/credential';
import { claude } from '@volant/claude';
import { codex } from '@volant/codex';
import { antigravity } from '@volant/antigravity';
import { githubCodeHost, githubPlugin } from '@volant/github';
import type { BuildSource } from '@volant/domain/contract/plugin';
import type { SourcePlugin } from '@volant/domain/contract/source';
import type { LogLevel } from '@volant/domain/contract/log';
import type { AutostartCli, Contributions } from '@volant/server';
import { linkKindRegistry } from '@volant/domain/links/linkKinds';
import { githubLinkKinds } from '@volant/github/links';
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { gitProblem, stableNode, NPM_REGISTRY, databaseVersion, FIRST_VERSION, SCHEMA_VERSION, runUninstall, tailscaleCli, tailscaleIdentity, workingSessions, autostartOn, refreshAutostartPath, autostartSystem, browserCommand, runTray, runTrayCommand, trayAddress, trayHost, trayOffPath, BUILT_IN_ACTIONS, buildOf, includedFolder, installRelease, pruneIncluded, isBuildFolder, loadConfigFolder, reportReady, runConfig, startSuccessor, bundleHome, processSystem, connectHolder, currentHolderBuild, createServerApp, dropColorOverrides, logWriter, findServer, gitBashRoot, holdSupervisorLock, ServerSupervisor, isGitProcess, isSnapshotWorker, pendingHandover, postToServer, readStopped, recordedServerPid, reportBody, reportProblem, runHolder, runAutostart, runGitProcess, runSnapshotWorker, runServer, START_FLAGS, START_WAIT_MS, startDetached, startFailure, STOP_EXIT_MS, stopServer, stopSupervisor, supervisorAddress, supervisorOffPath, workActionRegistry } from '@volant/server';

declare const __VOLANT_VERSION__: string | undefined;
/** The build of the plugins included with this bundle (apps/server/carried.cjs); absent from the plain tsc build, which includes none. */
declare const __VOLANT_INCLUDED__: string | undefined;
/** Where a build from source comes from (tools/source.mjs); null in the npm package's bundle. */
declare const __VOLANT_SOURCE__: BuildSource | null | undefined;
/** When the npm package was packed (tools/pack.mjs), in milliseconds; null in a build from source. */
declare const __VOLANT_RELEASED__: number | null | undefined;

/** The esbuild builds (apps/server/carried.cjs) define the version, 0.0.0 for one from source; the plain tsc build used by spawn tests does not. */
const VERSION = typeof __VOLANT_VERSION__ === 'string' ? __VOLANT_VERSION__ : '0.0.0-dev';
const INCLUDED = typeof __VOLANT_INCLUDED__ === 'string' ? __VOLANT_INCLUDED__ : null;
const SOURCE = typeof __VOLANT_SOURCE__ === 'object' ? __VOLANT_SOURCE__ : null;
const RELEASED = typeof __VOLANT_RELEASED__ === 'number' ? __VOLANT_RELEASED__ : null;

const BUILT_IN_PLUGINS: readonly SourcePlugin[] = [githubPlugin];

/**
 * How long a command waits for the running server to answer before it says the server did not: a server starting up, or on a loaded machine,
 * can take over a second. Only a process that accepted the connection is waited for; with none, the request fails at once.
 */
const REPORT_TIMEOUT_MS = 10_000;
/** Longer than the holder's kill, which a held session's stop waits for, 15 seconds. */
const STOP_TIMEOUT_MS = 30_000;
/** How long `session start --worktree` waits: git's checkout of the worktree, then the start. */
const WORKTREE_START_TIMEOUT_MS = 120_000;

/** How long `settings` and `source` wait: a source reads its service meanwhile. */
const DRAFT_TIMEOUT_MS = 120_000;

/** The report tools the `report` command parses. */
const REPORT_TOOLS = reportTools();

/**
 * The variables the harnesses name that this command's environment sets, which the server passes to the reporting session's harness, so it tells
 * the copy that runs the command.
 */
function callerEnvironment(): Record<string, string> {
  const names = CONTRIBUTIONS.harnesses.flatMap(([, harness]) => harness.environment ?? []);

  return Object.fromEntries(names.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
}

/**
 * Posts a session command to the running server, and when the server answers 503 because it is handing over to a new build, which it does before
 * handling the command, posts it again to the server that takes over, until `timeoutMs` has passed. Null when no
 * server answers.
 */
async function postCommand(home: string, path: string, body: unknown, timeoutMs: number): Promise<Awaited<ReturnType<typeof postToServer>>> {
  const deadline = Date.now() + timeoutMs;
  let server = await findServer(home, timeoutMs);

  for (;;) {
    const reply = server === null ? null : await postToServer(server, path, body, Math.max(1000, deadline - Date.now()));

    if (server === null || reply === null || reply.status !== 503) {
      return reply;
    }

    const restarting = server.token;

    server = null;

    while (server === null) {
      if (Date.now() > deadline) {
        return reply;
      }

      await new Promise((done) => setTimeout(done, 250));

      const next = await findServer(home);

      server = next !== null && next.token !== restarting ? next : null;
    }
  }
}

/** Why the server took no command: the process `server.json` names runs but the server did not answer, or none runs. */
function noServer(home: string): string {
  const pid = recordedServerPid(home);

  return pid === null ? 'The Volant Code server is not running' : `The Volant Code server (pid ${pid}) did not answer`;
}

function flag(argv: readonly string[], name: string): string | null {
  const match = argv.find((argument) => argument === `--${name}` || argument.startsWith(`--${name}=`));

  if (match === undefined) {
    return null;
  }

  return match.includes('=') ? match.slice(match.indexOf('=') + 1) : '';
}

/** Exit codes: 0 recorded, 1 usage, 2 no server, 3 refused. */
async function report(home: string, argv: readonly string[], credential: string | null): Promise<number> {
  const root = gitBashRoot(process.env);
  const body = reportBody(argv, root, REPORT_TOOLS);

  if (body === null) {
    // A session an earlier build started may run a report since removed, such as Codex's question report.
    const kind = argv[0];
    const problem = reportProblem(argv, root, REPORT_TOOLS);

    process.stderr.write(`${kind !== undefined && REPORT_TOOLS.get(canonicalReport(kind)) === undefined ? `Volant Code takes no ${kind} report.\n` : ''}${problem === null ? '' : `${problem}\n`}${reportUsage(REPORT_TOOLS)}`);
    return 1;
  }

  // The session's credential names the process Volant Code started for it, and its harness tells the reporting copy by its variables.
  const reply = await postCommand(home, '/report', { ...body, environment: callerEnvironment(), ...(credential === null ? {} : { credential }) }, REPORT_TIMEOUT_MS);

  if (reply === null) {
    process.stderr.write(`${noServer(home)}, so the report was not recorded.\n`);
    return 2;
  }

  if (reply.status !== 200) {
    process.stderr.write(`Refused: ${reply.error ?? `status ${reply.status}`}\n`);
    return reply.status === 400 ? 1 : 3;
  }

  process.stdout.write('recorded\n');
  return 0;
}

/** What `settings`, `source` and `plugin` run against; a source's read can take minutes, as a poll of several pages does. */
const draftDeps = (home: string): SettingsCommandDeps => ({
  post: (path, body) => postCommand(home, path, body, DRAFT_TIMEOUT_MS),
  noServer: () => noServer(home),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
});

/** A session command, sent with the session's credential. Exit codes as `report`'s. */
function session(home: string, argv: readonly string[], credential: string | null): Promise<number> {
  const answerBy = Date.now() + REPORT_TIMEOUT_MS;

  return runSession(argv, {
    // A start with --worktree waits for git to check out the worktree; any other command until `answerBy`, which the server is told.
    post: (path, body) => postCommand(home, path, body, path === '/session/start' && (body as { worktree?: true }).worktree === true ? WORKTREE_START_TIMEOUT_MS : Math.max(0, answerBy - Date.now())),
    noServer: () => noServer(home),
    serverRuns: () => recordedServerPid(home) !== null,
    answerBy,
    credential,
    environment: callerEnvironment(),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}

/** Lists or stops held sessions. Exit codes as `runHolder`'s. */
function holder(home: string, argv: readonly string[]): Promise<number> {
  return runHolder(argv, {
    post: async (path, body) => {
      const server = await findServer(home, REPORT_TIMEOUT_MS);
      const reply = server === null ? null : await postToServer(server, path, body, STOP_TIMEOUT_MS);

      return reply ?? noServer(home);
    },
    holder: () => connectHolder(volantFolderOf(home)),
    installed: () => currentHolderBuild(volantFolderOf(home)),
    now: () => Date.now(),
    alive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // EPERM: it runs, under another user.
        return (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    },
    killTree: (pid) => processSystem(process.platform).killTree(pid),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}

/**
 * Prints a one-time link to the web page; with `pair`, a pairing link and code for another device; with `devices`, the signed-in devices; with
 * `revoke`, signs every device out, or with an ID that one. Exit codes: 0 done, 2 no server, 3 refused.
 */
async function web(home: string, rest: readonly string[]): Promise<number> {
  const words = rest.filter((argument) => !argument.startsWith('--'));
  const [verb = 'link', id] = words;
  const known = verb === 'link' ? words.length === 0 : verb === 'revoke' ? words.length <= 2 : (verb === 'pair' || verb === 'devices') && words.length === 1;

  if (!known) {
    process.stderr.write(`Usage: server.js web [pair | devices | revoke [<device ID>]]\n`);
    return 1;
  }

  const route = verb === 'link' ? '/page/link' : `/page/${verb}`;
  const server = await findServer(home, REPORT_TIMEOUT_MS);
  const reply = server === null ? null : await postToServer(server, route, verb === 'revoke' && id !== undefined ? { id } : {}, REPORT_TIMEOUT_MS);

  if (reply === null) {
    process.stderr.write(`${noServer(home)}.\n`);
    return 2;
  }

  const body = (reply.body ?? {}) as Record<string, unknown>;

  if (reply.status !== 200) {
    process.stderr.write(`Refused: ${typeof body['error'] === 'string' ? body['error'] : (reply.error ?? `status ${reply.status}`)}\n`);
    return 3;
  }

  if (verb === 'revoke') {
    process.stdout.write(id !== undefined ? `Signed out device ${id}.\n` : `Signed out every browser (${String(body['revoked'])} sign-ins). Open a new link to use the web page again.\n`);
    return 0;
  }

  if (verb === 'pair') {
    process.stdout.write(`Open this link on the device within five minutes. The link works once:\n${String(body['url'])}\nOr open https://${String(body['host'])}/ on the device and type the code ${String(body['code'])}.\n`);
    return 0;
  }

  if (verb === 'devices') {
    const devices = Array.isArray(body['devices']) ? (body['devices'] as Array<{ id: string; label: string; name: string | null; enabled: boolean; host: string | null; login: string | null; usedAt: number }>) : [];

    process.stdout.write(
      devices.length === 0
        ? 'No device is signed in.\n'
        : devices
            .map((one) => `${one.id}  ${one.name ?? (one.label || 'Unknown device')}  ${one.host === null ? 'this computer' : `${one.host} as ${String(one.login)}`}  ${one.enabled ? '' : 'turned off  '}last used ${new Date(one.usedAt).toLocaleString()}\n`)
            .join(''),
    );
    return 0;
  }

  const url = body['url'];

  if (typeof url !== 'string') {
    process.stderr.write(`Refused: status ${reply.status}\n`);
    return 3;
  }

  const notice = body['notice'];

  if (typeof notice === 'string') {
    process.stderr.write(`${notice}\n`);
  }

  process.stdout.write(`Open this link in a browser on this machine within two minutes. The link works once:\n${url}\n`);
  return 0;
}

/**
 * Installs the release a build folder carries into the Volant Code folder: the running server restarts onto the server bundle
 * once quiet, and `--wait` waits for that, as `server.js restart` does. Run as `apps/server/dist/install/server.js install` (`npm run install-local`).
 * Exit codes: 0 installed, 1 usage or not a build folder, 3 the release incomplete or not installed, leaving the installed server bundle, or the
 * config folder not imported, 4 with `--wait`, the server not restarted within 60 seconds.
 */
async function install(home: string, rest: readonly string[], bundle: string | undefined): Promise<number> {
  const dist = bundle === undefined ? null : dirname(resolve(bundle));

  if (rest.some((argument) => argument !== '--wait') || dist === null) {
    process.stderr.write('Usage: <build folder>/server.js install [--wait] [--home=<dir>]\n');
    return 1;
  }

  if (!isBuildFolder(dist) || resolve(dist, 'server.js') === resolve(serverBundlePath(home))) {
    process.stderr.write(`Run the server.js of a Volant Code build folder, such as apps/server/dist/install; ${dist} carries no release manifest.\n`);
    return 1;
  }

  // Found before the bundle is replaced: once it is, the server can restart onto it by itself, and then no server answers for a moment.
  const running = await findServer(home, REPORT_TIMEOUT_MS);
  // Checked before anything is replaced: the running server gives up its lock to this build before this build opens the database.
  const version = databaseVersion(join(volantFolderOf(home), 'volant.db'));

  if (version !== null && (version < FIRST_VERSION || version > SCHEMA_VERSION)) {
    process.stderr.write(`${new SchemaVersionRefused(version).message}\nThe installed server bundle is unchanged.\n`);
    return 3;
  }

  const installed = await installRelease(dist, home);

  if ('error' in installed) {
    process.stderr.write(`${installed.error}\nThe installed server bundle is unchanged.\n`);
    return 3;
  }

  const build = buildOf(serverBundlePath(home));

  process.stdout.write(`${installed.server ? 'Installed' : 'Already installed:'} server build ${build} in ${serverBundlePath(home)}.\n`);

  // The installed server starts on config.json's folder, so import it now.
  // A running server's folder is what a window or a login entry chose, and its restart onto this build reads config.json.
  const loaded = loadConfigFolder(configDeps(home), null, { running: running?.configDir ?? null });

  if ('error' in loaded) {
    process.stderr.write(`${loaded.error}.\n`);
  } else {
    for (const notice of loaded.notices) {
      process.stderr.write(`${notice}\n`);
    }

    process.stdout.write(`Config folder: ${loaded.dir}.\n`);
  }

  const failed = 'error' in loaded ? 3 : 0;

  if (running === null || running.build === build) {
    return failed;
  }

  if (!rest.includes('--wait')) {
    process.stdout.write(`The running server (pid ${running.pid}, build ${running.build}) will restart on the new build when the server finishes its current operations. To wait for the restart, run server.js restart.\n`);
    return failed;
  }

  process.stdout.write(`Waiting for the running server (pid ${running.pid}, build ${running.build}) to finish its current operations and restart on the new build.\n`);

  // Asking reports what the restart waits for, and tries again a build whose successor failed. The server may already be handing over, having seen
  // the new bundle itself, and then refuses or does not answer; the wait below covers that too.
  const reply = await postToServer(running, '/restart', {}, REPORT_TIMEOUT_MS);
  const waiting = reply?.status === 200 ? (reply.body as { waiting: string | null }).waiting : null;

  if (waiting !== null) {
    process.stdout.write(`The server will restart after this ends: ${waiting}.\n`);
  }

  const found = await newServer(home, running.token);

  if (found === null) {
    process.stderr.write(`The server has not restarted within ${RESTART_WAIT_MS / 1000} seconds. See ${serverLogPath(home)}.\n`);
    return 4;
  }

  process.stdout.write(`Restarted: pid ${found.pid}, build ${found.build}.\n`);
  return failed;
}

/** How long `server.js restart` waits for the new server. */
const RESTART_WAIT_MS = 60_000;

/** The server that took over from the server with `token`, within `server.js restart`'s wait, or null. */
async function newServer(home: string, token: string): Promise<Awaited<ReturnType<typeof findServer>>> {
  for (const deadline = Date.now() + RESTART_WAIT_MS; Date.now() < deadline; ) {
    await new Promise((done) => setTimeout(done, 250));

    const found = await findServer(home);

    if (found !== null && found.token !== token) {
      return found;
    }
  }

  return null;
}

/**
 * `server.js restart`: restarts the server with this terminal's PATH and gives autostart that PATH too, so programs installed since the server
 * started are found. Exit codes: 1 usage, else as `restartServer`'s.
 */
async function restart(home: string, rest: readonly string[]): Promise<number> {
  if (rest.length > 0) {
    process.stderr.write('Usage: server.js restart\n');
    return 1;
  }

  const code = await restartServer(home, process.env['PATH']);

  // 4: the server took the PATH and restarts later.
  if (code === 0 || code === 4) {
    const failed = await refreshAutostartPath(autostartCli(home, () => {}, () => {}));

    if (failed !== null) process.stderr.write(`${failed}\n`);
  }

  return code;
}

/**
 * Restarts the running server onto the installed bundle once it is quiet, with `path` as its PATH, else the one it has, and waits for the new
 * server. Exit codes: 0 restarted, 2 no server, 3 refused, 4 not restarted within 60 seconds.
 */
async function restartServer(home: string, path?: string): Promise<number> {
  const server = await findServer(home, REPORT_TIMEOUT_MS);
  const reply = server === null ? null : await postToServer(server, '/restart', { path }, REPORT_TIMEOUT_MS);

  if (server === null || reply === null) {
    process.stderr.write(`${noServer(home)}.\n`);
    return 2;
  }

  if (reply.status !== 200) {
    process.stderr.write(`Refused: ${reply.error ?? `status ${reply.status}`}\n`);
    return 3;
  }

  const { installed, waiting } = reply.body as { installed: string; waiting: string | null };

  process.stdout.write(`Restarting the server (pid ${server.pid}, build ${server.build}) on build ${installed}${waiting === null ? '' : ` after this ends: ${waiting}`}.\n`);

  const found = await newServer(home, server.token);

  if (found !== null) {
    process.stdout.write(`Restarted: pid ${found.pid}, build ${found.build}.\n`);
    return 0;
  }

  process.stderr.write(`The server has not restarted within ${RESTART_WAIT_MS / 1000} seconds. See ${serverLogPath(home)}.\n`);
  return 4;
}

const START_USAGE = `Usage: server.js start [--config=<dir>] [--no-wait] [${START_FLAGS.filter((name) => name !== 'config').map((name) => `--${name}=<value>`).join('] [')}]\n`;

/**
 * Starts the installed server detached on the config folder config.json names, or `--config` imports, with the runtime that runs this command,
 * as `server.js start` and the tray do; the child, or why not.
 */
async function launchServer(home: string, passed: readonly string[]): Promise<{ child: ChildProcess } | { error: string }> {
  const bundle = serverBundlePath(home);

  if (!existsSync(bundle)) {
    return { error: `No server is installed in ${bundle}; run npx volant-code@latest, or npm run install-local in the repository, first.` };
  }

  const loaded = loadConfigFolder(configDeps(home), flag(passed, 'config'));

  if ('error' in loaded) {
    return { error: `Not starting: ${loaded.error}.` };
  }

  for (const notice of loaded.notices) {
    process.stderr.write(`${notice}\n`);
  }

  const rotate = !(await answers(lockAddress(home)));

  return { child: startDetached(process.execPath, bundle, home, [`--home=${home}`, `--config=${loaded.dir}`, ...passed.filter((argument) => !argument.startsWith('--config='))], { rotate }) };
}

/** Starts `server.js tray` detached for the Volant Code folder. */
function startTray(home: string): void {
  startDetached(process.execPath, serverBundlePath(home), home, ['tray', `--home=${home}`]).on('error', (error) => process.stderr.write(`The tray did not start: ${error.message}\n`));
}

/**
 * Starts the tray with `server.js start` for the user's own Volant Code folder, where this OS has a tray host, while `server.js tray off` has
 * not turned it off and no tray runs. A test's Volant Code folder gets a tray only from `server.js tray`.
 */
async function startTrayWithServer(home: string): Promise<void> {
  if (isProfileFolder(volantFolderOf(home)) && !('unsupported' in trayHost(process.env, process.platform)) && existsSync(serverBundlePath(home)) && !existsSync(trayOffPath(home)) && !(await answers(trayAddress(home)))) {
    startTray(home);
  }
}

/**
 * Starts the installed server detached, when none runs for the Volant Code folder, with the runtime that runs this command, and waits for it; `--no-wait`, for a login start or a link, returns once it is started. It
 * starts the tray too (`startTrayWithServer`). Exit codes: 0 running or started, 1 usage or no installed server, 4 not started.
 */
async function start(home: string, rest: readonly string[]): Promise<number> {
  const passed = rest.filter((argument) => argument !== '--no-wait');

  if (passed.some((argument) => !(START_FLAGS as readonly string[]).some((name) => argument.startsWith(`--${name}=`)))) {
    process.stderr.write(START_USAGE);
    return 1;
  }

  await startTrayWithServer(home);

  const running = await findServer(home, REPORT_TIMEOUT_MS);

  if (running !== null) {
    process.stdout.write(`The server is already running: pid ${running.pid}, build ${running.build}, config folder ${running.configDir}.\n`);
    return 0;
  }

  const since = Date.now();
  const launched = await launchServer(home, passed);

  if ('error' in launched) {
    process.stderr.write(`${launched.error}\n`);
    return 1;
  }

  const { child } = launched;

  if (rest.includes('--no-wait')) {
    process.stdout.write(`Starting the server (pid ${child.pid}). The server writes its output to ${serverLogPath(home)}.\n`);
    return 0;
  }

  const ended: { code: number | null } = { code: null };

  child.on('exit', (code) => (ended.code = code ?? 1));
  child.on('error', () => (ended.code = 1));

  for (const deadline = Date.now() + START_WAIT_MS; Date.now() < deadline; ) {
    await new Promise((done) => setTimeout(done, 100));

    const found = await findServer(home);

    if (found !== null) {
      process.stdout.write(`Started the server: pid ${found.pid}, build ${found.build}, config folder ${found.configDir}.\n`);
      return 0;
    }

    if (ended.code !== null) {
      const reason = startFailure(home, since);

      process.stderr.write(reason === null ? `The server exited with code ${ended.code}; see ${serverLogPath(home)}.\n` : `The server did not start: ${reason}\nSee ${serverLogPath(home)}.\n`);
      return 4;
    }
  }

  process.stderr.write(`The server did not start within ${START_WAIT_MS / 1000} seconds; see ${serverLogPath(home)}.\n`);
  return 4;
}

/** `server.js autostart`'s dependencies: the real registry, desktop entries or launchd agents, writing to `out` and `err`. */
function autostartCli(home: string, out: (text: string) => void, err: (text: string) => void): AutostartCli {
  return {
    system: autostartSystem(process.platform),
    os: process.platform,
    uid: process.getuid?.(),
    osHome: homedir(),
    env: process.env,
    run: (command, args) =>
      new Promise((done) =>
        execFile(command, args, { windowsHide: true, timeout: 15_000 }, (error, stdout, stderr) =>
          done({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, stdout: `${stdout}${stderr}` }),
        ),
      ),
    home: resolve(home),
    runtime: process.execPath,
    electron: process.versions['electron'] !== undefined,
    bundle: serverBundlePath(home),
    configDir: async (persist) => {
      const loaded = loadConfigFolder(configDeps(home), null, { persist, running: (await findServer(home, REPORT_TIMEOUT_MS))?.configDir ?? null });

      return 'error' in loaded ? loaded : loaded.dir;
    },
    supervisorRunning: answers,
    stopSupervisor: async (address) => {
      // The step names this Volant Code folder's supervisor address; the request goes there with this Volant Code folder's token.
      const stopped = address === supervisorAddress(home) ? await stopSupervisor(home) : false;

      // Task Scheduler counts the task as running until wscript.exe, which waits for the supervisor, has exited too, and ignores a run meanwhile.
      if (stopped && process.platform === 'win32') {
        await new Promise((done) => setTimeout(done, 1_000));
      }

      return stopped;
    },
    exists: existsSync,
    out,
    err,
  };
}

/** Runs `server.js autostart` with the real registry, desktop entries or launchd agents. */
function autostart(home: string, rest: readonly string[]): Promise<number> {
  return runAutostart(rest, autostartCli(home, (text) => process.stdout.write(text), (text) => process.stderr.write(text)));
}

const SETUP_USAGE = `Usage: server.js setup [--no-autostart] [--no-open] [${START_FLAGS.map((name) => `--${name}=<value>`).join('] [')}]\n`;

/**
 * What `npx volant-code` runs: installs this build folder's release, starts the server with the flags `start` takes, turns on autostart where none
 * was installed before, or else says whether it is on, so a later run keeps the operator's choice, says which programs it found, offers on that first install to open the page to other devices, and opens the web UI. Exit codes as `install`'s and `start`'s.
 */
async function setup(home: string, rest: readonly string[], bundle: string | undefined): Promise<number> {
  const passed = rest.filter((argument) => argument !== '--no-autostart' && argument !== '--no-open');

  if (passed.some((argument) => !START_FLAGS.some((name) => argument.startsWith(`--${name}=`)))) {
    process.stderr.write(SETUP_USAGE);
    return 1;
  }

  const first = !existsSync(serverBundlePath(home));
  const installed = await install(home, ['--wait'], bundle);

  // 4: a busy server restarts onto it later, as install said; everything else here works with the one that runs.
  if (installed !== 0 && installed !== 4) return installed;

  const started = await start(home, passed);

  if (started !== 0) return started;

  if (!rest.includes('--no-autostart')) {
    const command = `node "${serverBundlePath(home)}" autostart`;

    if (first) {
      if ((await autostart(home, ['on'])) !== 0) {
        process.stderr.write(`Volant Code runs, but autostart is not completely on. To try again, run: ${command} on\n`);
      }
    } else {
      // A first install whose start failed left autostart off, which setup cannot tell from the operator's choice.
      const on = await autostartOn(autostartCli(home, () => {}, () => {}));

      process.stdout.write(`Start at login is ${on ? 'on. To turn it off' : 'off. To turn it on'}, run: ${command} ${on ? 'off' : 'on'}\n`);
    }
  }

  process.stdout.write(await programsFound(home, !first));

  if (first) {
    await askTailscale({
      notReady: async () => {
        const identity = await tailscaleIdentity(spawnExec, tailscaleCli());

        return 'error' in identity ? identity.error : null;
      },
      ask: terminalAsk(),
      setUp: async () => {
        const server = await findServer(home, REPORT_TIMEOUT_MS);
        const reply = server === null ? null : await postToServer(server, CONTROL_TAILSCALE.path, {}, TAILSCALE_SETUP_MS);
        const address = (reply?.body as { address?: unknown } | null | undefined)?.address;

        return typeof address === 'string' ? { address } : { error: reply?.error ?? `${noServer(home)}.` };
      },
      write: (text) => process.stdout.write(text),
    });
  }

  // A Linux shell without a desktop session has no browser to open.
  if (!rest.includes('--no-open') && (process.platform !== 'linux' || process.env['DISPLAY'] || process.env['WAYLAND_DISPLAY'])) {
    const server = await findServer(home, REPORT_TIMEOUT_MS);
    const url = server === null ? undefined : ((await postToServer(server, '/page/open-link', {}, REPORT_TIMEOUT_MS))?.body as { url?: unknown } | null | undefined)?.url;

    if (typeof url === 'string') openBrowser(url);
  }

  return web(home, []);
}

/** The system's tar: Windows' own by its path, since one earlier on PATH, such as Git's, reads C: as a remote host. */
function systemTar(): string {
  return process.platform === 'win32' ? join(process.env['SystemRoot'] || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
}

/**
 * Which programs Volant Code works with are on PATH or in their usual folder, where to get the others, and how the server finds one installed
 * later. With `earlier`, a server may have run before a program found here was installed.
 */
async function programsFound(home: string, earlier: boolean): Promise<string> {
  const programs = [
    { name: 'Git', command: 'git', candidates: () => [], get: 'https://git-scm.com/downloads' },
    { name: 'GitHub CLI, for GitHub tickets', command: 'gh', candidates: () => [], get: 'https://cli.github.com' },
    ...CONTRIBUTIONS.harnesses.map(([, { program }]) => ({ name: program.name, command: program.command, candidates: (platform: string) => program.candidates(platform, process.env, homedir()), get: program.install.command ?? program.install.url })),
  ];
  const lines = await Promise.all(
    programs.map(async ({ name, command, candidates, get }) => {
      const found = await findProgram({ command, override: '', candidates }, process.env, programResolver());

      // A Mac's own git can be there and only ask for Apple's tools.
      const problem = command === 'git' && process.platform === 'darwin' && 'launch' in found ? await gitProblem(spawnExec, found.launch) : null;

      if (problem !== null) return `  missing  ${name}: ${problem}\n`;

      return 'launch' in found ? `  found    ${name}\n` : `  missing  ${name}: ${get}\n`;
    }),
  );

  const restart = `If you install a program later, or Volant Code does not find an installed program, run this command in a new terminal:\n  node "${serverBundlePath(home)}" restart\n`;

  return `Programs, of which you need Git and one agent CLI:\n${lines.join('')}${earlier || lines.some((line) => line.startsWith('  missing')) ? restart : ''}`;
}

function openBrowser(url: string): void {
  const { file, args } = browserCommand(url, process.platform);

  spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
}

/** Removes Volant Code from this computer, keeping its data. Exit codes as `runUninstall`'s. */
function uninstall(home: string, rest: readonly string[]): Promise<number> {
  const folder = volantFolderOf(home);
  const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

  return runUninstall(rest, {
    home,
    installed: existsSync(serverBundlePath(home)),
    holder: () => connectHolder(folder),
    holderLocked: () => answers(holderLockAddress(folder)),
    stopSessions: () => holder(home, ['stop', '--all', '--yes']),
    working: () => workingSessions(join(folder, 'volant.db')),
    autostartOn: () => autostartOn(autostartCli(home, () => {}, () => {})),
    autostart: (on) => autostart(home, [on ? 'on' : 'off']),
    quitTray: async () => {
      const off = existsSync(trayOffPath(home));
      const ran = await answers(trayAddress(home));

      if (ran) {
        writeFileSync(trayOffPath(home), '');

        for (const deadline = Date.now() + REPORT_TIMEOUT_MS; Date.now() < deadline && (await answers(trayAddress(home))); ) await sleep(100);
        // The marker only quit it here; a later install starts the tray unless the operator had turned it off.
        if (!off) rmSync(trayOffPath(home), { force: true });
      }

      return () => {
        if (ran) startTray(home);
      };
    },
    stopServer: async () => {
      const running = await findServer(home, REPORT_TIMEOUT_MS);

      if (running === null) {
        return (await answers(lockAddress(home))) ? { error: `${noServer(home)}.` } : { ran: false };
      }

      const stopped = await stopServer(running, REPORT_TIMEOUT_MS);

      return stopped === 'stopped' ? { ran: true } : { error: `The Volant Code server (pid ${running.pid}) did not stop.` };
    },
    startServer: () => start(home, []),
    removeHooks: () => CONTRIBUTIONS.harnesses.forEach(([, { removeHooks }]) => removeHooks?.({ volantFolder: folder, osHome: homedir(), env: process.env }, (line) => process.stdout.write(`${line}\n`))),
    sleep,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}

/** Runs `server.js tray`, or turns the tray on or off, with this platform's host, opener and process ends. */
function tray(home: string, rest: readonly string[]): Promise<number> {
  const host = trayHost(process.env, process.platform);

  return runTrayCommand(rest, {
    home,
    host,
    run: () => {
      if ('unsupported' in host) {
        return Promise.resolve(null);
      }

      return runTray({
        home,
        host,
        startServer: async () => {
          const launched = await launchServer(home, []);

          return 'error' in launched ? launched.error : null;
        },
        setAutostart: async (on) => {
          let said = '';
          const code = await runAutostart([on ? 'on' : 'off'], autostartCli(home, () => {}, (text) => (said += text)));

          return code === 0 ? null : said.trim();
        },
        autostartOn: () => autostartOn(autostartCli(home, () => {}, () => {})),
        killTree: (pid) => processSystem(process.platform).killTree(pid),
        open: openBrowser,
      });
    },
    startTray: () => startTray(home),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}

function configDeps(home: string): { home: string } {
  return { home: resolve(home) };
}

/** Shows or sets the config folder in config.json. Exit codes as `runConfig`'s. */
function config(home: string, rest: readonly string[]): Promise<number> {
  return runConfig(rest, {
    ...configDeps(home),
    running: async () => (await findServer(home, REPORT_TIMEOUT_MS))?.configDir ?? null,
    restart: () => restartServer(home),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}

const SUPERVISE_USAGE = `Usage: server.js supervise [--config=<dir>] [--grace-ms=<ms>] [--check-ms=<ms>] [--restart-delay-ms=<ms>] [${START_FLAGS.filter((name) => name !== 'config').map((name) => `--${name}=<value>`).join('] [')}]\n`;

/**
 * Runs the supervisor that the autostart task or unit starts: it starts the installed server again, with this runtime and the config folder `--config`
 * names, else the one config.json names, when the server has gone without `server.js --stop`, passing on the serving flags as `server.js start` does. It logs to the server log. Exit codes: 0 asked to stop or another
 * supervisor runs, 1 usage or an Electron runtime.
 */
async function supervise(home: string, rest: readonly string[]): Promise<number> {
  const known = [...START_FLAGS, 'grace-ms', 'check-ms', 'restart-delay-ms'];
  const passed = rest.filter((argument) => (START_FLAGS as readonly string[]).some((name) => name !== 'config' && argument.startsWith(`--${name}=`)));
  const named = flag(rest, 'config') || null;

  if (rest.some((argument) => !known.some((name) => argument.startsWith(`--${name}=`))) || [flag(rest, 'grace-ms'), flag(rest, 'check-ms'), flag(rest, 'restart-delay-ms')].some((value) => value !== null && !/^\d+$/.test(value))) {
    process.stderr.write(SUPERVISE_USAGE);
    return 1;
  }

  if (autostartSystem(process.platform) === null) {
    process.stderr.write(`server.js supervise works on Windows, Linux and macOS, not ${process.platform}.\n`);
    return 1;
  }

  if (process.versions['electron'] !== undefined) {
    process.stderr.write('Run server.js supervise with Node.js, so the servers it starts do not run on an Electron runtime such as VS Code\'s.\n');
    return 1;
  }

  const bundle = serverBundlePath(home);
  // Without --config the server reads config.json each time it starts, so server.js config set holds for the servers this starts too.
  const configArgs = named === null ? [] : [`--config=${resolve(named)}`];
  const log = (line: string, level: LogLevel = 'info'): void => {
    try {
      appendFileSync(serverLogPath(home), logLine(new Date(), level, `supervisor: ${line}`));
    } catch {
      // A log that cannot be written must not stop the supervisor.
    }
  };
  const grace = flag(rest, 'grace-ms');
  const check = flag(rest, 'check-ms');
  const restartDelay = flag(rest, 'restart-delay-ms');
  const supervisor = new ServerSupervisor({
    serverLocked: () => answers(lockAddress(home)),
    handover: () => pendingHandover(home) !== null,
    // This boot's only: a server stopped by the shutdown before it is started at the next boot (systemd lingering on Linux).
    stopped: () => readStopped(home, Date.now() - uptime() * 1000),
    start: () => {
      if (!existsSync(bundle)) {
        return `no server is installed in ${bundle}`;
      }

      try {
        // The supervisor starts a server only once it found the server lock free.
        startDetached(process.execPath, bundle, home, [`--home=${home}`, ...configArgs, ...passed], { rotate: true }).on('error', (error) => log(`the server did not start: ${error.message}`, 'warn'));
        return null;
      } catch (error) {
        return String(error);
      }
    },
    now: Date.now,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    log,
    ...(grace === null ? {} : { graceMs: Number(grace) }),
    ...(check === null ? {} : { checkMs: Number(check) }),
    ...(restartDelay === null ? {} : { restartDelayMs: Number(restartDelay) }),
  });

  mkdirSync(volantFolderOf(home), { recursive: true });

  const lock = await holdSupervisorLock(home, () => {
    log('stopping: asked by server.js autostart');
    supervisor.stop();
  });

  if (lock === null) {
    process.stdout.write(`A supervisor is already running for this Volant Code folder on ${supervisorAddress(home)}.\n`);
    return 0;
  }

  // Checked once the lock is held, so server.js autostart off either finds this supervisor on its lock or has written the marker first.
  if (existsSync(supervisorOffPath(home))) {
    lock.close();
    log('not starting: server.js autostart off removed the supervisor; server.js autostart on turns it on again');
    process.stdout.write('server.js autostart off removed the supervisor. To turn autostart on again, run server.js autostart on.\n');
    return 0;
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      log(`stopping: received ${signal}`);
      supervisor.stop();
    });
  }

  log(`watching the server for ${home} as pid ${process.pid}, starting it with ${named === null ? 'the config folder config.json names' : `config folder ${resolve(named)}`}`);
  await supervisor.run();
  lock.close();

  return 0;
}

/** Where the serving server's error lines go: its standard error, or server.log by path once that was rotated away (`logWriter`). */
let writeError = (text: string): void => {
  process.stderr.write(text);
};

/** Returns an exit code, or -1 to keep serving. */
async function main(argv: readonly string[]): Promise<number> {
  const bundle = process.argv[1];

  const invocation = parseInvocation(argv);
  // Only a report or a session command sends the session's credential; a server, terminal host or daemon started from a session's shell never inherits it.
  const credential = process.env[CREDENTIAL_VARIABLE] || null;

  delete process.env[CREDENTIAL_VARIABLE];

  if (invocation.kind === 'help') {
    process.stdout.write(USAGE);

    return 0;
  }

  if (invocation.kind === 'unknown') {
    process.stderr.write(`Unknown option: ${invocation.option}\n\n${USAGE}`);

    return 2;
  }

  if (invocation.kind === 'command') {
    // A session runs `<home folder>/.volant/server.js report …`, so the bundle's location names its home folder; a build folder's bundle names none.
    const home = flag(argv, 'home') || bundleHome(bundle, homedir());
    const rest = argv.slice(1).filter((argument) => argument !== '--home' && !argument.startsWith('--home='));

    const commands = { report: (home: string, rest: readonly string[]) => report(home, rest, credential), session: (home: string, rest: readonly string[]) => session(home, rest, credential), settings: (home: string, rest: readonly string[]) => runSettings(rest, draftDeps(home)), source: (home: string, rest: readonly string[]) => runSource(rest, draftDeps(home)), plugin: (home: string, rest: readonly string[]) => runPlugin(rest, draftDeps(home)), holder, web, restart, start, autostart, tray, config, supervise, uninstall, install: (home: string, rest: readonly string[]) => install(home, rest, bundle), setup: (home: string, rest: readonly string[]) => setup(home, rest, bundle) };

    return commands[invocation.command](home, rest);
  }

  const home = flag(argv, 'home') || homedir();

  if (flag(argv, 'stop') !== null) {
    const running = await findServer(home, REPORT_TIMEOUT_MS);
    const stopped = running === null ? 'refused' : await stopServer(running, REPORT_TIMEOUT_MS);

    if (stopped === 'running') {
      process.stderr.write(`The server (pid ${running!.pid}) agreed to stop but was still running ${STOP_EXIT_MS / 1000} seconds later.\n`);
      return 1;
    }

    if (stopped === 'refused' && recordedServerPid(home) !== null) {
      process.stderr.write(`${noServer(home)}, so no server was stopped.\n`);
      return 1;
    }

    process.stdout.write(stopped === 'stopped' ? 'Stopped the server.\n' : 'No server is running for this Volant Code folder.\n');

    return 0;
  }

  const idle = Number(flag(argv, 'idle-ms'));
  // How long a start that finds the server lock held waits for a server to answer; shorter for tests.
  const wait = Number(flag(argv, 'wait-ms'));
  const idleRelease = flag(argv, 'idle-release-ms');

  if (idleRelease !== null && !/^[1-9]\d*$/.test(idleRelease)) {
    process.stderr.write(`--idle-release-ms takes a whole number of milliseconds above 0, not "${idleRelease}".\n`);

    return 1;
  }

  // --extension-port=0 serves no extension port, and --page-port=0 the web page only on the control port, for a second server such as a test's.
  const extensionPort = flag(argv, 'extension-port');
  const pagePort = flag(argv, 'page-port');

  if (pagePort !== null && !/^\d+$/.test(pagePort)) {
    process.stderr.write(`--page-port takes a port number, not "${pagePort}".\n`);

    return 1;
  }

  const takeover = flag(argv, 'takeover');

  if (takeover !== null && !/^[1-9]\d*$/.test(takeover)) {
    process.stderr.write(`--takeover takes the pid of the server to take over from, not "${takeover}".\n`);

    return 1;
  }

  // A successor's bundle has loaded, so the server it takes over from can hand over.
  if (takeover !== null) {
    reportReady();
  }

  const build = bundle === undefined ? 'unknown' : buildOf(bundle);
  const included = bundle === undefined ? null : includedFolder(dirname(resolve(bundle)), INCLUDED);

  const writeLine = logWriter(serverLogPath(home), (text) => process.stdout.write(text));
  writeError = logWriter(serverLogPath(home), (text) => process.stderr.write(text), 2);
  const log = (line: string, level: LogLevel = 'info') => writeLine(logLine(new Date(), level, line));

  // The installed server keeps only its own included build; one it finds missing lists no included plugin, and the next install restores it.
  if (bundle !== undefined && INCLUDED !== null && resolve(bundle) === resolve(serverBundlePath(home))) {
    if (included === null) log(`plugins: the included plugins of this build are missing from ${join(dirname(resolve(bundle)), 'included', INCLUDED)}; install Volant Code again.`, 'warn');
    else pruneIncluded(dirname(resolve(bundle)), INCLUDED);
  }

  const loaded = loadConfigFolder(configDeps(home), flag(argv, 'config'));

  if ('error' in loaded) {
    writeError(logLine(new Date(), 'error', `server: did not start: ${loaded.error}`));

    return 1;
  }

  for (const notice of loaded.notices) {
    log(notice);
  }

  const configDir = loaded.dir;
  const result = await runServer({ home, version: VERSION, build, configDir, log, app: () => createServerApp({ contributions: CONTRIBUTIONS, home, configDir, log, build, source: SOURCE, includedFolder: included, sourcePlugins: BUILT_IN_PLUGINS, ...(/^0\.0\.0/.test(VERSION) ? {} : { release: { version: VERSION, released: RELEASED, registry: process.env['VOLANT_NPM_REGISTRY'] || NPM_REGISTRY, tar: systemTar() } }), codeHosts: (sources) => [githubCodeHost(sources)], ...(idleRelease === null ? {} : { idleReleaseMs: Number(idleRelease) }), ...(bundle === undefined ? {} : { snapshotWorker: resolve(bundle), gitScript: resolve(bundle) }) }), ...(idle > 0 ? { idleMs: idle } : {}), ...(wait > 0 ? { waitMs: wait } : {}), ...(takeover === null ? {} : { takeover: Number(takeover) }), restart: { bundle: serverBundlePath(home), successor: (path) => startSuccessor({ execPath: process.execPath, bundle: serverBundlePath(home), args: argv, env: process.env, path, logPath: serverLogPath(home) }) }, ...(extensionPort === null ? {} : { browserPort: Number(extensionPort) || null }), ...(pagePort === null ? {} : { pagePort: Number(pagePort) }) });

  if ('existing' in result) {
    log(`server: a second start found the server already running on port ${result.existing.port}; it exited`, 'debug');

    return 0;
  }

  if ('refused' in result) {
    writeError(logLine(new Date(), 'warn', `server: did not start: ${result.refused}.`));

    return 1;
  }

  // Foreground runs only: a Windows process without a console receives no signals.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => void result.served.stop(`received ${signal}`).then(() => process.exit(0)));
  }

  // Not a deliberate stop: when the next login comes before this server has stopped, that login's supervisor starts a server afterwards.
  void onLogout(process.platform, () => {
    log('server: the user logged out of macOS');
    void result.served.stop('the user logged out of macOS', false).then(() => process.exit(0));
  }, (line, level) => log(`server: ${line}`, level));

  return -1;
}

/** Why the server did not start, with what to do where Volant Code knows it. */
function failedStart(error: unknown): string {
  if (error instanceof SchemaVersionRefused) {
    return `${error.message} Keep volant.db: the file contains every work item.`;
  }

  if (error instanceof PreflightStop) {
    return `${error.message} Nothing was changed.`;
  }

  return error instanceof Error && error.stack !== undefined ? error.stack.replace(/^Error: /, '') : String(error);
}

// node:sqlite prints an ExperimentalWarning when the store opens; it is expected, so keep it out of the log.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  if (String(warning).includes('SQLite is an experimental feature')) {
    return;
  }

  (emitWarning as (...args: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

process.on('uncaughtException', (error) => {
  writeError(logLine(new Date(), 'error', `server: unexpected error: ${error instanceof Error && error.stack !== undefined ? error.stack.replace(/^Error: /, '') : String(error)}`));
  process.exit(1);
});

process.on('unhandledRejection', (error) => {
  writeError(logLine(new Date(), 'error', `server: unexpected error in a promise nothing awaited: ${error instanceof Error && error.stack !== undefined ? error.stack.replace(/^Error: /, '') : String(error)}`));
});

// Every server.js command, the supervisor and `start` included, so nothing it starts inherits them.
dropColorOverrides(process.env);

// Set once here, so the login start and every process that a server, supervisor, tray or plugin starts still find Node.js after Homebrew upgrades it.
process.execPath = stableNode(process.execPath);

// The harnesses, link kinds and work item actions, for the server and its snapshot worker.
const CONTRIBUTIONS: Contributions = { harnesses: [['claude', claude()], ['codex', codex()], ['antigravity', antigravity()]], linkKinds: linkKindRegistry(githubLinkKinds), workActions: workActionRegistry(BUILT_IN_ACTIONS) };

// The server runs its own bundle again as its snapshot worker and as its git process.
if (isSnapshotWorker()) {
  runSnapshotWorker(CONTRIBUTIONS);
} else if (isGitProcess()) {
  runGitProcess();
} else {
  void main(process.argv.slice(2))
    .then((code) => {
      if (code >= 0) {
        process.exit(code);
      }
    })
    .catch((error: unknown) => {
      writeError(logLine(new Date(), 'error', `server: did not start: ${failedStart(error)}`));
      process.exit(1);
    });
}
