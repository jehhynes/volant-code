import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { volantFolderOf } from '@volant/core/folders/paths';
import { supervisorAddress } from '../../lifecycle/supervise.js';
import { desktopExec, LAUNCHD_PREFIX, namesBundle, nameSuffix, startArguments, superviseArguments, supervisesBundle, supervisorName } from '../autostart.js';
import type { AutostartDeps, AutostartSystem, StartEntry, Step } from '../autostart.js';

const LAUNCHCTL = '/bin/launchctl';
const OSACOMPILE = '/usr/bin/osacompile';
const PLUTIL = '/usr/bin/plutil';
const CODESIGN = '/usr/bin/codesign';
export const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/** launchctl's exit codes for a job that is not loaded: 3, No such process, and 113, Could not find specified service. */
export const NOT_LOADED = [3, 113];

/**
 * Waits until launchd no longer has the job `$0`. `bootout` answers before launchd has removed the job, and `bootstrap` fails until then. Any
 * other answer of `launchctl print` is asked again, until the run's time limit.
 */
const WAIT_UNLOADED = `while :; do ${LAUNCHCTL} print "$0" >/dev/null 2>&1; case $? in ${NOT_LOADED.join('|')}) exit 0;; esac; /bin/sleep 0.1; done`;

/** The `volant:` link app's bundle ID; one per user, as Linux's link entry is. */
export const LINK_BUNDLE_ID = `${LAUNCHD_PREFIX}.link`;
export const LINK_NAME = 'Volant Code Link';
export const LINK_APP = `${LINK_NAME}.app`;
/** The `volant:` scheme, which the app opens as a viewer; Launch Services takes a URL type with no role as one the app does not handle. */
export const LINK_URL_TYPES = '[{"CFBundleURLName":"Volant Code link","CFBundleURLSchemes":["volant"],"CFBundleTypeRole":"Viewer"}]';

/** The file in the link app that holds the command it runs, which status and `off` read. */
export const LINK_COMMAND = join('Contents', 'Resources', 'start-command');

/** The login agent's label: `com.volantcode.start`, or with another Volant Code folder's hash. */
export function loginLabel(entry: StartEntry, osHome: string): string {
  const hash = nameSuffix(entry, osHome, 'darwin');

  return hash === '' ? `${LAUNCHD_PREFIX}.start` : `${LAUNCHD_PREFIX}.start.${hash}`;
}

/** Where the agents, the link app and the files that build it go: the app is built beside its place and moved there once signed. */
function macPaths(entry: StartEntry, deps: AutostartDeps): { login: string; supervisor: string; app: string; staged: string; previous: string; source: string; log: string } {
  const agents = join(deps.osHome, 'Library', 'LaunchAgents');
  const apps = join(deps.osHome, 'Applications');

  return {
    login: join(agents, `${loginLabel(entry, deps.osHome)}.plist`),
    supervisor: join(agents, `${supervisorName(entry, deps.osHome, 'darwin')}.plist`),
    app: join(apps, LINK_APP),
    staged: join(apps, '.volant-link-new.app'),
    previous: join(apps, '.volant-link-old.app'),
    source: join(apps, '.volant-link.applescript'),
    log: join(volantFolderOf(entry.home), 'launchd.log'),
  };
}

const xmlText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlValue = (text: string): string => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/**
 * A launchd agent. `PATH` is the PATH of the shell that ran `autostart on`, since launchd's own lacks Homebrew's folders and the harness CLIs.
 * `ProcessType` Interactive keeps launchd from the CPU and I/O limits it applies by default, which the server and its sessions would inherit;
 * `AbandonProcessGroup` leaves what the job started running when the job ends, as systemd's `KillMode=process` does. The supervisor's agent
 * runs again whenever it exits, at most every 10 seconds, so one that lost the lock to another supervisor tries again.
 */
