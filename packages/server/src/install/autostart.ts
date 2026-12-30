import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, posix, win32 } from 'node:path';
import { caseKey } from '@volant/domain/git/pathCase';

/**
 * What the login start and the `volant:` link run: `<runtime> <bundle> start --no-wait --home=<home folder>`. They name no config folder, so `server.js start`
 * reads config.json and `server.js config set` needs no new entries.
 */
export interface StartEntry {
  runtime: string;
  bundle: string;
  home: string;
}

export interface AutostartDeps {
  /** The user's own home folder, whose Volant Code folder gets the plain entry names; another Volant Code folder's names carry its hash. */
  osHome: string;
  env: NodeJS.ProcessEnv;
  /** Runs a program without a shell and answers its exit code and output. */
  run(command: string, args: readonly string[]): Promise<{ code: number; stdout: string }>;
  /** Whether a supervisor answers on its lock address. */
  supervisorRunning(address: string): Promise<boolean>;
  /** Asks the supervisor on the address to stop and waits until it has; false when none ran, and throws when it does not stop. */
  stopSupervisor(address: string): Promise<boolean>;
  /** The user's ID, whose launchd domain `gui/<uid>` takes the macOS agents. */
  uid?: number | undefined;
  /** Writes, removes and moves files and folders; the real file system unless a test gives its own. */
  files?: { write(path: string, data: string | Uint8Array): void; remove(path: string, folder?: boolean): void; move?(from: string, to: string): void };
}

export type Step =
  | {
      kind: 'run';
      command: string;
      args: string[];
      /** Exit codes besides 0 that count as done, such as launchctl's for a job that is not loaded. */
      ok?: number[];
      /** What the operator can run instead when it fails, such as with the privileges it lacks. */
      fix?: string;
    }
  | { kind: 'write'; path: string; content: string; utf16?: boolean }
  | { kind: 'remove'; path: string; /** Removes a folder and what it holds. */ folder?: boolean }
  | { kind: 'move'; from: string; to: string; /** Done when nothing is at `from`. */ optional?: boolean }
  | { kind: 'stop-supervisor'; address: string };

/** What is registered now: each entry's command, or null when there is none, and whether this Volant Code folder's supervisor runs. */
export interface AutostartState {
  login: string | null;
  link: string | null;
  supervisor: string | null;
  supervising: boolean;
  /** Linux only: whether the user's systemd instance lingers, starting the supervisor's unit at boot, and whether `autostart on` turned that on. */
  linger?: { on: boolean; ours: boolean };
}

/**
 * How one OS registers the login start, the `volant:` link and the supervisor; one implementation per OS (autostart/systems.ts picks it).
 * `platform` names the OS whose path and naming rules the entries follow.
 */
export interface AutostartSystem {
  platform: NodeJS.Platform;
  /** The supervisor's registration as messages name it, such as `scheduled task "Volant Code supervisor"`. */
  supervisorLabel(name: string): string;
  /** What `off` calls a supervisor registration that starts another server, such as `supervisor task`. */
  supervisorKind: string;
  /** Why `on` cannot register here, besides the paths `unsafe` refuses; null when it can. */
  refuse?(deps: AutostartDeps): string | null;
  /** Reads what is registered, changing nothing. */
  state(entry: StartEntry, deps: AutostartDeps): Promise<AutostartState>;
  /** The steps that turn the login start, the link and the supervisor on: each written over whatever is there. */
  onSteps(entry: StartEntry, deps: AutostartDeps, state: AutostartState): Step[];
  /** The steps that turn them off: each entry only while it starts this Volant Code folder's server, and this Volant Code folder's supervisor whatever started it. */
  offSteps(entry: StartEntry, state: AutostartState, deps: AutostartDeps): Step[];
}

/** The link's target names no URL argument, so nothing from a web page reaches the command. */
export const LINK_URL = 'volant:start';

