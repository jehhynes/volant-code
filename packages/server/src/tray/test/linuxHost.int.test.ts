import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { LINUX_HOST, linuxHost } from '../hosts/linux.js';
import { TRAY_PNGS } from '../icons.js';
import { trayView } from '../state.js';
import type { HolderState, ServerState, TrayIcon } from '../state.js';

const runs = (command: string, args: string[]): boolean => spawnSync(command, args, { stdio: 'ignore' }).status === 0;
const linux = process.platform === 'linux' && runs('/usr/bin/python3', ['--version']);
const hasGtk = linux && runs('/usr/bin/python3', ['-I', '-c', "import gi; gi.require_version('Gtk', '3.0')"]);
const hasDisplay = Boolean(process.env['WAYLAND_DISPLAY'] || process.env['DISPLAY']);
// CI's Linux runner has no display: a virtual X server.
const wrapper = hasDisplay ? [] : runs('xvfb-run', ['--help']) ? ['xvfb-run', '-a'] : null;
const hasBus = runs('dbus-daemon', ['--version']) && runs('gdbus', ['help']);

/** A StatusNotifierWatcher that prints each item it registers, or refuses each. */
const WATCHER = String.raw`
import sys
from gi.repository import Gio, GLib
XML = '<node><interface name="org.kde.StatusNotifierWatcher"><method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method></interface></node>'
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
def call(_bus, _sender, _path, _interface, _method, parameters, invocation):
    if sys.argv[1] == 'refuse':
        invocation.return_dbus_error('org.kde.StatusNotifierWatcher.Error.Refused', 'no room')
    else:
        print(parameters.unpack()[0], flush=True)
        invocation.return_value(None)
bus.register_object('/StatusNotifierWatcher', Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0], call, None, None)
bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName', GLib.Variant('(su)', ('org.kde.StatusNotifierWatcher', 0)), None, 0, -1, None)
print('watching', flush=True)
GLib.MainLoop().run()
`;

interface Run {
  write(text: string): void;
  close(): void;
  readonly lines: Record<string, unknown>[];
  exited: Promise<{ code: number | null; stderr: string }>;
  /** The signals the host's menu sends from now, one line each, as gdbus monitor prints them. */
  monitor(): string[];
  /** Calls a method of the host's item or menu on its bus, its arguments in GVariant text, answering gdbus's output and error output. */
  call(path: '/StatusNotifierItem' | '/MenuBar', method: string, ...args: string[]): { out: string; err: string };
}

const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill();
  }
});

/** Starts a program whose stdout lines a test reads. */
function program(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): { child: ChildProcess; lines: string[] } {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
  const lines: string[] = [];

  children.push(child);
  createInterface({ input: child.stdout! }).on('line', (line) => lines.push(line));
  return { child, lines };
}

/**
 * A session bus of the test's own, so the host registers nothing on the desktop's; it has no accessibility bus, so GTK's bridge to it is off
 * (NO_AT_BRIDGE).
 */
async function privateBus(): Promise<NodeJS.ProcessEnv> {
  const daemon = program('dbus-daemon', ['--session', '--nofork', '--print-address=1']);

  await expect.poll(() => daemon.lines.length, { timeout: 10_000 }).toBe(1);
  return { ...process.env, DBUS_SESSION_BUS_ADDRESS: daemon.lines[0]!.trim(), NO_AT_BRIDGE: '1' };
}

async function watcher(env: NodeJS.ProcessEnv, mode: 'accept' | 'refuse'): Promise<string[]> {
  const { lines } = program('/usr/bin/python3', ['-I', '-u', '-c', WATCHER, mode], env);

  await expect.poll(() => lines, { timeout: 10_000 }).toContain('watching');
  return lines;
}

/** The host on a raw pipe, so a test can split lines, join them and send what is not JSON. */
async function start(env?: NodeJS.ProcessEnv, watcherWait?: number): Promise<Run> {
  const bus = env ?? (await privateBus());
  const host = linuxHost(watcherWait);
  const [file, ...prefix] = [...(wrapper ?? []), host.command];
  const { child, lines } = program(file!, [...prefix, ...host.args], bus);
  let stderr = '';

  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  child.stdin!.on('error', () => {});

  const gdbus = (...args: string[]) => {
    const called = spawnSync('gdbus', ['call', '--address', bus['DBUS_SESSION_BUS_ADDRESS']!, ...args], { encoding: 'utf8' });

    return { out: called.stdout, err: called.stderr };
  };

  const itemName = () => /org\.kde\.StatusNotifierItem-\d+-1/.exec(gdbus('--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.ListNames').out)![0];

  return {
    write: (text) => child.stdin!.write(text),
    close: () => child.stdin!.end(),
    get lines() {
      return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    },
    exited: new Promise((done) => child.once('close', (code) => done({ code, stderr }))),
    monitor: () => program('gdbus', ['monitor', '--address', bus['DBUS_SESSION_BUS_ADDRESS']!, '--dest', itemName(), '--object-path', '/MenuBar']).lines,
    call: (path, method, ...args) => gdbus('--dest', itemName(), '--object-path', path, '--method', method, '--', ...args),
  };
}

