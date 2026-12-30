import { setServerLanguage, t } from '@volant/shared/language/serverTexts';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import type { LogLevel } from '@volant/domain/contract/log';
import { answers } from '@volant/core/folders/answers';
import { serverBundlePath, serverLogPath, volantFolderOf } from '@volant/core/folders/paths';
import { logLine } from '@volant/core/log';
import { LOG_FILE } from '@volant/holder';
import { postToServer } from '../lifecycle/client.js';
import { findServer, readServerRecord, recordedServerPid } from '../lifecycle/discover.js';
import { lockAddress, namedLock } from '../lifecycle/processLock.js';
import { guardedListen } from '../lifecycle/serverLock.js';
import { readSettingsFile } from '../settings/config.js';
import { loadConfigFolder } from '../settings/configFolder.js';
import type { HostCommand } from './hosts.js';
import { bundleBuilds, readHolder, readServer } from './services.js';
import type { StartWatch } from './services.js';
import { trayView } from './state.js';
import type { HolderState, ServerState, TrayAction, TrayIcon } from './state.js';

/** How often the tray reads the services while both answer, and while either does not. */
export const STEADY_POLL_MS = 5_000;
export const TROUBLE_POLL_MS = 2_000;
/** How often it reads whether autostart is on, which runs reg.exe and schtasks.exe on Windows. */
export const AUTOSTART_POLL_MS = 60_000;
/** How long Quit tray waits for the host to remove its icon. */
const QUIT_WAIT_MS = 5_000;

/** `<home folder>/.volant/tray-off`: written by `server.js tray off`, so `server.js start` starts no tray and a running one quits. */
export function trayOffPath(home: string): string {
  return join(volantFolderOf(home), 'tray-off');
}

/** The tray's lock, beside the server's, so a second tray finds it and exits: a socket file where the platform has no named locks. */
export function trayAddress(home: string): string {
  const folder = volantFolderOf(home);

  return namedLock() ? lockAddress(folder, 'tray') : join(folder, 'tray.sock');
}

/** Holds the tray lock of a Volant Code folder, or null when another tray holds it. */
export function holdTrayLock(home: string): Promise<Server | null> {
  if (!namedLock()) {
    return guardedListen(volantFolderOf(home), 'tray', trayAddress(home));
  }

  return new Promise((done, fail) => {
    const lock = createServer((socket) => socket.destroy());

    lock.once('error', (error: NodeJS.ErrnoException) => (error.code === 'EADDRINUSE' ? done(null) : fail(error)));
    lock.listen(trayAddress(home), () => done(lock));
  });
}

/** The tray host's end of the JSON lines. */
export interface HostIo {
  send(message: unknown): void;
  onMessage(listener: (message: Record<string, unknown>) => void): void;
  /** Resolves with why the host ended. */
  readonly ended: Promise<string>;
  /** Closes the host's stdin, which ends it. */
  close(): void;
}