export function launchAgent(label: string, args: readonly string[], path: string | undefined, log: string, keepAlive: boolean): string {
  const string = (text: string) => `<string>${xmlText(text)}</string>`;

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>Label</key>',
    `\t${string(label)}`,
    '\t<key>ProgramArguments</key>',
    '\t<array>',
    ...args.map((arg) => `\t\t${string(arg)}`),
    '\t</array>',
    ...(path ? ['\t<key>EnvironmentVariables</key>', '\t<dict>', '\t\t<key>PATH</key>', `\t\t${string(path)}`, '\t</dict>'] : []),
    '\t<key>RunAtLoad</key>',
    '\t<true/>',
    ...(keepAlive ? ['\t<key>KeepAlive</key>', '\t<true/>', '\t<key>ThrottleInterval</key>', '\t<integer>10</integer>'] : []),
    '\t<key>AbandonProcessGroup</key>',
    '\t<true/>',
    '\t<key>ProcessType</key>',
    '\t<string>Interactive</string>',
    '\t<key>StandardOutPath</key>',
    `\t${string(log)}`,
    '\t<key>StandardErrorPath</key>',
    `\t${string(log)}`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/** An agent's `ProgramArguments`, quoted as the other platforms' commands are, or null for none. */
export function agentCommand(plist: string): string | null {
  const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)?.[1];
  const args = array === undefined ? [] : [...array.matchAll(/<string>([^<]*)<\/string>/g)].map((match) => xmlValue(match[1]!));

  return args.length === 0 ? null : desktopExec(args);
}

