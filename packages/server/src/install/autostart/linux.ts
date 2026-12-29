import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { supervisorAddress } from '../../lifecycle/supervise.js';
import { desktopExec, namesBundle, nameSuffix, startArguments, superviseArguments, supervisesBundle, supervisorName } from '../autostart.js';
import type { AutostartDeps, AutostartSystem, StartEntry, Step } from '../autostart.js';

export const LINK_SCHEME = 'x-scheme-handler/volant';

/** The unit's line that says `autostart on` turned lingering on, so `autostart off` turns it off again and leaves anyone else's alone. */
export const LINGER_LINE = '# server.js autostart on turned lingering on; server.js autostart off turns it off.';

/**
 * The supervisor's systemd user unit. It starts with the user's systemd instance, which lingering starts at boot, so the server runs before
 * anyone logs in; a server it starts at boot has the instance's environment, not a desktop session's. `KillMode=process` stops only the
 * supervisor with the unit, never the server it started, which runs on in the unit's control group. systemd starts it again after a failure,
 * waiting longer each time where it supports `RestartSteps`. `PATH` is the PATH of the shell that ran `autostart on`, since the instance's own at
 * boot lacks the folders a version manager or npm puts the harness CLIs in.
 */
export function supervisorUnit(entry: StartEntry, lingerOurs = false, path?: string): string {
  return [
    '[Unit]',
    `Description=Starts the Volant Code server for ${entry.home} again if it stops without server.js --stop. Written by server.js autostart on.`,
    ...(lingerOurs ? [LINGER_LINE] : []),
    '',
    '[Service]',
    'Type=simple',
    ...(path ? [`Environment="PATH=${path.replace(/[\\"]/g, '\\$&').replace(/%/g, '%%')}"`] : []),
    `ExecStart=${desktopExec(superviseArguments(entry))}`,
    'Restart=on-failure',
    'RestartSec=10',
    'RestartSteps=5',
    'RestartMaxDelaySec=300',
    'KillMode=process',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

function linuxPaths(entry: StartEntry, deps: AutostartDeps): { login: string; link: string; unit: string } {
  const hash = nameSuffix(entry, deps.osHome, 'linux');
  const config = deps.env['XDG_CONFIG_HOME'] || join(deps.osHome, '.config');
  const data = deps.env['XDG_DATA_HOME'] || join(deps.osHome, '.local', 'share');

  return {
    login: join(config, 'autostart', hash === '' ? 'volant.desktop' : `volant-${hash}.desktop`),
    link: join(data, 'applications', 'volant-link.desktop'),
    unit: join(config, 'systemd', 'user', supervisorName(entry, deps.osHome, 'linux')),
  };
}

/** Desktop entries start the server with `path`, since a desktop session's PATH can lack what the terminal's has; one `Exec` cannot quote is left out. */
function desktopEntry(entry: StartEntry, path: string | undefined, extra: string[]): string {
  const env = path && !/["%\r\n\\$`]/.test(path) ? `env "PATH=${path}" ` : '';

  return ['[Desktop Entry]', 'Type=Application', 'Name=Volant Code', 'Comment=Starts the Volant Code server', `Exec=${env}${desktopExec(startArguments(entry))}`, 'Terminal=false', 'NoDisplay=true', ...extra, ''].join('\n');
}

/** An entry's command without the PATH it sets. */
function execOf(text: string): string | null {
  return /^Exec=(?:env "PATH=[^"]*" )?(.*)$/m.exec(text)?.[1] ?? null;
}

function execStartOf(text: string): string | null {
  return /^ExecStart=(.*)$/m.exec(text)?.[1] ?? null;
}

/** The user `loginctl` lingers for, by name, or the caller when the environment names none. */
function lingerUser(deps: AutostartDeps): string[] {
  const user = deps.env['USER'] || deps.env['LOGNAME'];

  return user ? [user] : [];
}

/**
 * Linux: an XDG autostart entry, a desktop entry that handles `volant:` links, made the default with xdg-mime, the supervisor's systemd user unit,
 * and lingering, so the user's systemd instance, and with it the unit, starts at boot without a login.
 */
export const linuxAutostart: AutostartSystem = {
  platform: 'linux',
  supervisorLabel: (name) => `systemd user unit ${name}`,
  supervisorKind: 'supervisor unit',
  async state(entry, deps) {
    const paths = linuxPaths(entry, deps);
    const read = (path: string, of: (text: string) => string | null): string | null => (existsSync(path) ? of(readFileSync(path, 'utf8')) : null);

    const unit = read(paths.unit, (text) => text);
    const lingering = await deps.run('loginctl', ['show-user', ...lingerUser(deps), '--property=Linger', '--value']);

    return {
      login: read(paths.login, execOf),
      link: read(paths.link, execOf),
      supervisor: unit === null ? null : execStartOf(unit),
      supervising: await deps.supervisorRunning(supervisorAddress(entry.home, 'linux')),
      linger: { on: lingering.code === 0 && lingering.stdout.trim() === 'yes', ours: unit?.split('\n').includes(LINGER_LINE) === true },
    };
  },
  onSteps(entry, deps, state) {
    const paths = linuxPaths(entry, deps);
    const unit = supervisorName(entry, deps.osHome, 'linux');
    const linger = state.linger ?? { on: false, ours: false };
    const user = lingerUser(deps);

    return [
      { kind: 'write', path: paths.login, content: desktopEntry(entry, deps.env['PATH'], ['X-GNOME-Autostart-enabled=true']) },
      { kind: 'write', path: paths.link, content: desktopEntry(entry, deps.env['PATH'], [`MimeType=${LINK_SCHEME};`]) },
      { kind: 'run', command: 'xdg-mime', args: ['default', 'volant-link.desktop', LINK_SCHEME] },
      // It records that this turns lingering on, unless something else had.
      { kind: 'write', path: paths.unit, content: supervisorUnit(entry, !linger.on || linger.ours, deps.env['PATH']) },
      { kind: 'run', command: 'systemctl', args: ['--user', 'daemon-reload'] },
      // reenable, so a unit an earlier build wanted by graphical-session.target is wanted by default.target alone.
      { kind: 'run', command: 'systemctl', args: ['--user', 'reenable', unit] },
      // A supervisor the unit did not start would keep the lock, so the unit's own would exit at once.
      { kind: 'stop-supervisor', address: supervisorAddress(entry.home, 'linux') },
      // A restart, not a start, so a supervisor running an older definition picks up this one; only the supervisor stops (KillMode=process).
      { kind: 'run', command: 'systemctl', args: ['--user', 'restart', unit] },
      // Last, so the rest is on when it needs privileges this user lacks.
      ...(linger.on
        ? []
        : [{ kind: 'run', command: 'loginctl', args: ['enable-linger', ...user], fix: `Run sudo loginctl enable-linger ${user[0] ?? '$USER'} to start the server at boot; the rest of autostart is on, starting it at login.` } satisfies Step]),
    ];
  },
  offSteps(entry, state, deps) {
    const steps: Step[] = [];
    const ours = state.link !== null && namesBundle(state.link, entry, 'linux');
    const login = state.login !== null && namesBundle(state.login, entry, 'linux');
    const supervisor = state.supervisor !== null && supervisesBundle(state.supervisor, entry, 'linux');
    const paths = linuxPaths(entry, deps);

    if (login) {
      steps.push({ kind: 'remove', path: paths.login });
    }

    if (ours) {
      steps.push({ kind: 'remove', path: paths.link });
    }

    if (supervisor) {
      const unit = supervisorName(entry, deps.osHome, 'linux');

      steps.push({ kind: 'run', command: 'systemctl', args: ['--user', 'disable', '--now', unit] }, { kind: 'remove', path: paths.unit }, { kind: 'run', command: 'systemctl', args: ['--user', 'daemon-reload'] });

      if (state.linger?.on === true && state.linger.ours) {
        const user = lingerUser(deps);

        steps.push({ kind: 'run', command: 'loginctl', args: ['disable-linger', ...user], fix: `Run sudo loginctl disable-linger ${user[0] ?? '$USER'} to stop starting this user's services at boot.` });
      }
    }

    // A supervisor the unit did not start, such as one run by hand, holds the lock while the unit is stopped.
    if (supervisor || state.supervising) {
      steps.push({ kind: 'stop-supervisor', address: supervisorAddress(entry.home, 'linux') });
    }

    return steps;
  },
};