/** Starts the host with pipes on stdin and stdout, and no window. */
export function spawnHost(host: HostCommand): HostIo {
  const child = spawn(host.command, host.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let errors = '';
  const ended = new Promise<string>((done) => {
    child.once('error', (error) => done(`it did not start: ${error.message}`));
    // On close, not exit, when stderr may still hold the last lines. Its error output only with a failure: PowerShell also writes progress there.
    child.once('close', (code, signal) => done(`it exited with ${signal ?? `code ${code}`}${code === 0 || errors.trim() === '' ? '' : `: ${errors.trim().split('\n').slice(-3).join(' ')}`}`));
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => (errors = `${errors}${chunk}`.slice(-2000)));
  child.stdin.on('error', () => {});

  return {
    send: (message) => {
      if (child.stdin.writable) {
        child.stdin.write(`${JSON.stringify(message)}\n`);
      }
    },
    onMessage: (listener) =>
      createInterface({ input: child.stdout }).on('line', (line) => {
        try {
          const message = JSON.parse(line) as unknown;

          if (typeof message === 'object' && message !== null && !Array.isArray(message)) {
            listener(message as Record<string, unknown>);
          }
        } catch {
          // A line that is not JSON, such as PowerShell's own output, is no message.
        }
      }),
    ended,
    close: () => child.stdin.end(),
  };
}

export interface TrayDeps {
  host: HostIo;
  /** The host's image for each icon state. */
  icons: Record<TrayIcon, string>;
  /** Reads the server and the terminal host; the tray's own start and a lock held without answering go in `watch`. */
  read(watch: StartWatch): Promise<{ server: ServerState; holder: HolderState }>;
  autostartOn(): Promise<boolean>;
  /** Turns autostart on or off; why it failed, or null. */
  setAutostart(on: boolean): Promise<string | null>;
  /**
   * A one-time link from `/page/open-link` that signs this computer's browser in at the page's tailnet name while Tailscale names it, else at
   * this computer's page, keeping a sign-in it holds; null when the server does not answer.
   */
  openLink(): Promise<string | null>;
  /** Starts the server as `server.js start --no-wait` does; why it could not, or null. */
  startServer(): Promise<string | null>;
  /** Posts to the running server, answering its error, or null once it took the request. */
  post(path: '/shutdown' | '/restart'): Promise<string | null>;
  /** Ends a process and its descendants, as for a terminal host that does not answer. */
  killTree(pid: number): Promise<{ error: string } | null>;
  /** Ends one process, not its descendants, as for a server that does not answer. */
  endProcess(pid: number): Promise<{ error: string } | null>;
  /** Opens a URL in the default browser, or a file or folder in its program. */
  open(target: string): void;
  /** settings.json in the config folder. */
  settingsFile(): string;
  serverLog: string;
  holderLog: string;
  folder: string;
  /** Whether `server.js tray off` turned the tray off. */
  turnedOff(): boolean;
  /** Whether another build of the tray was installed. */
  newBuild(): boolean;
  log(line: string, level?: LogLevel): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Why the tray ended: Quit tray, `server.js tray off`, a new build to start, or its host ending. */
export type TrayEnd = 'quit' | 'off' | 'new-build' | 'host';

/**
 * The tray: reads the services, draws them through its host, and runs what the host's clicks ask. A left click and Open Volant Code open the
 * page, starting the server first when it is down, and open it once it answers.
 */
export class Tray {
  #server: ServerState = { kind: 'starting' };
  #holder: HolderState = { kind: 'not-running', logged: false };
  #autostart = false;
  #autostartAt = -Infinity;
  #watch: StartWatch = { since: null };
  /** The hash of the page to open once the server answers, as after a click while it was down. */
  #pendingOpen: string | null = null;
  /** How many actions ran, so a refresh that read before one drops what it read. */
  #actions = 0;
  #shown = '';
  #end: TrayEnd | null = null;
  #wake: (() => void) | null = null;

  constructor(private readonly deps: TrayDeps) {}

  async run(): Promise<TrayEnd> {
    const { deps } = this;

    deps.host.onMessage((message) => void this.#message(message));
    void deps.host.ended.then((why) => {
      if (this.#end === null) {
        deps.log(`tray: the tray host ended, so the tray exits: ${why}`, 'warn');
        this.#finish('host');
      }
    });

    while (this.#end === null) {
      if (deps.turnedOff()) {
        deps.log('tray: quitting: server.js tray off turned the tray off');
        await this.#quit('off');
        break;
      }

      if (deps.newBuild()) {
        deps.log('tray: a new build is installed; starting its tray');
        await this.#quit('new-build');
        break;
      }

      await this.#refresh();

      const steady = this.#server.kind === 'running' && this.#holder.kind !== 'not-answering';

      await this.#wait(steady ? STEADY_POLL_MS : TROUBLE_POLL_MS);
    }

    return this.#end!;
  }

  async #refresh(): Promise<void> {
    const { deps } = this;
    const actions = this.#actions;
    const { server, holder } = await deps.read(this.#watch);

    // An action during the read, such as a click that started the server, made it stale; the next refresh comes at once.
    if (this.#actions !== actions) {
      return;
    }

    if (deps.now() - this.#autostartAt >= AUTOSTART_POLL_MS) {
      this.#autostart = await deps.autostartOn();
      this.#autostartAt = deps.now();
    }

    this.#server = server;
    this.#holder = holder;

    if (this.#pendingOpen !== null && server.kind === 'running') {
      const hash = this.#pendingOpen;

      this.#pendingOpen = null;
      await this.#openPage(hash);
    } else if (server.kind !== 'starting') {
      // The start failed: the menu says why, and nothing opens later.
      this.#pendingOpen = null;
    }

    const view = trayView({ server, holder, autostart: this.#autostart });
    const shown = JSON.stringify(view);

    if (this.#end === null && shown !== this.#shown) {
      this.#shown = shown;
      deps.host.send({ ...view, image: deps.icons[view.icon] });
    }
  }

  #wait(ms: number): Promise<void> {
    return new Promise((done) => {
      this.#wake = done;
      void this.deps.sleep(ms).then(() => done());
    });
  }

  #finish(end: TrayEnd): void {
    this.#end ??= end;
    this.#wake?.();
  }

  async #quit(end: TrayEnd): Promise<void> {
    this.deps.host.send({ quit: true });
    this.deps.host.close();
    this.#finish(end);
    await Promise.race([this.deps.host.ended, this.deps.sleep(QUIT_WAIT_MS)]);
  }

  async #message(message: Record<string, unknown>): Promise<void> {
    if (message['click'] === 'open') {
      await this.#act('open');
    } else if (typeof message['menu'] === 'string') {
      await this.#act(message['menu'] as TrayAction);
    } else if (this.#holder.kind === 'not-answering' && this.#holder.pid !== null && message['confirmed'] === `end-holder ${this.#holder.pid}`) {
      const pid = this.#holder.pid;
      const failed = await this.deps.killTree(pid);

      this.deps.log(failed === null ? `tray: ended the terminal host (pid ${pid}), which was not answering` : `tray: could not end the terminal host (pid ${pid}): ${failed.error}`, failed === null ? 'info' : 'warn');
    }

    this.#wake?.();
  }

  async #start(): Promise<void> {
    const why = await this.deps.startServer();

    if (why === null) {
      this.#watch.since = this.deps.now();
    } else {
      this.deps.log(`tray: the server did not start: ${why}`, 'warn');
    }
  }

  async #openPage(hash: string): Promise<void> {
    const link = await this.deps.openLink();

    if (link === null) {
      this.deps.log('tray: could not open the page: the server gave no link', 'warn');
    } else {
      this.deps.open(`${link}${hash}`);
    }
  }

  async #act(action: TrayAction): Promise<void> {
    const { deps } = this;
    const server = this.#server;

    this.#actions += 1;

    switch (action) {
      case 'open':
      case 'settings': {
        const hash = action === 'settings' ? '#settings' : '';

        if (server.kind === 'running') {
          await this.#openPage(hash);
          return;
        }

        this.#pendingOpen = hash;

        if (server.kind === 'stopped' || server.kind === 'not-running' || server.kind === 'did-not-start') {
          await this.#start();
        }

        return;
      }
      case 'start':
        await this.#start();
        return;
      case 'stop':
      case 'restart': {
        const failed = await deps.post(action === 'stop' ? '/shutdown' : '/restart');

        if (failed !== null) {
          deps.log(`tray: could not ${action} the server: ${failed}`, 'warn');
        }

        return;
      }
      case 'end-server': {
        if (server.kind === 'not-answering' && server.pid !== null) {
          // The process alone: a terminal host it started is its descendant, and its sessions must not end.
          const failed = await deps.endProcess(server.pid);

          deps.log(failed === null ? `tray: ended the server process (pid ${server.pid}), which was not answering; starting the server again` : `tray: could not end the server process (pid ${server.pid}): ${failed.error}`, failed === null ? 'info' : 'warn');

          if (failed === null) {
            await this.#start();
          }
        }

        return;
      }
      case 'end-holder':
        if (this.#holder.kind === 'not-answering') {
          // The ID names the process, so confirming ends no terminal host that has replaced it.
          deps.host.send({ confirm: { id: `end-holder ${this.#holder.pid}`, title: t('common.product.label'), text: this.#holder.pid === null ? t('tray.holder.end.question') : t('tray.holder.endPid.question', { pid: String(this.#holder.pid) }), ok: t('tray.holder.endConfirm.label') } });
        }

        return;
      case 'autostart': {
        const failed = await deps.setAutostart(!this.#autostart);

        if (failed !== null) {
          deps.log(`tray: could not turn autostart ${this.#autostart ? 'off' : 'on'}: ${failed}`, 'warn');
        }

        // Read again at the next refresh.
        this.#autostartAt = -Infinity;
        return;
      }
      case 'settings-file':
        deps.open(deps.settingsFile());
        return;
      case 'server-log':
        deps.open(deps.serverLog);
        return;
      case 'holder-log':
        deps.open(deps.holderLog);
        return;
      case 'folder':
        deps.open(deps.folder);
        return;
      case 'quit':
        deps.log('tray: quitting: you selected "Quit tray"');
        await this.#quit('quit');
        return;
    }
  }
}

/** What the wiring gives the tray: the platform's host, opener and process ends, and the start and autostart of `server.js start` and `autostart`. */
export interface TrayPorts {
  home: string;
  host: HostCommand;
  startServer(): Promise<string | null>;
  setAutostart(on: boolean): Promise<string | null>;
  autostartOn(): Promise<boolean>;
  killTree(pid: number): Promise<{ error: string } | null>;
  open(target: string): void;
}

/** Why the server did not take a request, or null; `reply` is its answer, null when none answered. */
function refusal(reply: { status: number; error: string | null } | null, home: string): string | null {
  return reply === null ? `the server (pid ${recordedServerPid(home) ?? 'none'}) did not answer` : reply.status === 200 ? null : (reply.error ?? `status ${reply.status}`);
}

/**
 * `server.js tray`: holds the tray lock, starts the host and runs the tray until it ends, logging to the server log; null when another tray
 * holds the lock. The lock is released before this resolves, so a tray of a new build can take it.
 */
export async function runTray(ports: TrayPorts): Promise<TrayEnd | null> {
  const { home } = ports;
  const lock = await holdTrayLock(home);

  if (lock === null) {
    return null;
  }

  const folder = volantFolderOf(home);
  /** The config folder, found without the server, which may not run. */
  const configFolder = (): string => {
    const loaded = loadConfigFolder({ home }, null, { persist: false, running: readServerRecord(home)?.configDir ?? null });

    return 'error' in loaded ? folder : loaded.dir;
  };

  let language: unknown;

  try {
    language = (readSettingsFile(configFolder()).value as { web?: { language?: unknown } } | null)?.web?.language;
  } catch {
    // Settings that cannot be read must not stop the tray, which shows why the server does not start.
  }

  setServerLanguage(String(language ?? 'system'));

  const bundle = serverBundlePath(home);
  const builds = bundleBuilds();
  const own = builds(bundle);
  const log = (line: string, level: LogLevel = 'info'): void => {
    try {
      appendFileSync(serverLogPath(home), logLine(new Date(), level, line));
    } catch {
      // A log that cannot be written must not stop the tray.
    }
  };

  try {
    log(`tray: running as pid ${process.pid}`);

    const tray = new Tray({
      host: spawnHost(ports.host),
      icons: ports.host.icons,
      read: async (watch) => ({ server: await readServer(home, bundle, builds, watch, Date.now()), holder: await readHolder(folder) }),
      autostartOn: ports.autostartOn,
      setAutostart: ports.setAutostart,
      openLink: async () => {
        const server = await findServer(home, 10_000);
        const opened = server === null ? null : await postToServer(server, '/page/open-link', {}, 10_000);
        // A server of an earlier build, before the tray restarted it, has only its one-time link to this computer's page.
        const reply = server === null || opened?.status !== 404 ? opened : await postToServer(server, '/page/link', {}, 10_000);
        const url = (reply?.body as { url?: unknown } | null | undefined)?.url;

        return typeof url === 'string' ? url : null;
      },
      startServer: ports.startServer,
      post: async (path) => {
        const server = await findServer(home, 10_000);

        return server === null ? refusal(null, home) : refusal(await postToServer(server, path, {}, 10_000), home);
      },
      killTree: ports.killTree,
      endProcess: async (pid) => {
        try {
          process.kill(pid);
          return null;
        } catch (error) {
          return { error: (error as Error).message };
        }
      },
      open: ports.open,
      settingsFile: () => join(configFolder(), 'settings.json'),
      serverLog: serverLogPath(home),
      holderLog: join(folder, LOG_FILE),
      folder,
      turnedOff: () => existsSync(trayOffPath(home)),
      newBuild: () => own !== null && builds(bundle) !== own,
      log,
      now: Date.now,
      sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    });
    const end = await tray.run();

    log(`tray: ended (${end})`, 'debug');
    return end;
  } finally {
    await new Promise((done) => lock.close(() => done(undefined)));
  }
}

export interface TrayCommandDeps {
  home: string;
  /** This platform's host, or why it has none. */
  host: HostCommand | { unsupported: string };
  /** Runs the tray in this process, holding the lock; answers why it ended, or null when another tray holds the lock. */
  run(): Promise<TrayEnd | null>;
  /** Starts `server.js tray` detached. */
  startTray(): void;
  out(text: string): void;
  err(text: string): void;
}

export const TRAY_USAGE = 'Usage: server.js tray [on | off | status]\n';

/**
 * `server.js tray`: runs the tray; `on` lets `server.js start` start it and starts it, `off` keeps it from starting and quits the running one,
 * and `status` says which and whether it runs. Exit codes: 0 done, 1 usage or no tray on this OS.
 */
export async function runTrayCommand(argv: readonly string[], deps: TrayCommandDeps): Promise<number> {
  const [verb, ...rest] = argv;

  if (rest.length > 0 || (verb !== undefined && !['on', 'off', 'status'].includes(verb))) {
    deps.err(TRAY_USAGE);
    return 1;
  }

  const off = existsSync(trayOffPath(deps.home));
  const running = await answers(trayAddress(deps.home));

  if (verb === 'status') {
    deps.out(`Tray: ${off ? 'off' : 'on'}, ${running ? 'running' : 'not running'}.${off ? ' To turn the tray on, run server.js tray on.' : ''}\n`);
    return 0;
  }

  if (verb === 'off') {
    writeFileSync(trayOffPath(deps.home), 'server.js tray off turned the tray off. To turn the tray on, run server.js tray on.\n');
    deps.out(`The tray is off. ${running ? 'The running tray will quit within seconds. ' : ''}server.js start will not start the tray.\n`);
    return 0;
  }

  if ('unsupported' in deps.host) {
    deps.err(`No tray: ${deps.host.unsupported}.\n`);
    return 1;
  }

  if (verb === 'on') {
    rmSync(trayOffPath(deps.home), { force: true });

    if (!running) {
      deps.startTray();
    }

    deps.out(`The tray is on${running ? '' : ' and starting'}. server.js start starts the tray when the tray is not running.\n`);
    return 0;
  }

  if (off) {
    deps.out('server.js tray off turned the tray off. To turn the tray on, run server.js tray on.\n');
    return 0;
  }

  const end = await deps.run();

  if (end === null) {
    deps.out('A tray is already running for this Volant Code folder.\n');
  } else if (end === 'new-build') {
    deps.startTray();
  }

  return 0;
}