const ready = (run: Run) => expect.poll(() => run.lines, { timeout: 20_000 }).toContainEqual({ ready: true });
const line = (message: unknown): string => `${JSON.stringify(message)}\n`;
const DID_NOT_START: ServerState = { kind: 'did-not-start', reason: 'settings.json: web.port_x & web.host are not valid', settings: true };
const HUNG: HolderState = { kind: 'not-answering', pid: 9120 };
const view = (icon: TrayIcon, autostart: boolean, server: ServerState = DID_NOT_START) => ({ ...trayView({ server, holder: HUNG, autostart }), icon, image: TRAY_PNGS[icon] });
// The line the host's error names when stdin holds something that is not JSON.
const NOT_JSON = 'Expecting value: line 1 column 1 (char 0)';
const property = (run: Run, name: string) => run.call('/StatusNotifierItem', 'org.freedesktop.DBus.Properties.Get', "'org.kde.StatusNotifierItem'", `'${name}'`).out;
const getLayout = (run: Run) => run.call('/MenuBar', 'com.canonical.dbusmenu.GetLayout', '0', '-1', '@as []').out;
const click = (run: Run, number: number) => run.call('/MenuBar', 'com.canonical.dbusmenu.Event', String(number), "'clicked'", '<0>', '0');
/** Each menu item's ID by its label, or `separator` and its order. */
const numbers = (layout: string): Map<string, number> => {
  const found = new Map<string, number>();
  let separators = 0;

  for (const [, number, props] of layout.matchAll(/<\((\d+), \{([^}]*)\}/g)) {
    const label = /'label': <'([^']*)'>/.exec(props!)?.[1] ?? (props!.includes("'separator'") ? `separator ${++separators}` : null);

    if (label !== null) {
      found.set(label, Number(number));
    }
  }

  return found;
};

describe.runIf(runs('python3', ['--version']))('the Linux tray host script', () => {
  it('compiles as Python 3', () => {
    const compiled = spawnSync('python3', ['-c', 'import sys; compile(sys.stdin.read(), "host", "exec")'], { input: LINUX_HOST, encoding: 'utf8' });

    expect(compiled.stderr).toBe('');
    expect(compiled.status).toBe(0);
  });
});