/** The hash that names another Volant Code folder's entries apart from the user's own; empty for the user's own. */
export function nameSuffix(entry: StartEntry, osHome: string, platform: NodeJS.Platform): string {
  const resolve = platform === 'win32' ? win32.resolve : posix.resolve;
  const same = caseKey(resolve(entry.home), platform) === caseKey(resolve(osHome), platform);

  return same ? '' : createHash('sha256').update(resolve(entry.home)).digest('hex').slice(0, 8);
}

export function startArguments(entry: StartEntry): string[] {
  return [entry.runtime, entry.bundle, 'start', '--no-wait', `--home=${entry.home}`];
}

/** What the supervisor task or unit runs: `<runtime> <bundle> supervise --home=<home folder>`, naming no config folder, as the start entries do. */
export function superviseArguments(entry: StartEntry): string[] {
  return [entry.runtime, entry.bundle, 'supervise', `--home=${entry.home}`];
}

/** The prefix of the macOS launchd agents' labels and the link app's bundle ID. */
export const LAUNCHD_PREFIX = 'com.volantcode';

/**
 * The supervisor's scheduled task, `Volant Code supervisor`, its systemd user unit, `volant-supervisor.service`, or its launchd agent's label,
 * `com.volantcode.supervisor`; another Volant Code folder's carry its hash.
 */
export function supervisorName(entry: StartEntry, osHome: string, platform: NodeJS.Platform): string {
  const hash = nameSuffix(entry, osHome, platform);

  if (platform === 'win32') {
    return hash === '' ? 'Volant Code supervisor' : `Volant Code supervisor ${hash}`;
  }

  if (platform === 'darwin') {
    return hash === '' ? `${LAUNCHD_PREFIX}.supervisor` : `${LAUNCHD_PREFIX}.supervisor.${hash}`;
  }

  return hash === '' ? 'volant-supervisor.service' : `volant-supervisor-${hash}.service`;
}

/**
 * Whether a registered supervisor command runs this Volant Code folder's bundle: on Windows `"<wscript>" //B //Nologo //E:JScript "<launcher>" "<runtime>"
 * "<bundle>" "supervise"`, elsewhere `"<runtime>" "<bundle>" "supervise"`, so a command that only mentions the bundle is another program's.
 */