/** A shell word in single quotes. */
const shellQuoted = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`;
/** An AppleScript string literal. */
const appleString = (text: string): string => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * The link app's AppleScript: Launch Services hands a `volant:` URL to a running app as an `open location` event, and a cold start runs `run`, so
 * both start the server; the URL's text is never used. The command's paths are double-quoted for the shell, which `unsafe` makes safe.
 */
export function linkScript(entry: StartEntry, path: string | undefined): string {
  const command = `${path ? `PATH=${shellQuoted(path)} ` : ''}${desktopExec(startArguments(entry))} >/dev/null 2>&1`;

  return [
    `-- Written by server.js autostart on: starts the Volant Code server for ${entry.home} when a volant: link opens.`,
    'on open location linkText',
    '\tstartServer()',
    'end open location',
    '',
    'on run',
    '\tstartServer()',
    'end run',
    '',
    'on startServer()',
    `\tdo shell script ${appleString(command)}`,
    'end startServer',
    '',
  ].join('\n');
}

const read = (path: string, of: (text: string) => string | null): string | null => (existsSync(path) ? of(readFileSync(path, 'utf8')) : null);

const domain = (deps: AutostartDeps): string => `gui/${String(deps.uid)}`;

/**
 * macOS: a launchd agent that runs `server.js start` at login, an AppleScript app that handles `volant:` links, registered with Launch Services,
 * and the supervisor's launchd agent, loaded with `launchctl bootstrap gui/<uid>`.
 */
export const macAutostart: AutostartSystem = {
  platform: 'darwin',
  supervisorLabel: (name) => `launchd agent ${name}`,
  supervisorKind: 'supervisor agent',
  refuse: (deps) => {
    if (deps.uid === undefined) return 'the user ID is unknown, so the agents cannot be loaded into its launchd domain';

    // sudo keeps the user's HOME, so root would write files there that the user cannot replace.
    return deps.uid === 0 ? 'autostart belongs to the user who logs in, not to root. Run the command again without sudo' : null;
  },
  async state(entry, deps) {
    const paths = macPaths(entry, deps);

    return {
      login: read(paths.login, agentCommand),
      link: read(join(paths.app, LINK_COMMAND), (text) => text.trim() || null),
      supervisor: read(paths.supervisor, agentCommand),
      supervising: await deps.supervisorRunning(supervisorAddress(entry.home, 'darwin')),
    };
  },
  onSteps(entry, deps) {
    const paths = macPaths(entry, deps);
    const label = supervisorName(entry, deps.osHome, 'darwin');
    const path = deps.env['PATH'];
    const info = join(paths.staged, 'Contents', 'Info.plist');

    return [
      // Written only: launchd loads it at the next login, as an XDG autostart entry is read.
      { kind: 'write', path: paths.login, content: launchAgent(loginLabel(entry, deps.osHome), startArguments(entry), path, paths.log, false) },
      // The app is built and signed beside its place, so a failure leaves the link app there as it was.
      { kind: 'remove', path: paths.staged, folder: true },
      { kind: 'write', path: paths.source, content: linkScript(entry, path) },
      { kind: 'run', command: OSACOMPILE, args: ['-o', paths.staged, paths.source] },
      { kind: 'remove', path: paths.source },
      { kind: 'write', path: join(paths.staged, LINK_COMMAND), content: `${desktopExec(startArguments(entry))}\n` },
      { kind: 'run', command: PLUTIL, args: ['-replace', 'CFBundleIdentifier', '-string', LINK_BUNDLE_ID, info] },
      // osacompile names the app after the folder it was built in.
      { kind: 'run', command: PLUTIL, args: ['-replace', 'CFBundleName', '-string', LINK_NAME, info] },
      { kind: 'run', command: PLUTIL, args: ['-replace', 'CFBundleURLTypes', '-json', LINK_URL_TYPES, info] },
      { kind: 'run', command: PLUTIL, args: ['-replace', 'LSUIElement', '-bool', 'YES', info] },
      // The edits break osacompile's signature, which Apple silicon needs whole; an ad hoc one replaces it.
      { kind: 'run', command: CODESIGN, args: ['--force', '--sign', '-', paths.staged] },
      // The link app there is kept aside until the new one is registered, so a failure leaves it to be put back by hand.
      { kind: 'remove', path: paths.previous, folder: true },
      { kind: 'move', from: paths.app, to: paths.previous, optional: true },
      { kind: 'move', from: paths.staged, to: paths.app },
      { kind: 'run', command: LSREGISTER, args: ['-f', paths.app] },
      { kind: 'remove', path: paths.previous, folder: true },
      { kind: 'write', path: paths.supervisor, content: launchAgent(label, superviseArguments(entry), path, paths.log, true) },
      // The job is unloaded and its supervisor stopped, so the new definition's supervisor takes the lock rather than exiting beside the old.
      { kind: 'run', command: LAUNCHCTL, args: ['bootout', `${domain(deps)}/${label}`], ok: NOT_LOADED },
      { kind: 'stop-supervisor', address: supervisorAddress(entry.home, 'darwin') },
      { kind: 'run', command: '/bin/sh', args: ['-c', WAIT_UNLOADED, `${domain(deps)}/${label}`] },
      { kind: 'run', command: LAUNCHCTL, args: ['bootstrap', domain(deps), paths.supervisor] },
    ];
  },
  offSteps(entry, state, deps) {
    const steps: Step[] = [];
    const paths = macPaths(entry, deps);

    if (state.login !== null && namesBundle(state.login, entry, 'darwin')) {
      // Loaded since login; it runs only at load, but stays listed until unloaded.
      steps.push({ kind: 'run', command: LAUNCHCTL, args: ['bootout', `${domain(deps)}/${loginLabel(entry, deps.osHome)}`], ok: NOT_LOADED }, { kind: 'remove', path: paths.login });
    }

    if (state.link !== null && namesBundle(state.link, entry, 'darwin')) {
      steps.push({ kind: 'run', command: LSREGISTER, args: ['-u', paths.app] }, { kind: 'remove', path: paths.app, folder: true });
    }

    const supervisor = state.supervisor !== null && supervisesBundle(state.supervisor, entry, 'darwin');

    if (supervisor) {
      // Unloaded first, so launchd does not start the supervisor again once it is asked to stop.
      steps.push({ kind: 'run', command: LAUNCHCTL, args: ['bootout', `${domain(deps)}/${supervisorName(entry, deps.osHome, 'darwin')}`], ok: NOT_LOADED }, { kind: 'remove', path: paths.supervisor });
    }

    if (supervisor || state.supervising) {
      steps.push({ kind: 'stop-supervisor', address: supervisorAddress(entry.home, 'darwin') });
    }

    return steps;
  },
};
