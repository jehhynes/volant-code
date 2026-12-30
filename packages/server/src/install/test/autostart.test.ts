import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { autostartOn, AUTOSTART_USAGE, refreshAutostartPath, runAutostart, supervisesBundle, supervisorName, windowsCommandLine } from '../autostart.js';
import { LINGER_LINE, linuxAutostart, supervisorUnit } from '../autostart/linux.js';
import { agentCommand, launchAgent, linkScript, LSREGISTER, macAutostart } from '../autostart/macos.js';
import { HIDDEN_LAUNCHER, LINK_KEY, regValue, RUN_KEY, runValueName, supervisorTaskXml, taskCommand, windowsAutostart } from '../autostart/windows.js';
import { supervisorAddress, supervisorOffPath } from '../../lifecycle/supervise.js';
import type { AutostartCli } from '../autostart.js';

const REG = 'C:\\Windows\\System32\\reg.exe';
const SCHTASKS = 'C:\\Windows\\System32\\schtasks.exe';
const WSCRIPT = 'C:\\Windows\\System32\\wscript.exe';
const LAUNCHER = 'C:\\Users\\me\\.volant\\run-hidden.js';
const TASK_XML = 'C:\\Users\\me\\.volant\\supervisor-task.xml';
const TASK = 'Volant Code supervisor';
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const BUNDLE = 'C:\\Users\\me\\.volant\\server.js';
const COMMAND = `"${NODE}" "${BUNDLE}" "start" "--no-wait" "--home=C:\\Users\\me"`;
const SUPERVISOR = `"${WSCRIPT}" //B //Nologo //E:JScript "${LAUNCHER}" "${NODE}" "${BUNDLE}" "supervise" "--home=C:\\Users\\me"`;

/** A `reg query` answer as reg.exe prints it. */
const answer = (key: string, name: string, data: string): string => `\r\n${key}\r\n    ${name}    REG_SZ    ${data}\r\n\r\n`;

interface Fake {
  cli: AutostartCli;
  runs: string[][];
  out: string[];
  err: string[];
  /** reg.exe's registry: key and value name to data. */
  registry: Map<string, string>;
  /** schtasks.exe's tasks: name to definition. */
  tasks: Map<string, string>;
  /** The files the steps wrote, which never reach the disk. */
  files: Map<string, string | Uint8Array>;
  /** Whether this Volant Code folder's supervisor answers on its lock. */
  supervising: { now: boolean; stops: string[] };
}

function fake(overrides: Partial<AutostartCli> = {}): Fake {
  const runs: string[][] = [];
  const out: string[] = [];
  const err: string[] = [];
  const registry = new Map<string, string>();
  const tasks = new Map<string, string>();
  const files = new Map<string, string | Uint8Array>();
  const supervising = { now: false, stops: [] as string[] };
  const missing = { code: 1, stdout: 'ERROR: The system cannot find the file specified.' };
  const cli: AutostartCli = {
    system: windowsAutostart,
    os: 'win32',
    osHome: 'C:\\Users\\me',
    env: { SystemRoot: 'C:\\Windows', USERDOMAIN: 'PC', USERNAME: 'me' },
    supervisorRunning: async () => supervising.now,
    stopSupervisor: async (address) => {
      supervising.stops.push(address);

      const was = supervising.now;

      supervising.now = false;
      return was;
    },
    files: { write: (path, data) => void files.set(path, data), remove: (path) => void files.delete(path) },
    run: async (command, args) => {
      runs.push([command, ...args]);

      if (command === SCHTASKS) {
        const [verb, , name] = args;

        if (verb === '/create') {
          const data = files.get(args[args.indexOf('/xml') + 1]!);

          if (!(data instanceof Uint8Array)) {
            return missing;
          }

          tasks.set(name!, Buffer.from(data).toString('utf16le').replace(/^\ufeff/, ''));
        } else if (verb === '/query' || verb === '/run' || verb === '/delete') {
          if (!tasks.has(name!)) {
            return missing;
          }

          if (verb === '/query') {
            return { code: 0, stdout: tasks.get(name!)! };
          }

          if (verb === '/run') {
            supervising.now = true;
          } else {
            tasks.delete(name!);
          }
        }

        return { code: 0, stdout: 'SUCCESS' };
      }

      const [verb, key, which, name] = args;
      const slot = `${key}|${which === '/ve' ? '(Default)' : name}`;

      if (verb === 'query') {
        return registry.has(slot) ? { code: 0, stdout: answer(key!, which === '/ve' ? '(Default)' : name!, registry.get(slot)!) } : { code: 1, stdout: 'ERROR: The system was unable to find the specified registry key or value.' };
      }

      if (verb === 'add') {
        registry.set(slot, args[args.indexOf('/d') + 1]!);
      } else if (verb === 'delete') {
        for (const each of [...registry.keys()].filter((one) => (which === '/v' ? one === slot : one.startsWith(key!)))) {
          registry.delete(each);
        }
      }

      return { code: 0, stdout: 'The operation completed successfully.' };
    },
    home: 'C:\\Users\\me',
    runtime: NODE,
    electron: false,
    bundle: BUNDLE,
    configDir: async (persist) => (persisted.push(persist), 'C:\\Users\\me\\.claude\\volant'),
    exists: () => true,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    ...overrides,
  };

  return { cli, runs, out, err, registry, tasks, files, supervising };
}

/** Each persist argument runAutostart passed to configDir. */
const persisted: boolean[] = [];

const changes = (runs: string[][]): string[][] => runs.filter((run) => run[1] !== 'query' && run[1] !== '/query');

describe('autostartOn', () => {
  it('counts as on only while the Node.js its login entry runs exists', async () => {
    const { cli } = fake();

    expect(await autostartOn(cli)).toBe(false);
    expect(await runAutostart(['on'], cli)).toBe(0);
    expect(await autostartOn(cli)).toBe(true);
    // A later install runs on another Node.js, after the entry's was removed.
    expect(await autostartOn({ ...cli, runtime: 'C:\\new\\node.exe', exists: (path) => path !== NODE })).toBe(false);
  });
});