describe.runIf(hasGtk && hasBus && wrapper !== null)('the Linux tray host', () => {
  it('serves each view as its item and menu, and reports activation and menu clicks', async () => {
    const run = await start();

    await ready(run);
    expect(property(run, 'Status')).toBe("(<'Passive'>,)\n");

    run.write(line(view('error', true)));
    await expect.poll(() => property(run, 'IconName')).toBe("(<'volant-tray-error'>,)\n");
    expect(property(run, 'Status')).toBe("(<'Active'>,)\n");
    expect(property(run, 'ToolTip')).toBe("(<('', @a(iiay) [], 'Volant Code', 'Volant Code: server did not start · terminal host not answering')>,)\n");

    const menu = getLayout(run);

    expect(menu).toMatch(/^\(uint32 1, \(0, \{'children-display': <'submenu'>\}, \[/);
    expect(menu).toContain("<(1, {'label': <'Open Volant Code'>, 'enabled': <true>}, @av [])>");
    expect(menu).toContain("{'type': <'separator'>}");
    // A status line, greyed; _ doubled, as dbusmenu reads one as a mnemonic.
    expect(menu).toContain("{'label': <'settings.json: web.port__x & web.host are not valid'>, 'enabled': <false>}");
    expect(menu).toContain("{'label': <'Start automatically'>, 'enabled': <true>, 'toggle-type': <'checkmark'>, 'toggle-state': <1>}");

    const signals = run.monitor();

    // Its first line says it is watching.
    await expect.poll(() => signals.length).toBeGreaterThan(0);
    run.write(line(view('running', false)));
    await expect.poll(() => property(run, 'IconName')).toBe("(<'volant-tray-running'>,)\n");
    expect(getLayout(run)).toMatch(/^\(uint32 2, .*'toggle-state': <0>/);
    // Sent itself, as GNOME's extension asks only for each item's type on a layout update.
    await expect.poll(() => signals.join('\n')).toMatch(new RegExp(`com\\.canonical\\.dbusmenu\\.ItemsPropertiesUpdated \\(\\[\\(${numbers(getLayout(run)).get('Start automatically')}, \\{'label': <'Start automatically'>, 'enabled': <true>, 'toggle-type': <'checkmark'>, 'toggle-state': <0>\\}\\)\\], @a\\(ias\\) \\[\\]\\)`));

    click(run, 1);
    run.call('/StatusNotifierItem', 'org.kde.StatusNotifierItem.Activate', '0', '0');
    run.call('/StatusNotifierItem', 'org.kde.StatusNotifierItem.SecondaryActivate', '0', '0');
    // A status line says nothing.
    click(run, numbers(getLayout(run)).get('Server: did not start')!);
    await expect.poll(() => run.lines.slice(1)).toEqual([{ menu: 'open' }, { click: 'open' }, { click: 'open' }]);

    run.close();
    expect(await run.exited).toEqual({ code: 0, stderr: '' });
  }, 60_000);

  it('keeps each entry its ID across views, so a click on an entry no longer shown does nothing', async () => {
    const run = await start();

    await ready(run);
    run.write(line(view('stopped', false, { kind: 'stopped', at: 0 })));
    await expect.poll(() => property(run, 'IconName')).toBe("(<'volant-tray-stopped'>,)\n");

    const before = numbers(getLayout(run));

    run.write(line(view('error', false, { kind: 'not-answering', pid: 18244 })));
    await expect.poll(() => property(run, 'IconName')).toBe("(<'volant-tray-error'>,)\n");

    const after = numbers(getLayout(run));

    // The same entry, or separator, keeps its ID; every other entry has an ID never used before.
    for (const [label, number] of after) {
      expect([label, before.has(label) ? before.get(label) : [...before.values()].includes(number) ? 'reused' : number]).toEqual([label, number]);
    }

    click(run, before.get('Start server')!);
    click(run, after.get('End server process and start again')!);
    await expect.poll(() => run.lines.slice(1)).toEqual([{ menu: 'end-server' }]);

    run.close();
    expect((await run.exited).code).toBe(0);
  }, 60_000);

  it('answers the dbusmenu defaults and refuses an item it does not have', async () => {
    const run = await start();

    await ready(run);
    run.write(line(view('running', true)));
    await expect.poll(() => property(run, 'IconName')).toBe("(<'volant-tray-running'>,)\n");

    expect(run.call('/MenuBar', 'com.canonical.dbusmenu.GetProperty', '1', "'visible'").out).toBe('(<true>,)\n');
    expect(run.call('/MenuBar', 'com.canonical.dbusmenu.GetProperty', '999', "'label'").err).toContain('No property label of menu item 999');
    expect(run.call('/MenuBar', 'com.canonical.dbusmenu.GetLayout', '999', '-1', '@as []').err).toContain('No menu item 999');
    expect(run.call('/MenuBar', 'com.canonical.dbusmenu.GetGroupProperties', '@ai []', "['label']").out).toMatch(/^\(\[\(0, @a\{sv\} \{\}\), \(1, \{'label': <'Open Volant Code'>\}\), /);
    expect(run.call('/MenuBar', 'com.canonical.dbusmenu.GetLayout', '0', '0', '@as []').out).toBe("(uint32 1, (0, {'children-display': <'submenu'>}, @av []))\n");

    run.close();
    expect(await run.exited).toEqual({ code: 0, stderr: '' });
  }, 60_000);

  it('writes each icon as its PNG in the folder it names, then exits 0 when stdin closes', async () => {
    const run = await start();

    await ready(run);

    const folder = /^\(<'(.*)'>,\)$/.exec(property(run, 'IconThemePath').trim())![1]!;

    for (const icon of Object.keys(TRAY_PNGS) as TrayIcon[]) {
      run.write(line(view(icon, false)));
      await expect.poll(() => property(run, 'IconName')).toBe(`(<'volant-tray-${icon}'>,)\n`);
      expect(readFileSync(join(folder, `volant-tray-${icon}.png`))).toEqual(Buffer.from(TRAY_PNGS[icon], 'base64'));
    }

    run.close();
    expect(await run.exited).toEqual({ code: 0, stderr: '' });
  }, 60_000);

  it('registers with a watcher, and exits naming why when it refuses or none appears', async () => {
    const env = await privateBus();
    const registered = await watcher(env, 'accept');
    const run = await start(env);

    await expect.poll(() => registered.slice(1), { timeout: 10_000 }).toEqual([expect.stringMatching(/^org\.kde\.StatusNotifierItem-\d+-1$/)]);
    run.close();
    expect(await run.exited).toEqual({ code: 0, stderr: '' });

    const refusing = await privateBus();

    await watcher(refusing, 'refuse');
    expect(await (await start(refusing)).exited).toEqual({ code: 1, stderr: expect.stringMatching(/^The panel refused the tray icon: .*no room\n$/) });

    expect(await (await start(undefined, 1)).exited).toEqual({ code: 1, stderr: 'No panel shows tray icons: no StatusNotifierWatcher on the session bus; on GNOME, turn on the AppIndicator extension\n' });
  }, 60_000);

  it('handles every line of one write, and stdin left on hang-up, before what is not JSON ends it', async () => {
    const run = await start();

    await ready(run);
    run.write(`${line(view('running', true))}${line(view('error', false))}not json\n`);
    run.close();

    const { code, stderr } = await run.exited;

    expect(code).toBe(1);
    // A view it could not read would have ended it with its own error first.
    expect(stderr).toContain(NOT_JSON);
  }, 60_000);

  it('joins a line split across two writes', async () => {
    const run = await start();
    const text = line(view('update', false));

    await ready(run);
    run.write(text.slice(0, 200));
    await new Promise((done) => setTimeout(done, 300));
    run.write(`${text.slice(200)}not json\n`);

    const { code, stderr } = await run.exited;

    expect(code).toBe(1);
    expect(stderr).toContain(NOT_JSON);
  }, 60_000);

  it('quits on a quit line with stdin still open, and with a confirm open on a quit line or stdin closing', async () => {
    const confirm = line({ confirm: { id: 'end-holder', title: 'Volant Code', text: 'End the terminal host?', ok: 'End terminal host' } });
    const quitting = await start();

    await ready(quitting);
    quitting.write(`${line(view('running', false))}${line({ quit: true })}`);
    expect(await quitting.exited).toEqual({ code: 0, stderr: '' });

    const confirmQuit = await start();

    await ready(confirmQuit);
    confirmQuit.write(confirm);
    await new Promise((done) => setTimeout(done, 300));
    confirmQuit.write(line({ quit: true }));
    expect(await confirmQuit.exited).toEqual({ code: 0, stderr: '' });

    const confirmClose = await start();

    await ready(confirmClose);
    confirmClose.write(confirm);
    await new Promise((done) => setTimeout(done, 300));
    confirmClose.close();
    expect(await confirmClose.exited).toEqual({ code: 0, stderr: '' });
  }, 60_000);
});

describe.runIf(hasGtk)('the Linux tray host without a display', () => {
  it('exits 1 naming the display when it cannot open one', () => {
    const { WAYLAND_DISPLAY: _wayland, ...env } = process.env;
    const run = spawnSync('/usr/bin/python3', linuxHost().args, { env: { ...env, DISPLAY: ':99999', GDK_BACKEND: 'x11' }, input: '', encoding: 'utf8' });

    expect(run.status).toBe(1);
    expect(run.stderr).toBe('Cannot open the desktop display\n');
  });
});

describe.runIf(linux)('the Linux tray host without gi', () => {
  const folders: string[] = [];

  afterAll(() => {
    for (const folder of folders) {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('exits 1 naming the packages', (context) => {
    const folder = mkdtempSync(join(tmpdir(), 'tray-venv-'));

    folders.push(folder);

    // A venv without the system's site packages, so gi is missing; Debian's python3 can lack the venv module.
    if (!runs('/usr/bin/python3', ['-m', 'venv', '--without-pip', folder])) {
      context.skip();
    }

    const run = spawnSync(join(folder, 'bin', 'python'), linuxHost().args, { input: '', encoding: 'utf8' });

    expect(run.status).toBe(1);
    expect(run.stderr).toBe("Install python3-gi and gir1.2-gtk-3.0 for the tray icon: No module named 'gi'\n");
  });
});
