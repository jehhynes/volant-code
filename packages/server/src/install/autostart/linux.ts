import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { supervisorAddress } from '../../lifecycle/supervise.js';
import { desktopExec, namesBundle, nameSuffix, startArguments, superviseArguments, supervisesBundle, supervisorName } from '../autostart.js';
import type { AutostartDeps, AutostartSystem, StartEntry, Step } from '../autostart.js';

export const LINK_SCHEME = 'x-scheme-handler/volant';

/**
 * The supervisor's systemd user unit. It runs with the graphical session, as the login start does, so the servers it starts get that session's
 * environment. `KillMode=process` stops only the supervisor with the unit, never the server it started, which runs on in the unit's control group.
 * systemd starts it again after a failure, waiting longer each time where it supports `RestartSteps`.
 */
export function supervisorUnit(entry: StartEntry): string {
  return [
    '[Unit]',
    `Description=Starts the Volant Code server for ${entry.home} again if it stops without server.js --stop. Written by server.js autostart on.`,
    'PartOf=graphical-session.target',
    'After=graphical-session.target',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${desktopExec(superviseArguments(entry))}`,
    'Restart=on-failure',
    'RestartSec=10',
    'RestartSteps=5',
    'RestartMaxDelaySec=300',
    'KillMode=process',
    '',
    '[Install]',
    'WantedBy=graphical-session.target',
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

function desktopEntry(entry: StartEntry, extra: string[]): string {
  return ['[Desktop Entry]', 'Type=Application', 'Name=Volant Code', 'Comment=Starts the Volant Code server', `Exec=${desktopExec(startArguments(entry))}`, 'Terminal=false', 'NoDisplay=true', ...extra, ''].join('\n');
}

function execOf(text: string): string | null {
  return /^Exec=(.*)$/m.exec(text)?.[1] ?? null;
}

function execStartOf(text: string): string | null {
  return /^ExecStart=(.*)$/m.exec(text)?.[1] ?? null;
}

/** Linux: an XDG autostart entry, a desktop entry that handles `volant:` links, made the default with xdg-mime, and the supervisor's systemd user unit. */
export const linuxAutostart: AutostartSystem = {
  platform: 'linux',
  supervisorLabel: (name) => `systemd user unit ${name}`,
  supervisorKind: 'supervisor unit',
  async state(entry, deps) {
    const paths = linuxPaths(entry, deps);
    const read = (path: string, of: (text: string) => string | null): string | null => (existsSync(path) ? of(readFileSync(path, 'utf8')) : null);

    return { login: read(paths.login, execOf), link: read(paths.link, execOf), supervisor: read(paths.unit, execStartOf), supervising: await deps.supervisorRunning(supervisorAddress(entry.home, 'linux')) };
  },
  onSteps(entry, deps) {
    const paths = linuxPaths(entry, deps);
    const unit = supervisorName(entry, deps.osHome, 'linux');

    return [
      { kind: 'write', path: paths.login, content: desktopEntry(entry, ['X-GNOME-Autostart-enabled=true']) },
      { kind: 'write', path: paths.link, content: desktopEntry(entry, [`MimeType=${LINK_SCHEME};`]) },
      { kind: 'run', command: 'xdg-mime', args: ['default', 'volant-link.desktop', LINK_SCHEME] },
      { kind: 'write', path: paths.unit, content: supervisorUnit(entry) },
      { kind: 'run', command: 'systemctl', args: ['--user', 'daemon-reload'] },
      { kind: 'run', command: 'systemctl', args: ['--user', 'enable', unit] },
      // A supervisor the unit did not start would keep the lock, so the unit's own would exit at once.
      { kind: 'stop-supervisor', address: supervisorAddress(entry.home, 'linux') },
      // A restart, not a start, so a supervisor running an older definition picks up this one; only the supervisor stops (KillMode=process).
      { kind: 'run', command: 'systemctl', args: ['--user', 'restart', unit] },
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
    }

    // A supervisor the unit did not start, such as one run by hand, holds the lock while the unit is stopped.
    if (supervisor || state.supervising) {
      steps.push({ kind: 'stop-supervisor', address: supervisorAddress(entry.home, 'linux') });
    }

    return steps;
  },
};