describe('windowsCommandLine', () => {
  it('quotes every argument and doubles trailing backslashes so they do not escape the closing quote', () => {
    expect(windowsCommandLine(['C:\\Program Files\\nodejs\\node.exe', '--home=D:\\'])).toBe('"C:\\Program Files\\nodejs\\node.exe" "--home=D:\\\\"');
  });
});

describe('regValue', () => {
  it("reads a reg query answer's data, spaces included, and nothing from an error", () => {
    expect(regValue(answer(RUN_KEY, 'Volant Code', COMMAND))).toBe(COMMAND);
    expect(regValue('ERROR: The system was unable to find the specified registry key or value.')).toBeNull();
  });
});

describe('server.js autostart on Windows', () => {
  it('writes the Run value and the volant: link with reg.exe from System32, both running server.js start for this Volant Code folder, with no URL argument, and registers and runs the supervisor task', async () => {
    const { cli, runs, out, registry, tasks, files, supervising } = fake();

    expect(await runAutostart(['on'], cli)).toBe(0);
    expect(changes(runs)).toEqual([
      [REG, 'add', RUN_KEY, '/v', 'Volant Code', '/t', 'REG_SZ', '/d', COMMAND, '/f'],
      [REG, 'add', LINK_KEY, '/ve', '/t', 'REG_SZ', '/d', 'URL:Volant Code', '/f'],
      [REG, 'add', LINK_KEY, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f'],
      [REG, 'add', `${LINK_KEY}\\shell\\open\\command`, '/ve', '/t', 'REG_SZ', '/d', COMMAND, '/f'],
      [SCHTASKS, '/create', '/tn', TASK, '/xml', TASK_XML, '/f'],
      [SCHTASKS, '/run', '/tn', TASK],
    ]);
    expect(COMMAND).not.toContain('%');
    // The definition was read from a UTF-16 file, which is then removed; the launcher stays for the task to run.
    expect([...files.keys()]).toEqual([LAUNCHER]);
    expect(files.get(LAUNCHER)).toBe(HIDDEN_LAUNCHER);
    expect(taskCommand(tasks.get(TASK)!)).toBe(SUPERVISOR);
    // A supervisor running an older definition is asked to stop before the task runs the new one.
    expect(supervising.stops).toEqual([supervisorAddress('C:\\Users\\me', 'win32')]);
    expect(out.join('')).toBe('The server now starts at login, and volant:start links start the server, for C:\\Users\\me, with the config folder config.json names, now C:\\Users\\me\\.claude\\volant. A supervisor, the scheduled task "Volant Code supervisor", starts the server again if the server stops without server.js --stop.\n');
    expect(COMMAND).not.toContain('--config');
    expect(SUPERVISOR).not.toContain('--config');

    out.length = 0;
    expect(await runAutostart([], cli)).toBe(0);
    expect(out.join('')).toBe(`Login start: ${COMMAND}\nvolant: link: ${COMMAND}\nSupervisor: ${SUPERVISOR} (running)\n`);
    expect(registry.size).toBe(4);
    expect(tasks.size).toBe(1);
  });

  it('defines the supervisor task to start hidden at this user\'s logon, with no window, time limit or battery stop, at normal priority, and to start again after a failure', () => {
    const { cli } = fake();
    const xml = supervisorTaskXml({ runtime: NODE, bundle: BUNDLE, home: 'C:\\Users\\me' }, cli);
    const settings = /<Settings>[\s\S]*<\/Settings>/.exec(xml)![0];

    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-16"?>\r\n<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">')).toBe(true);
    expect(xml).toContain('<LogonTrigger>\r\n      <Repetition>\r\n        <Interval>PT5M</Interval>\r\n        <StopAtDurationEnd>false</StopAtDurationEnd>\r\n      </Repetition>\r\n      <Enabled>true</Enabled>\r\n      <UserId>PC\\me</UserId>\r\n    </LogonTrigger>');
    expect(xml).toContain('<Principal id="Author">\r\n      <UserId>PC\\me</UserId>\r\n      <LogonType>InteractiveToken</LogonType>\r\n      <RunLevel>LeastPrivilege</RunLevel>');
    for (const setting of ['<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>', '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>', '<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>', '<Hidden>true</Hidden>', '<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>', '<Priority>4</Priority>', '<RestartOnFailure>\r\n      <Interval>PT1M</Interval>\r\n      <Count>10</Count>\r\n    </RestartOnFailure>']) {
      expect(settings).toContain(setting);
    }
    expect(xml).toContain(`<Command>${WSCRIPT}</Command>`);
    expect(taskCommand(xml)).toBe(SUPERVISOR);

    // Text is escaped for XML, and read back unescaped.
    const odd = supervisorTaskXml({ runtime: NODE, bundle: 'C:\\A&B<C>\\.volant\\server.js', home: 'C:\\A&B<C>' }, cli);

    expect(odd).toContain('<Description>Starts the Volant Code server for C:\\A&amp;B&lt;C&gt; again');
    expect(taskCommand(odd)).toBe(`"${WSCRIPT}" //B //Nologo //E:JScript "C:\\A&B<C>\\.volant\\run-hidden.js" "${NODE}" "C:\\A&B<C>\\.volant\\server.js" "supervise" "--home=C:\\A&B<C>"`);
  });

  it('names the Run value and the supervisor task by hash for another Volant Code folder, so a test Volant Code folder never replaces the real one', async () => {
    const { cli, runs } = fake({ home: 'D:\\scratch', bundle: 'D:\\scratch\\.volant\\server.js' });
    const entry = { runtime: NODE, bundle: cli.bundle, home: cli.home };
    const name = runValueName(entry, cli.osHome);
    const task = supervisorName(entry, cli.osHome, 'win32');

    expect(name).toMatch(/^Volant Code [0-9a-f]{8}$/);
    expect(task).toBe(`Volant Code supervisor ${name.slice('Volant Code '.length)}`);
    expect(await runAutostart(['on'], cli)).toBe(0);
    expect(changes(runs)[0]).toEqual([REG, 'add', RUN_KEY, '/v', name, '/t', 'REG_SZ', '/d', `"${NODE}" "D:\\scratch\\.volant\\server.js" "start" "--no-wait" "--home=D:\\scratch"`, '/f']);
    expect(changes(runs).slice(4)).toEqual([
      [SCHTASKS, '/create', '/tn', task, '/xml', 'D:\\scratch\\.volant\\supervisor-task.xml', '/f'],
      [SCHTASKS, '/run', '/tn', task],
    ]);
  });

  it('prints the changes on --dry-run and makes none', async () => {
    const { cli, runs, out, files, tasks, supervising } = fake();

    persisted.length = 0;
    expect(await runAutostart(['on', '--dry-run'], cli)).toBe(0);
    expect(changes(runs)).toEqual([]);
    // A dry run reads the config folder without importing it into config.json.
    expect(persisted).toEqual([false]);
    expect([files.size, tasks.size, supervising.stops.length]).toEqual([0, 0, 0]);
    expect(out.join('')).toContain(`Would run "${REG}" "add" "${RUN_KEY}" "/v" "Volant Code" "/t" "REG_SZ" "/d"`);
    expect(out.join('')).toContain(`Would write ${TASK_XML} (UTF-16):\n<?xml`);
    expect(out.join('')).toContain(`Would stop the supervisor on ${supervisorAddress('C:\\Users\\me', 'win32')}\n`);
    expect(out.join('').split('\n').filter((line) => line.startsWith('Would run'))).toHaveLength(6);
  });

  it("turns all three off, deleting the supervisor task before stopping the supervisor, and leaves entries that start another Volant Code folder's server", async () => {
    const mine = fake();

    await runAutostart(['on'], mine.cli);
    mine.runs.length = 0;
    mine.supervising.stops.length = 0;
    expect(await runAutostart(['off'], mine.cli)).toBe(0);
    expect(changes(mine.runs)).toEqual([
      [REG, 'delete', RUN_KEY, '/v', 'Volant Code', '/f'],
      [REG, 'delete', LINK_KEY, '/f'],
      [SCHTASKS, '/delete', '/tn', TASK, '/f'],
    ]);
    expect(mine.supervising.stops).toEqual([supervisorAddress('C:\\Users\\me', 'win32')]);
    expect([mine.registry.size, mine.tasks.size]).toEqual([0, 0]);
    expect(mine.out.at(-1)).toBe('The server no longer starts at login, volant: links no longer start the server, and no supervisor starts the server again.\n');
    // The marker that makes a supervisor the task had already launched exit once it takes its lock.
    expect([...mine.files.keys()]).toEqual([supervisorOffPath('C:\\Users\\me')]);
    expect(changes(mine.runs).length).toBe(3);

    // Turning on again removes it.
    await runAutostart(['on'], mine.cli);
    expect([...mine.files.keys()]).toEqual([LAUNCHER]);

    const other = fake();

    other.registry.set(`${RUN_KEY}|Volant Code`, COMMAND);
    other.registry.set(`${LINK_KEY}\\shell\\open\\command|(Default)`, '"node" "D:\\other\\.volant\\server.js" "start"');
    expect(await runAutostart(['off'], other.cli)).toBe(0);
    expect(changes(other.runs)).toEqual([[REG, 'delete', RUN_KEY, '/v', 'Volant Code', '/f']]);
    expect(other.supervising.stops).toEqual([]);
    expect(other.out.at(-1)).toBe("The volant: link starts another server, so the entry was not changed. Everything else that autostart added for this Volant Code folder was removed.\n");

    // Entries under the same names whose command runs another script, even one that mentions this bundle, are left alone.
    const foreign = fake();

    foreign.registry.set(`${RUN_KEY}|Volant Code`, `"C:\\tool.exe" "C:\\other.js" "start" "${BUNDLE}"`);
    foreign.registry.set(`${LINK_KEY}\\shell\\open\\command|(Default)`, `"C:\\tool.exe" "${BUNDLE}x" "start"`);
    foreign.tasks.set(TASK, '<Task><Actions><Exec><Command>C:\\tool.exe</Command><Arguments>"D:\\other\\.volant\\server.js" "supervise"</Arguments></Exec></Actions></Task>');
    expect(await runAutostart(['off'], foreign.cli)).toBe(0);
    expect(changes(foreign.runs)).toEqual([]);
    expect(foreign.tasks.size).toBe(1);
    expect(foreign.out.at(-1)).toBe("The login entry, the volant: link and the supervisor task start another server, so the entries were not changed. Everything else that autostart added for this Volant Code folder was removed.\n");

    // A task shaped like the supervisor's whose script is another, with this bundle only as an argument, is another program's too.
    const lookalike = fake();

    lookalike.tasks.set(TASK, `<Task><Actions><Exec><Command>${WSCRIPT}</Command><Arguments>//B //Nologo //E:JScript "${LAUNCHER}" "${NODE}" "C:\\other.js" "${BUNDLE}" "supervise"</Arguments></Exec></Actions></Task>`);
    expect(await runAutostart(['off'], lookalike.cli)).toBe(0);
    expect(changes(lookalike.runs)).toEqual([]);
    expect(lookalike.tasks.size).toBe(1);
    expect(supervisesBundle(`"/usr/bin/node" "/tool.js" "/home/me/.volant/server.js" "supervise"`, { runtime: '/usr/bin/node', bundle: '/home/me/.volant/server.js', home: '/home/me' }, 'linux')).toBe(false);
    expect(supervisesBundle(`"/usr/bin/node" "/home/me/.volant/server.js" "supervise"`, { runtime: '/usr/bin/node', bundle: '/home/me/.volant/server.js', home: '/home/me' }, 'linux')).toBe(true);

    // This home's supervisor is stopped whatever started it.
    const loose = fake();

    loose.supervising.now = true;
    expect(await runAutostart([], loose.cli)).toBe(0);
    expect(loose.out.at(-1)).toBe('Login start: off\nvolant: link: off\nSupervisor: off, but one is running for this Volant Code folder\n');
    expect(await runAutostart(['off'], loose.cli)).toBe(0);
    expect(loose.supervising.stops).toEqual([supervisorAddress('C:\\Users\\me', 'win32')]);
    expect(changes(loose.runs)).toEqual([]);

    const none = fake();

    expect(await runAutostart(['off', '--dry-run'], none.cli)).toBe(0);
    expect(none.out).toEqual(['Nothing to change.\n']);
  });

  it('says when turning on replaced the link of another Volant Code folder', async () => {
    const { cli, out, registry } = fake();

    registry.set(`${LINK_KEY}\\shell\\open\\command|(Default)`, '"node" "D:\\other\\.volant\\server.js" "start"');
    expect(await runAutostart(['on'], cli)).toBe(0);
    expect(out.join('')).toContain('This replaced the link that ran "node" "D:\\other\\.volant\\server.js" "start".');
  });

  it('refuses usage errors, VS Code\'s runtime, other platforms, unquotable paths, an unnamed user and a missing server, changing nothing', async () => {
    for (const rest of [['maybe'], ['on', 'off'], ['on', '--force'], ['--dry-run'], ['on', '--config=D:\\cfg']]) {
      const { cli, runs, err } = fake();

      expect(await runAutostart(rest, cli)).toBe(1);
      expect(err).toEqual([AUTOSTART_USAGE]);
      expect(runs).toEqual([]);
    }

    const cases: Array<[Partial<AutostartCli>, string]> = [
      [{ electron: true }, `Run server.js autostart with Node.js, as node ${BUNDLE} autostart, so the server does not start with VS Code's runtime.\n`],
      [{ system: null, os: 'freebsd' }, 'server.js autostart works on Windows, Linux and macOS, not freebsd.\n'],
      [{ home: 'C:\\Users\\100%', bundle: 'C:\\Users\\100%\\.volant\\server.js' }, 'Refused: C:\\Users\\100%\\.volant\\server.js holds a character the login start cannot quote safely (" % or a line break).\n'],
      [{ env: { SystemRoot: 'C:\\Windows' } }, 'Refused: USERNAME is not set, so the supervisor task cannot name the user whose logon starts it.\n'],
      [{ exists: () => false }, `No server is installed in ${BUNDLE}. First run npx volant-code@latest, or npm run install-local in the repository.\n`],
      [{ exists: (path: string) => path !== NODE }, `Refused: ${NODE}, which runs this command, was removed. In a terminal, run: node "${BUNDLE}" autostart on\n`],
      [{ configDir: async () => ({ error: 'C:\\Users\\me\\.volant\\config.json is not valid JSON; fix it, or run server.js config set configDir <folder>' }) }, 'Refused: C:\\Users\\me\\.volant\\config.json is not valid JSON; fix it, or run server.js config set configDir <folder>.\n'],
    ];

    for (const [overrides, message] of cases) {
      const { cli, runs, err, files } = fake(overrides);

      expect(await runAutostart(['on'], cli)).toBe(1);
      expect(err).toEqual([message]);
      expect(changes(runs)).toEqual([]);
      expect(files.size).toBe(0);
    }
  });

  it('stops at a failed change and names it', async () => {
    const { cli, runs, err } = fake();
    const run = cli.run;

    cli.run = async (command, args) => (args[0] === 'add' && args[1] === LINK_KEY ? { code: 1, stdout: 'ERROR: Access is denied.' } : run(command, args));
    expect(await runAutostart(['on'], cli)).toBe(3);
    expect(changes(runs)).toHaveLength(1);
    expect(err.join('')).toBe(`run "${REG}" "add" "${LINK_KEY}" "/ve" "/t" "REG_SZ" "/d" "URL:Volant Code" "/f" failed with exit code 1: ERROR: Access is denied.\n`);

    // A supervisor that does not stop fails the step, and the task is not run.
    const stuck = fake();

    stuck.cli.stopSupervisor = async () => {
      throw new Error('the supervisor on its pipe did not stop within 5 seconds');
    };
    expect(await runAutostart(['on'], stuck.cli)).toBe(3);
    expect(stuck.err.join('')).toBe(`stop the supervisor on ${supervisorAddress('C:\\Users\\me', 'win32')} failed: Error: the supervisor on its pipe did not stop within 5 seconds\n`);
    expect(changes(stuck.runs).at(-1)).toEqual([SCHTASKS, '/create', '/tn', TASK, '/xml', TASK_XML, '/f']);
  });
});

describe('server.js autostart on Linux', () => {
  let xdg: string;

  beforeEach(() => {
    xdg = mkdtempSync(join(tmpdir(), 'volant-autostart-'));
  });

  afterEach(() => {
    rmSync(xdg, { recursive: true, force: true });
  });

  const linux = (overrides: Partial<AutostartCli> = {}): Fake => {
    const made = fake({ system: linuxAutostart, os: 'linux', osHome: '/home/me', env: { XDG_CONFIG_HOME: join(xdg, 'config'), XDG_DATA_HOME: join(xdg, 'data'), USER: 'me' }, home: '/home/me', runtime: '/usr/bin/node', bundle: '/home/me/.volant/server.js', configDir: async () => '/home/me/.volant', run: async (command, args) => ({ code: 0, stdout: [command, ...args].join(' ') }), ...overrides });

    // The Linux entries are real files under the test's XDG folders.
    delete (made.cli as { files?: unknown }).files;

    return made;
  };
  const EXEC = 'Exec="/usr/bin/node" "/home/me/.volant/server.js" "start" "--no-wait" "--home=/home/me"';
  const SUPERVISE = '"/usr/bin/node" "/home/me/.volant/server.js" "supervise" "--home=/home/me"';
  const ENTRY = { runtime: '/usr/bin/node', bundle: '/home/me/.volant/server.js', home: '/home/me' };
  const SHOW_LINGER = ['loginctl', 'show-user', 'me', '--property=Linger', '--value'];

  /** loginctl's lingering for the user, which enable-linger and disable-linger change; every other command succeeds. */
  const lingering = (state: { on: boolean; refuse?: string }, runs: string[][] = []) => async (command: string, args: readonly string[]) => {
    runs.push([command, ...args]);

    if (command === 'loginctl' && args[0] === 'show-user') {
      return { code: 0, stdout: state.on ? 'yes\n' : 'no\n' };
    }

    if (command === 'loginctl' && state.refuse !== undefined) {
      return { code: 1, stdout: state.refuse };
    }

    if (command === 'loginctl') {
      state.on = args[0] === 'enable-linger';
    }

    return { code: 0, stdout: '' };
  };

  it('writes an XDG autostart entry, a volant: handler and the supervisor unit, makes the handler the default, runs the unit and turns lingering on, and removes all four', async () => {
    const runs: string[][] = [];
    const linger = { on: false };
    const { cli, out, supervising } = linux({ run: lingering(linger, runs) });
    const login = join(xdg, 'config', 'autostart', 'volant.desktop');
    const link = join(xdg, 'data', 'applications', 'volant-link.desktop');
    const unit = join(xdg, 'config', 'systemd', 'user', 'volant-supervisor.service');

    expect(await runAutostart(['on'], cli)).toBe(0);
    expect(readFileSync(login, 'utf8')).toBe(['[Desktop Entry]', 'Type=Application', 'Name=Volant Code', 'Comment=Starts the Volant Code server', EXEC, 'Terminal=false', 'NoDisplay=true', 'X-GNOME-Autostart-enabled=true', ''].join('\n'));
    expect(readFileSync(link, 'utf8')).toContain(`${EXEC}\nTerminal=false\nNoDisplay=true\nMimeType=x-scheme-handler/volant;\n`);
    expect(readFileSync(unit, 'utf8')).toBe(supervisorUnit(ENTRY, true));
    expect(runs).toEqual([
      SHOW_LINGER,
      ['xdg-mime', 'default', 'volant-link.desktop', 'x-scheme-handler/volant'],
      ['systemctl', '--user', 'daemon-reload'],
      ['systemctl', '--user', 'reenable', 'volant-supervisor.service'],
      ['systemctl', '--user', 'restart', 'volant-supervisor.service'],
      ['loginctl', 'enable-linger', 'me'],
    ]);
    expect(linger.on).toBe(true);
    expect(out.join('')).toContain('The server now starts at boot, and volant:start links start the server');
    expect(out.join('')).toContain('A supervisor, the systemd user unit volant-supervisor.service, starts the server again if the server stops without server.js --stop.\n');
    // A supervisor the unit did not start is stopped before the unit restarts.
    expect(supervising.stops).toEqual([supervisorAddress('/home/me', 'linux')]);

    out.length = 0;
    supervising.now = true;
    expect(await runAutostart([], cli)).toBe(0);
    expect(out.join('')).toBe(`Login start: ${EXEC.slice(5)}\nvolant: link: ${EXEC.slice(5)}\nSupervisor: ${SUPERVISE} (running)\nStart at boot: on (lingering, which server.js autostart on turned on)\n`);

    runs.length = 0;
    expect(await runAutostart(['off'], cli)).toBe(0);
    expect([existsSync(login), existsSync(link), existsSync(unit)]).toEqual([false, false, false]);
    // systemctl stops the supervisor; the unit's KillMode=process leaves the server running.
    expect(runs).toEqual([
      SHOW_LINGER,
      ['systemctl', '--user', 'disable', '--now', 'volant-supervisor.service'],
      ['systemctl', '--user', 'daemon-reload'],
      ['loginctl', 'disable-linger', 'me'],
    ]);
    expect(linger.on).toBe(false);
    // A supervisor the unit did not start would keep running, so it is asked too.
    expect(supervising.stops).toEqual([supervisorAddress('/home/me', 'linux'), supervisorAddress('/home/me', 'linux')]);
  });

  it("defines the unit to start with the user's systemd instance, which lingering starts at boot, restart on failure with a growing wait, and stop only the supervisor", () => {
    const text = supervisorUnit(ENTRY);

    for (const line of ['Type=simple', `ExecStart=${SUPERVISE}`, 'Restart=on-failure', 'RestartSec=10', 'RestartSteps=5', 'RestartMaxDelaySec=300', 'KillMode=process', 'WantedBy=default.target']) {
      expect(text.split('\n')).toContain(line);
    }

    // A unit tied to the desktop session would not start before a login.
    expect(text).not.toContain('graphical-session.target');
    expect(text.split('\n')).not.toContain(LINGER_LINE);
  });

  it("keeps the PATH of the shell that ran autostart on in the unit, escaped for systemd", () => {
    expect(supervisorUnit(ENTRY, false, '/home/me/my bin:/opt/100%/a"b\\c').split('\n')).toContain('Environment="PATH=/home/me/my bin:/opt/100%%/a\\"b\\\\c"');
    expect(supervisorUnit(ENTRY)).not.toContain('Environment=');
  });

  it('leaves lingering that something else turned on, both on and off', async () => {
    const runs: string[][] = [];
    const linger = { on: true };
    const { cli, out } = linux({ run: lingering(linger, runs) });

    expect(await runAutostart(['on'], cli)).toBe(0);
    expect(readFileSync(join(xdg, 'config', 'systemd', 'user', 'volant-supervisor.service'), 'utf8')).toBe(supervisorUnit(ENTRY));
    out.length = 0;
    expect(await runAutostart(['status'], cli)).toBe(0);
    expect(out.join('')).toContain('Start at boot: on (lingering)\n');
    expect(await runAutostart(['off'], cli)).toBe(0);
    expect(runs.filter(([command, verb]) => command === 'loginctl' && verb !== 'show-user')).toEqual([]);
    expect(linger.on).toBe(true);
  });

  it('gives every entry the new PATH, keeping the Node.js registered and lingering off', async () => {
    const runs: string[][] = [];
    const { cli } = linux({ run: lingering({ on: false, refuse: 'Access denied' }, runs) });
    const files = ['config/autostart/volant.desktop', 'data/applications/volant-link.desktop', 'config/systemd/user/volant-supervisor.service'].map((path) => join(xdg, path));

    // Its entries are on with lingering refused, as for a user without the permission.
    expect(await runAutostart(['on'], cli)).toBe(3);
    runs.length = 0;

    const terminal = { ...cli, env: { ...cli.env, PATH: '/new/bin:/usr/bin' }, runtime: '/other/node' };

    expect(await refreshAutostartPath(terminal)).toBeNull();

    const [login, link, unit] = files.map((path) => readFileSync(path, 'utf8'));

    expect(login).toContain(`\nExec=env "PATH=/new/bin:/usr/bin" ${EXEC.slice(5)}\n`);
    expect(link).toContain(`\nExec=env "PATH=/new/bin:/usr/bin" ${EXEC.slice(5)}\n`);
    expect(unit).toBe(supervisorUnit(ENTRY, true, '/new/bin:/usr/bin'));
    expect(runs.filter(([command, verb]) => command === 'loginctl' && verb !== 'show-user')).toEqual([]);

    // Entries that set PATH are still this folder's: another refresh finds them, and off removes them.
    expect(await refreshAutostartPath({ ...terminal, env: { ...cli.env, PATH: '/a$b' } })).toBeNull();
    expect(readFileSync(files[0]!, 'utf8')).toContain(`\n${EXEC}\n`);
    expect(await refreshAutostartPath(terminal)).toBeNull();
    expect(await runAutostart(['off'], cli)).toBe(0);
    expect(files.map((path) => existsSync(path))).toEqual([false, false, false]);
    expect(await refreshAutostartPath(terminal)).toBeNull();
    expect(files.map((path) => existsSync(path))).toEqual([false, false, false]);
  });

  it("changes nothing when the link starts another folder's server, and says what to run", async () => {
    const { cli } = linux();
    const login = join(xdg, 'config', 'autostart', 'volant.desktop');
    const link = join(xdg, 'data', 'applications', 'volant-link.desktop');

    expect(await runAutostart(['on'], cli)).toBe(0);
    writeFileSync(link, readFileSync(link, 'utf8').replaceAll('/home/me/.volant', '/home/me/other/.volant'));
    expect(await refreshAutostartPath({ ...cli, env: { ...cli.env, PATH: '/new/bin' } })).toContain('node "/home/me/.volant/server.js" autostart on');
    expect(readFileSync(login, 'utf8')).toContain(`\n${EXEC}\n`);
    expect(readFileSync(link, 'utf8')).toContain('/home/me/other/.volant');
  });

  it('says how to turn lingering on when this user may not, with the rest of autostart on, and shows it off in status', async () => {
    const linger = { on: false, refuse: 'Could not enable linger: Access denied' };
    const { cli, err, out } = linux({ run: lingering(linger) });

    expect(await runAutostart(['on'], cli)).toBe(3);
    expect(err.join('')).toBe('run "loginctl" "enable-linger" "me" failed with exit code 1: Could not enable linger: Access denied\nRun sudo loginctl enable-linger me to start the server at boot; the rest of autostart is on, starting it at login.\n');
    expect(existsSync(join(xdg, 'config', 'autostart', 'volant.desktop'))).toBe(true);
    expect(await runAutostart(['status'], cli)).toBe(0);
    expect(out.join('')).toContain('Start at boot: off (no lingering)\n');
  });

  it('refuses a path that a desktop entry or unit would need escaped', async () => {
    const { cli, err } = linux({ home: '/home/$me', bundle: '/home/$me/.volant/server.js' });

    expect(await runAutostart(['on'], cli)).toBe(1);
    expect(err.join('')).toContain('holds a character the login start cannot quote safely');
    expect(existsSync(join(xdg, 'config'))).toBe(false);
  });
});

describe('server.js autostart status with a missing Node.js', () => {
  const GONE = '/gone/node';
  const SYSTEMS = [
    { system: windowsAutostart, home: 'C:\\Users\\me', bundle: BUNDLE, launcher: `"${WSCRIPT}" //B //Nologo //E:JScript "${LAUNCHER}" ` },
    { system: linuxAutostart, home: '/home/me', bundle: '/home/me/.volant/server.js', launcher: '' },
    { system: macAutostart, home: '/Users/me', bundle: '/Users/me/.volant/server.js', launcher: '' },
  ];

  /** What status adds when the entries run these Node.js paths and only `/kept/node` exists. */
  const added = async ({ system, home, bundle, launcher }: (typeof SYSTEMS)[number], nodes: { login?: string; link?: string; supervisor?: string }, linkBundle = bundle): Promise<string[]> => {
    const command = (node = '/kept/node', script = bundle) => `"${node}" "${script}" "start" "--no-wait" "--home=${home}"`;
    const state = { login: command(nodes.login), link: command(nodes.link, linkBundle), supervisor: `${launcher}"${nodes.supervisor ?? '/kept/node'}" "${bundle}" "supervise" "--home=${home}"`, supervising: true };
    const { cli, out } = fake({ system: { ...system, state: async () => state }, home, bundle, exists: (path) => path === '/kept/node' });

    expect(await runAutostart([], cli)).toBe(0);
    return out.join('').split('\n').filter((line) => line.startsWith('Missing'));
  };

  it.each(SYSTEMS)('names it with only the entries that need it, on $system.platform', async (on) => {
    const line = (names: string) => `Missing Node.js: ${GONE}. These parts cannot start without that Node.js: ${names}. To use the Node.js you have now, run: node "${on.bundle}" autostart on`;

    expect(await added(on, {})).toEqual([]);
    expect(await added(on, { login: GONE })).toEqual([line('login start')]);
    expect(await added(on, { link: GONE })).toEqual([line('volant: link')]);
    expect(await added(on, { supervisor: GONE })).toEqual([line('supervisor')]);
    expect(await added(on, { login: GONE, link: GONE, supervisor: GONE })).toEqual([line('login start, volant: link, supervisor')]);
    // The link of another Volant Code folder is not this one's to repair.
    expect(await added(on, { link: GONE }, '/other/.volant/server.js')).toEqual([]);
  });
});

describe('server.js autostart on macOS', () => {
  let osHome: string;

  beforeEach(() => {
    osHome = mkdtempSync(join(tmpdir(), 'volant-autostart-'));
  });

  afterEach(() => {
    rmSync(osHome, { recursive: true, force: true });
  });

  const HOME = '/Users/me';
  const NODE_MAC = '/opt/homebrew/bin/node';
  const BUNDLE_MAC = '/Users/me/.volant/server.js';
  const ENTRY = { runtime: NODE_MAC, bundle: BUNDLE_MAC, home: HOME };
  const START = `"${NODE_MAC}" "${BUNDLE_MAC}" "start" "--no-wait" "--home=${HOME}"`;
  const SUPERVISE_MAC = `"${NODE_MAC}" "${BUNDLE_MAC}" "supervise" "--home=${HOME}"`;

  /** The agents and the link app are real files under a temporary OS home; this Volant Code folder is another, so its names carry a hash. */
  const mac = (runs: string[][], overrides: Partial<AutostartCli> = {}): Fake => {
    const made = fake({
      system: macAutostart,
      os: 'darwin',
      osHome,
      uid: 501,
      env: { PATH: "/opt/homebrew/bin:/usr/bin:/bin:/Users/me/it's" },
      home: HOME,
      runtime: NODE_MAC,
      bundle: BUNDLE_MAC,
      configDir: async () => '/Users/me/.volant',
      run: async (command, args) => {
        runs.push([command, ...args]);

        // osacompile makes the app folder that the steps after it write into.
        if (command === '/usr/bin/osacompile') {
          mkdirSync(join(args[1]!, 'Contents', 'Resources'), { recursive: true });
        }

        return command === '/bin/launchctl' && args[0] === 'bootout' ? { code: 3, stdout: 'Boot-out failed: 3: No such process' } : { code: 0, stdout: '' };
      },
      ...overrides,
    });

    delete (made.cli as { files?: unknown }).files;

    return made;
  };

  it('writes the login agent, builds and registers the volant: link app, loads the supervisor agent, and removes all three', async () => {
    const runs: string[][] = [];
    const { cli, out, supervising } = mac(runs);
    const label = supervisorName(ENTRY, osHome, 'darwin');
    const hash = label.slice('com.volantcode.supervisor.'.length);
    const agents = join(osHome, 'Library', 'LaunchAgents');
    const login = join(agents, `com.volantcode.start.${hash}.plist`);
    const unit = join(agents, `${label}.plist`);
    const app = join(osHome, 'Applications', 'Volant Code Link.app');
    const staged = join(osHome, 'Applications', '.volant-link-new.app');
    const source = join(osHome, 'Applications', '.volant-link.applescript');
    const info = join(staged, 'Contents', 'Info.plist');

    expect(hash).toMatch(/^[0-9a-f]{8}$/);
    expect(await runAutostart(['on'], cli)).toBe(0);
    expect(agentCommand(readFileSync(login, 'utf8'))).toBe(START);
    expect(agentCommand(readFileSync(unit, 'utf8'))).toBe(SUPERVISE_MAC);
    expect(readFileSync(join(app, 'Contents', 'Resources', 'start-command'), 'utf8')).toBe(`${START}\n`);
    // The app is built and signed beside its place, then moved there; the script osacompile read is removed once compiled.
    expect([existsSync(source), existsSync(staged)]).toEqual([false, false]);
    expect(runs).toEqual([
      ['/usr/bin/osacompile', '-o', staged, source],
      ['/usr/bin/plutil', '-replace', 'CFBundleIdentifier', '-string', 'com.volantcode.link', info],
      ['/usr/bin/plutil', '-replace', 'CFBundleName', '-string', 'Volant Code Link', info],
      ['/usr/bin/plutil', '-replace', 'CFBundleURLTypes', '-json', '[{"CFBundleURLName":"Volant Code link","CFBundleURLSchemes":["volant"],"CFBundleTypeRole":"Viewer"}]', info],
      ['/usr/bin/plutil', '-replace', 'LSUIElement', '-bool', 'YES', info],
      ['/usr/bin/codesign', '--force', '--sign', '-', staged],
      [LSREGISTER, '-f', app],
      // launchctl's answer for a job that is not loaded counts as done.
      ['/bin/launchctl', 'bootout', `gui/501/${label}`],
      // bootout answers before launchd has removed the job, and bootstrap fails until then.
      ['/bin/sh', '-c', expect.stringContaining('/bin/launchctl print "$0"'), `gui/501/${label}`],
      ['/bin/launchctl', 'bootstrap', 'gui/501', unit],
    ]);
    expect(supervising.stops).toEqual([supervisorAddress(HOME, 'darwin')]);
    expect(out.join('')).toContain(`A supervisor, the launchd agent ${label}, starts the server again if the server stops without server.js --stop.\n`);

    out.length = 0;
    supervising.now = true;
    expect(await runAutostart([], cli)).toBe(0);
    expect(out.join('')).toBe(`Login start: ${START}\nvolant: link: ${START}\nSupervisor: ${SUPERVISE_MAC} (running)\n`);

    runs.length = 0;
    expect(await runAutostart(['off'], cli)).toBe(0);
    expect([existsSync(login), existsSync(app), existsSync(unit)]).toEqual([false, false, false]);
    expect(runs).toEqual([
      ['/bin/launchctl', 'bootout', `gui/501/com.volantcode.start.${hash}`],
      [LSREGISTER, '-u', app],
      ['/bin/launchctl', 'bootout', `gui/501/${label}`],
    ]);
    expect(supervising.stops).toEqual([supervisorAddress(HOME, 'darwin'), supervisorAddress(HOME, 'darwin')]);
  });

  it('gives both agents and the link app the new PATH, keeping the Node.js registered', async () => {
    const { cli } = mac([]);

    expect(await runAutostart(['on'], cli)).toBe(0);

    const agents = join(osHome, 'Library', 'LaunchAgents');
    const scripts: string[] = [];
    const run: AutostartCli['run'] = async (command, args) => {
      if (command === '/usr/bin/osacompile') scripts.push(readFileSync(args[2]!, 'utf8'));
      return cli.run(command, args);
    };

    expect(await refreshAutostartPath({ ...cli, run, env: { PATH: '/new/bin:/usr/bin' }, runtime: '/other/node' })).toBeNull();

    const label = supervisorName(ENTRY, osHome, 'darwin');
    const [login, supervisor] = [label.replace('.supervisor.', '.start.'), label].map((name) => readFileSync(join(agents, `${name}.plist`), 'utf8'));

    for (const agent of [login, supervisor]) expect(agent).toContain('<string>/new/bin:/usr/bin</string>');
    expect(agentCommand(login!)).toBe(START);
    expect(agentCommand(supervisor!)).toBe(SUPERVISE_MAC);
    expect(scripts).toEqual([linkScript(ENTRY, '/new/bin:/usr/bin')]);
  });

  it('names the agents without a hash for the user\'s own Volant Code folder, and fails on a launchctl error other than a job not loaded', async () => {
    const runs: string[][] = [];
    const own = { runtime: NODE_MAC, bundle: join(osHome, '.volant', 'server.js'), home: osHome };

    expect(supervisorName(own, osHome, 'darwin')).toBe('com.volantcode.supervisor');
    // macOS volumes ignore case, so another spelling of the home folder is the same folder.
    expect(supervisorName({ ...own, home: osHome.toUpperCase() }, osHome, 'darwin')).toBe('com.volantcode.supervisor');

    const { cli, err } = mac(runs, { run: async (command, args) => (runs.push([command, ...args]), command === '/bin/launchctl' && args[0] === 'bootstrap' ? { code: 5, stdout: 'Bootstrap failed: 5: Input/output error' } : { code: 0, stdout: '' }) });

    expect(await runAutostart(['on'], cli)).toBe(3);
    expect(err.join('')).toContain('"bootstrap" "gui/501"');
    expect(err.join('')).toContain('failed with exit code 5: Bootstrap failed: 5: Input/output error');
  });

  it('keeps the entries as they are when root restarts the server, and says why', async () => {
    const runs: string[][] = [];
    const { cli } = mac(runs);
    const login = join(osHome, 'Library', 'LaunchAgents', `${supervisorName(ENTRY, osHome, 'darwin').replace('.supervisor.', '.start.')}.plist`);

    expect(await runAutostart(['on'], cli)).toBe(0);

    const before = readFileSync(login, 'utf8');

    runs.length = 0;
    expect(await refreshAutostartPath({ ...cli, uid: 0, env: { PATH: '/new/bin' } })).toBe('Autostart keeps its old PATH: autostart belongs to the user who logs in, not to root. Run the command again without sudo.');
    expect(runs).toEqual([]);
    expect(readFileSync(login, 'utf8')).toBe(before);
  });

  it('leaves the link app in place when rebuilding it fails before the move', async () => {
    const runs: string[][] = [];
    const { cli } = mac(runs);
    const app = join(osHome, 'Applications', 'Volant Code Link.app');

    expect(await runAutostart(['on'], cli)).toBe(0);
    cli.run = async (command, args) => (runs.push([command, ...args]), command === '/usr/bin/codesign' ? { code: 1, stdout: 'codesign failed' } : { code: 0, stdout: '' });
    // A rebuild whose osacompile run makes nothing, and whose signing fails, stops before the old app is touched.
    expect(await runAutostart(['on'], cli)).toBe(3);
    expect(readFileSync(join(app, 'Contents', 'Resources', 'start-command'), 'utf8')).toBe(`${START}\n`);
  });

  it('defines the agents to run at load with the PATH autostart on ran with, unthrottled, leaving the server running, and keeps only the supervisor alive', () => {
    const supervisor = launchAgent('com.volantcode.supervisor', ['/opt/homebrew/bin/node', '/Users/a&b/.volant/server.js', 'supervise'], '/opt/homebrew/bin:/usr/bin', '/Users/me/.volant/launchd.log', true);
    const login = launchAgent('com.volantcode.start', ['/opt/homebrew/bin/node'], undefined, '/Users/me/.volant/launchd.log', false);

    expect(supervisor.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist')).toBe(true);
    for (const pair of ['<key>RunAtLoad</key>\n\t<true/>', '<key>KeepAlive</key>\n\t<true/>', '<key>ThrottleInterval</key>\n\t<integer>10</integer>', '<key>AbandonProcessGroup</key>\n\t<true/>', '<key>ProcessType</key>\n\t<string>Interactive</string>', '<key>PATH</key>\n\t\t<string>/opt/homebrew/bin:/usr/bin</string>', '<key>StandardErrorPath</key>\n\t<string>/Users/me/.volant/launchd.log</string>']) {
      expect(supervisor).toContain(pair);
    }
    // Text is escaped for XML, and read back unescaped.
    expect(supervisor).toContain('<string>/Users/a&amp;b/.volant/server.js</string>');
    expect(agentCommand(supervisor)).toBe('"/opt/homebrew/bin/node" "/Users/a&b/.volant/server.js" "supervise"');
    expect(login).not.toContain('KeepAlive');
    expect(login).not.toContain('EnvironmentVariables');
    expect(agentCommand('<plist><dict></dict></plist>')).toBeNull();
  });

  it("starts the server from the link app on a link and on launch, with the PATH quoted for the shell and the command for AppleScript", () => {
    const script = linkScript(ENTRY, "/opt/homebrew/bin:/Users/me/it's");

    expect(script).toContain('on open location linkText\n\tstartServer()\nend open location');
    expect(script).toContain('on run\n\tstartServer()\nend run');
    expect(script).toContain(`\tdo shell script "PATH='/opt/homebrew/bin:/Users/me/it'\\\\''s' \\"${NODE_MAC}\\" \\"${BUNDLE_MAC}\\" \\"start\\" \\"--no-wait\\" \\"--home=${HOME}\\" >/dev/null 2>&1"`);
    expect(linkScript(ENTRY, undefined)).toContain(`do shell script "\\"${NODE_MAC}\\"`);
  });

  it('refuses a path the shell command would need escaped, an unknown user ID and root, changing nothing', async () => {
    for (const [overrides, message] of [
      [{ home: '/Users/$me', bundle: '/Users/$me/.volant/server.js' }, 'holds a character the login start cannot quote safely'],
      [{ uid: undefined }, 'Refused: the user ID is unknown, so the agents cannot be loaded into its launchd domain.\n'],
      [{ uid: 0 }, 'Refused: autostart belongs to the user who logs in, not to root. Run the command again without sudo.\n'],
    ] as const) {
      const runs: string[][] = [];
      const { cli, err } = mac(runs, overrides);

      expect(await runAutostart(['on'], cli)).toBe(1);
      expect(err.join('')).toContain(message);
      expect(runs).toEqual([]);
      expect(existsSync(join(osHome, 'Library'))).toBe(false);
    }
  });
});
