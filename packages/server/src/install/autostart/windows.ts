import { win32 } from 'node:path';
import { supervisorAddress, supervisorOffPath } from '../../lifecycle/supervise.js';
import { namesBundle, nameSuffix, startArguments, superviseArguments, supervisesBundle, supervisorName, windowsCommandLine } from '../autostart.js';
import type { AutostartDeps, AutostartState, AutostartSystem, StartEntry, Step } from '../autostart.js';

export const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
export const LINK_KEY = 'HKCU\\Software\\Classes\\volant';

/** The Run key's value name: `Volant Code`, or `Volant Code <hash>` for another Volant Code folder, such as a test's. */
export function runValueName(entry: StartEntry, osHome: string): string {
  const hash = nameSuffix(entry, osHome, 'win32');

  return hash === '' ? 'Volant Code' : `Volant Code ${hash}`;
}

/**
 * Run by `wscript.exe`, which opens no window, so the supervisor task shows no console: runs its arguments, each quoted, as one hidden command,
 * waits for it and exits with its exit code, which Task Scheduler's restart on failure reads.
 */
export const HIDDEN_LAUNCHER = [
  '// Written by server.js autostart on: runs the Volant Code supervisor with no window.',
  "var shell = new ActiveXObject('WScript.Shell');",
  'var parts = [];',
  'for (var i = 0; i < WScript.Arguments.length; i++) {',
  "  parts.push('\"' + WScript.Arguments(i).replace(/(\\\\+)$/, '$1$1') + '\"');",
  '}',
  "WScript.Quit(shell.Run(parts.join(' '), 0, true));",
  '',
].join('\r\n');

function xmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function xmlValue(text: string): string {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function systemExe(env: NodeJS.ProcessEnv, name: string): string {
  // An absolute path, so a program of the same name earlier on PATH cannot substitute for it.
  return win32.join(env['SystemRoot'] || 'C:\\Windows', 'System32', name);
}

/** The Windows user the task runs as and whose logon starts it: `<USERDOMAIN>\\<USERNAME>`. */
function taskUser(env: NodeJS.ProcessEnv): string {
  return env['USERDOMAIN'] ? `${env['USERDOMAIN']}\\${env['USERNAME'] ?? ''}` : (env['USERNAME'] ?? '');
}

function windowsSupervisor(entry: StartEntry, deps: AutostartDeps): { name: string; launcher: string; xml: string; schtasks: string; wscript: string } {
  const folder = win32.dirname(entry.bundle);

  return {
    name: supervisorName(entry, deps.osHome, 'win32'),
    launcher: win32.join(folder, 'run-hidden.js'),
    xml: win32.join(folder, 'supervisor-task.xml'),
    schtasks: systemExe(deps.env, 'schtasks.exe'),
    wscript: systemExe(deps.env, 'wscript.exe'),
  };
}

/**
 * The supervisor's Task Scheduler definition: it starts at the user's logon, hidden from Task Scheduler's list and with no window, with no time
 * limit, at normal priority, which the server it starts inherits, and on battery. Task Scheduler starts it again a minute after a failure, and
 * every five minutes the logon trigger fires again, which starts it only when it is not running, in case a failure was not seen.
 */
export function supervisorTaskXml(entry: StartEntry, deps: AutostartDeps): string {
  const paths = windowsSupervisor(entry, deps);
  const user = xmlText(taskUser(deps.env));

  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    `    <Description>${xmlText(`Starts the Volant Code server for ${entry.home} again if it stops without server.js --stop. Written by server.js autostart on.`)}</Description>`,
    '  </RegistrationInfo>',
    '  <Triggers>',
    '    <LogonTrigger>',
    '      <Repetition>',
    '        <Interval>PT5M</Interval>',
    '        <StopAtDurationEnd>false</StopAtDurationEnd>',
    '      </Repetition>',
    '      <Enabled>true</Enabled>',
    `      <UserId>${user}</UserId>`,
    '    </LogonTrigger>',
    '  </Triggers>',
    '  <Principals>',
    '    <Principal id="Author">',
    `      <UserId>${user}</UserId>`,
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>LeastPrivilege</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>true</AllowHardTerminate>',
    '    <StartWhenAvailable>false</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings>',
    '      <StopOnIdleEnd>false</StopOnIdleEnd>',
    '      <RestartOnIdle>false</RestartOnIdle>',
    '    </IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>true</Hidden>',
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
    '    <WakeToRun>false</WakeToRun>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <Priority>4</Priority>',
    '    <RestartOnFailure>',
    '      <Interval>PT1M</Interval>',
    '      <Count>10</Count>',
    '    </RestartOnFailure>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>${xmlText(paths.wscript)}</Command>`,
    `      <Arguments>${xmlText(`//B //Nologo //E:JScript ${windowsCommandLine([paths.launcher, ...superviseArguments(entry)])}`)}</Arguments>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');
}

/** A task definition's command line, as `schtasks /query /xml` prints it: its quoted command, then its arguments. */
export function taskCommand(xml: string): string | null {
  const command = /<Command>([^<]*)<\/Command>/.exec(xml)?.[1];
  const args = /<Arguments>([^<]*)<\/Arguments>/.exec(xml)?.[1] ?? '';

  return command === undefined ? null : `"${xmlValue(command)}"${args === '' ? '' : ` ${xmlValue(args)}`}`;
}

/** The data of a `reg query` answer's REG_SZ line. */
export function regValue(stdout: string): string | null {
  return /\sREG_(?:EXPAND_)?SZ {4}(.*)$/m.exec(stdout.replace(/\r/g, ''))?.[1] ?? null;
}

function regExe(env: NodeJS.ProcessEnv): string {
  return systemExe(env, 'reg.exe');
}

/**
 * Windows: the Run key's value and the `volant:` URL protocol under HKCU, both written with reg.exe, and the supervisor's hidden Task Scheduler
 * task, which wscript.exe runs with no window.
 */
export const windowsAutostart: AutostartSystem = {
  platform: 'win32',
  supervisorLabel: (name) => `scheduled task "${name}"`,
  supervisorKind: 'supervisor task',
  refuse: (deps) => (deps.env['USERNAME'] ? null : 'USERNAME is not set, so the supervisor task cannot name the user whose logon starts it'),
  async state(entry, deps) {
    const reg = regExe(deps.env);
    const task = windowsSupervisor(entry, deps);
    const [login, link, supervisor, supervising] = await Promise.all([
      deps.run(reg, ['query', RUN_KEY, '/v', runValueName(entry, deps.osHome)]),
      deps.run(reg, ['query', `${LINK_KEY}\\shell\\open\\command`, '/ve']),
      deps.run(task.schtasks, ['/query', '/tn', task.name, '/xml']),
      deps.supervisorRunning(supervisorAddress(entry.home, 'win32')),
    ]);

    return { login: login.code === 0 ? regValue(login.stdout) : null, link: link.code === 0 ? regValue(link.stdout) : null, supervisor: supervisor.code === 0 ? taskCommand(supervisor.stdout) : null, supervising };
  },
  onSteps(entry, deps) {
    const reg = regExe(deps.env);
    const command = windowsCommandLine(startArguments(entry));
    const task = windowsSupervisor(entry, deps);

    return [
      { kind: 'run', command: reg, args: ['add', RUN_KEY, '/v', runValueName(entry, deps.osHome), '/t', 'REG_SZ', '/d', command, '/f'] },
      { kind: 'run', command: reg, args: ['add', LINK_KEY, '/ve', '/t', 'REG_SZ', '/d', 'URL:Volant Code', '/f'] },
      { kind: 'run', command: reg, args: ['add', LINK_KEY, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f'] },
      { kind: 'run', command: reg, args: ['add', `${LINK_KEY}\\shell\\open\\command`, '/ve', '/t', 'REG_SZ', '/d', command, '/f'] },
      // The new definition replaces the old; a supervisor still running the old one stops, so the task's next run starts the new one now.
      { kind: 'remove', path: supervisorOffPath(entry.home) },
      { kind: 'write', path: task.launcher, content: HIDDEN_LAUNCHER },
      { kind: 'write', path: task.xml, content: supervisorTaskXml(entry, deps), utf16: true },
      { kind: 'run', command: task.schtasks, args: ['/create', '/tn', task.name, '/xml', task.xml, '/f'] },
      { kind: 'remove', path: task.xml },
      { kind: 'stop-supervisor', address: supervisorAddress(entry.home, 'win32') },
      { kind: 'run', command: task.schtasks, args: ['/run', '/tn', task.name] },
    ];
  },
  offSteps(entry, state, deps) {
    const steps: Step[] = [];
    const ours = state.link !== null && namesBundle(state.link, entry, 'win32');
    const login = state.login !== null && namesBundle(state.login, entry, 'win32');
    const supervisor = state.supervisor !== null && supervisesBundle(state.supervisor, entry, 'win32');
    const reg = regExe(deps.env);

    if (login) {
      steps.push({ kind: 'run', command: reg, args: ['delete', RUN_KEY, '/v', runValueName(entry, deps.osHome), '/f'] });
    }

    if (ours) {
      steps.push({ kind: 'run', command: reg, args: ['delete', LINK_KEY, '/f'] });
    }

    // The task goes first, so its trigger starts no supervisor after this one stops. Deleting it leaves a running supervisor running, so the
    // supervisor is then asked to exit, whatever started it, rather than Task Scheduler ending it, which could end the server it started.
    // A supervisor the task launched just before has no lock to be asked on yet; the marker makes it exit once it takes the lock.
    if (supervisor) {
      const task = windowsSupervisor(entry, deps);

      steps.push(
        { kind: 'write', path: supervisorOffPath(entry.home), content: 'server.js autostart off removed the supervisor task.\n' },
        { kind: 'run', command: task.schtasks, args: ['/delete', '/tn', task.name, '/f'] },
        { kind: 'remove', path: task.launcher },
      );
    }

    if (supervisor || state.supervising) {
      steps.push({ kind: 'stop-supervisor', address: supervisorAddress(entry.home, 'win32') });
    }

    return steps;
  },
};