export function supervisesBundle(command: string, entry: StartEntry, platform: NodeJS.Platform): boolean {
  const shape = platform === 'win32' ? /^"[^"]*" \/\/B \/\/Nologo \/\/E:JScript "[^"]*" "[^"]*" "([^"]*)" "supervise"/ : /^"[^"]*" "([^"]*)" "supervise"/;
  const script = shape.exec(command)?.[1];

  return script !== undefined && caseKey(script, platform) === caseKey(entry.bundle, platform);
}

/**
 * Why an entry cannot be written safely, or null. Windows expands `%` in a link's command and every platform splits at `"`; a desktop entry's
 * `Exec` and the macOS link's shell command also give meaning to `\`, `$` and \`, which a quoted path would then need escaped twice, so those
 * are refused instead.
 */
export function unsafe(entry: StartEntry, platform: NodeJS.Platform): string | null {
  const refused = platform === 'win32' ? /["%\r\n]/ : /["%\r\n\\$`]/;
  const path = [entry.runtime, entry.bundle, entry.home].find((one) => refused.test(one));

  return path === undefined ? null : `${path} holds a character the login start cannot quote safely (${platform === 'win32' ? '" % or a line break' : '" % \\ $ ` or a line break'})`;
}

/** One command line for Windows, each argument quoted, with trailing backslashes doubled so they do not escape the closing quote. */
export function windowsCommandLine(args: readonly string[]): string {
  return args.map((arg) => `"${arg.replace(/(\\+)$/, '$1$1')}"`).join(' ');
}

/** A desktop entry's `Exec`, each argument quoted; `unsafe` has refused every character that would need escaping. */
export function desktopExec(args: readonly string[]): string {
  return args.map((arg) => `"${arg}"`).join(' ');
}

/** Whether a registered command starts this Volant Code folder's server: its second quoted argument, the script Node runs, is this Volant Code folder's bundle. */
export function namesBundle(command: string, entry: StartEntry, platform: NodeJS.Platform): boolean {
  const script = /^"[^"]*" "([^"]*)" "start"/.exec(command)?.[1];

  return script !== undefined && caseKey(script, platform) === caseKey(entry.bundle, platform);
}

/**
 * One line for each Node.js that this Volant Code folder's entries name and that no longer exists, with the entries that need it. In every
 * platform's command, the Node.js is the quoted argument before the bundle.
 */
function missingNode(entries: readonly (readonly [name: string, command: string | null])[], cli: AutostartCli): string {
  const missing = new Map<string, string[]>();

  for (const [name, command] of entries) {
    const runtime = /"([^"]*)" "[^"]*" "(?:start|supervise)"/.exec(command ?? '')?.[1];

    if (runtime !== undefined && !cli.exists(runtime)) {
      missing.set(runtime, [...(missing.get(runtime) ?? []), name]);
    }
  }

  return [...missing].map(([runtime, names]) => `Missing Node.js: ${runtime}. These parts cannot start without that Node.js: ${names.join(', ')}. To use the Node.js you have now, run: node "${cli.bundle}" autostart on\n`).join('');
}

export function describeStep(step: Step): string {
  switch (step.kind) {
    case 'run':
      return `run ${windowsCommandLine([step.command, ...step.args])}`;
    case 'write':
      return `write ${step.path}${step.utf16 === true ? ' (UTF-16)' : ''}:\n${step.content}`;
    case 'remove':
      return `remove ${step.path}`;
    case 'move':
      return `move ${step.from} to ${step.to}${step.optional === true ? ' if it is there' : ''}`;
    case 'stop-supervisor':
      return `stop the supervisor on ${step.address}`;
  }
}

/** Runs the steps in order and stops at the first that fails, answering why. */
export async function applySteps(steps: readonly Step[], deps: AutostartDeps): Promise<string | null> {
  const files = deps.files ?? {
    write: (path: string, data: string | Uint8Array) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data);
    },
    remove: (path: string, folder?: boolean) => rmSync(path, { force: true, recursive: folder === true }),
    move: (from: string, to: string) => renameSync(from, to),
  };

  for (const step of steps) {
    try {
      if (step.kind === 'write') {
        // schtasks reads a task definition as UTF-16 with a byte order mark.
        files.write(step.path, step.utf16 === true ? Buffer.from(`\ufeff${step.content}`, 'utf16le') : step.content);
      } else if (step.kind === 'remove') {
        files.remove(step.path, step.folder);
      } else if (step.kind === 'move') {
        if (!(step.optional === true && !existsSync(step.from))) {
          (files.move ?? renameSync)(step.from, step.to);
        }
      } else if (step.kind === 'stop-supervisor') {
        await deps.stopSupervisor(step.address);
      } else {
        const result = await deps.run(step.command, step.args);

        if (result.code !== 0 && !(step.ok ?? []).includes(result.code)) {
          return `${describeStep(step)} failed with exit code ${result.code}: ${result.stdout.trim()}${step.fix === undefined ? '' : `\n${step.fix}`}`;
        }
      }
    } catch (error) {
      return `${describeStep(step).split('\n')[0]} failed: ${String(error)}`;
    }
  }

  return null;
}

export interface AutostartCli extends AutostartDeps {
  /** This OS's registrations, or null where autostart has none. */
  system: AutostartSystem | null;
  /** This OS's name, for the refusal where it has none. */
  os: string;
  /** The Volant Code folder's parent, resolved. */
  home: string;
  /** The runtime running the command, which the entries run. */
  runtime: string;
  /** Whether that runtime is VS Code's Electron. */
  electron: boolean;
  /** The installed server, `<home folder>/.volant/server.js`. */
  bundle: string;
  /** The config folder `server.js start` reads from config.json, imported first when there is none, or why config.json cannot be used. */
  configDir(persist: boolean): Promise<string | { error: string }>;
  exists(path: string): boolean;
  out(text: string): void;
  err(text: string): void;
}

/**
 * Whether the login start runs this Volant Code folder's server, as the tray's Start automatically shows. An entry whose Node.js is gone, as after a
 * version manager's upgrade, starts nothing, so it counts as off: turning autostart on writes it again.
 */
export async function autostartOn(cli: AutostartCli): Promise<boolean> {
  if (cli.system === null) {
    return false;
  }

  const entry: StartEntry = { runtime: cli.runtime, bundle: cli.bundle, home: cli.home };
  const { login } = await cli.system.state(entry, cli);

  return login !== null && namesBundle(login, entry, cli.system.platform) && cli.exists(/^"([^"]*)"/.exec(login)![1]!);
}

/**
 * Gives autostart the PATH of `cli.env`, keeping the runtime it runs and, on Linux, whether the user lingers; answers why it could not, or null
 * when it is done or autostart is off. Windows entries keep no PATH.
 */
export async function refreshAutostartPath(cli: AutostartCli): Promise<string | null> {
  const { system } = cli;

  if (system === null || system.platform === 'win32') {
    return null;
  }

  const entry: StartEntry = { runtime: cli.runtime, bundle: cli.bundle, home: cli.home };
  const state = await system.state(entry, cli);
  const { login, link, supervisor, linger } = state;

  if (login === null || !namesBundle(login, entry, system.platform)) {
    return null;
  }

  if (link === null || !namesBundle(link, entry, system.platform) || supervisor === null || !supervisesBundle(supervisor, entry, system.platform)) {
    return `Autostart keeps its old PATH, because part of autostart is off or starts another server. To turn on every part with this terminal's PATH, run: node "${cli.bundle}" autostart on`;
  }

  const refused = system.refuse?.(cli) ?? null;

  if (refused !== null) {
    return `Autostart keeps its old PATH: ${refused}.`;
  }

  // As lingering already, so the steps neither turn it on nor record that they did.
  const kept: AutostartState = linger === undefined ? state : { ...state, linger: { on: true, ours: linger.ours } };

  return applySteps(system.onSteps({ ...entry, runtime: /^"([^"]*)"/.exec(login)![1]! }, cli, kept), cli);
}

export const AUTOSTART_USAGE ='Usage: server.js autostart [on | off] [--dry-run]\n';

/**
 * `server.js autostart`: shows, turns on or turns off the login-time start and the `volant:` link, which both run `server.js start` for this Volant Code folder with
 * the Node.js that runs this command, and the supervisor, which runs `server.js supervise`. `--dry-run` prints the changes and makes none. Exit codes: 0 done, 1
 * usage or refused, 3 a change failed.
 */
export async function runAutostart(rest: readonly string[], cli: AutostartCli): Promise<number> {
  const words = rest.filter((argument) => !argument.startsWith('--'));
  const flags = rest.filter((argument) => argument.startsWith('--'));
  const verb = words[0] ?? 'status';
  if (words.length > 1 || !['status', 'on', 'off'].includes(verb) || flags.some((argument) => argument !== '--dry-run') || (verb === 'status' && flags.length > 0)) {
    cli.err(AUTOSTART_USAGE);
    return 1;
  }

  const system = cli.system;

  if (system === null) {
    cli.err(`server.js autostart works on Windows, Linux and macOS, not ${cli.os}.\n`);
    return 1;
  }

  const platform = system.platform;

  if (cli.electron) {
    cli.err(`Run server.js autostart with Node.js, as node ${cli.bundle} autostart, so the server does not start with VS Code's runtime.\n`);
    return 1;
  }

  const entry: StartEntry = { runtime: cli.runtime, bundle: cli.bundle, home: cli.home };
  const state = await system.state(entry, cli);
  let folder = '';
  const ours = state.link !== null && namesBundle(state.link, entry, platform);

  const supervisor = state.supervisor !== null && supervisesBundle(state.supervisor, entry, platform);

  if (verb === 'status') {
    const running = state.supervising ? 'running' : 'not running';

    cli.out(
      `Login start: ${state.login ?? 'off'}\nvolant: link: ${state.link === null ? 'off' : `${state.link}${ours ? '' : " (another Volant Code folder's server)"}`}\n` +
        `Supervisor: ${state.supervisor === null ? `off${state.supervising ? ", but one is running for this Volant Code folder" : ''}` : `${state.supervisor} (${supervisor ? running : `another Volant Code folder's server; this Volant Code folder's is ${running}`})`}\n` +
        (state.linger === undefined ? '' : `Start at boot: ${state.linger.on ? `on (lingering${state.linger.ours ? ', which server.js autostart on turned on' : ''})` : 'off (no lingering)'}\n`) +
        missingNode([['login start', state.login], ['volant: link', ours ? state.link : null], ['supervisor', supervisor ? state.supervisor : null]], cli),
    );
    return 0;
  }

  if (verb === 'on') {
    const why = unsafe(entry, platform);

    if (why !== null) {
      cli.err(`Refused: ${why}.\n`);
      return 1;
    }

    const refused = system.refuse?.(cli) ?? null;

    if (refused !== null) {
      cli.err(`Refused: ${refused}.\n`);
      return 1;
    }

    if (!cli.exists(entry.bundle)) {
      cli.err(`No server is installed in ${entry.bundle}. First run npx volant-code@latest, or npm run install-local in the repository.\n`);
      return 1;
    }

    // The tray can still run on a Node.js that an upgrade removed, which would start nothing.
    if (!cli.exists(entry.runtime)) {
      cli.err(`Refused: ${entry.runtime}, which runs this command, was removed. In a terminal, run: node "${entry.bundle}" autostart on\n`);
      return 1;
    }

    // The entries start a server on config.json's folder, so one that cannot be used would leave every login start refused.
    const configDir = await cli.configDir(!flags.includes('--dry-run'));

    if (typeof configDir !== 'string') {
      cli.err(`Refused: ${configDir.error}.\n`);
      return 1;
    }

    folder = configDir;
  }

  const steps = verb === 'on' ? system.onSteps(entry, cli, state) : system.offSteps(entry, state, cli);

  if (flags.includes('--dry-run')) {
    cli.out(steps.length === 0 ? 'Nothing to change.\n' : steps.map((step) => `Would ${describeStep(step)}\n`).join(''));
    return 0;
  }

  const failed = await applySteps(steps, cli);

  if (failed !== null) {
    cli.err(`${failed}\n`);
    return 3;
  }

  const name = supervisorName(entry, cli.osHome, platform);
  // Where the supervisor's unit starts with the user's systemd instance at boot, the server starts then; elsewhere at login.
  const when = state.linger === undefined ? 'at login' : 'at boot';

  if (verb === 'on') {
    cli.out(
      `The server now starts ${when}, and ${LINK_URL} links start the server, for ${entry.home}, with the config folder config.json names, now ${folder}.${state.link !== null && !ours ? ` This replaced the link that ran ${state.link}.` : ''}` +
        ` A supervisor, the ${system.supervisorLabel(name)}, starts the server again if the server stops without server.js --stop.\n`,
    );
  } else {
    const kept = [
      state.login !== null && !namesBundle(state.login, entry, platform) ? 'login entry' : null,
      state.link !== null && !ours ? 'volant: link' : null,
      state.supervisor !== null && !supervisor ? system.supervisorKind : null,
    ].filter((one) => one !== null);
    const list = kept.length === 1 ? kept[0] : `${kept.slice(0, -1).join(', the ')} and the ${kept.at(-1)}`;

    cli.out(
      kept.length === 0
        ? `The server no longer starts ${when}, volant: links no longer start the server, and no supervisor starts the server again.\n`
        : `The ${list} ${kept.length === 1 ? 'starts' : 'start'} another server, so the ${kept.length === 1 ? 'entry was' : 'entries were'} not changed. Everything else that autostart added for this Volant Code folder was removed.\n`,
    );
  }

  return 0;
}
