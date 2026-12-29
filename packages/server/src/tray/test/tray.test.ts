import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answers } from '@volant/core/folders/answers';
import { volantFolderOf } from '@volant/core/folders/paths';
import { holdTrayLock, runTrayCommand, Tray, trayAddress, trayOffPath } from '../tray.js';
import type { HostIo, TrayDeps } from '../tray.js';
import type { HostCommand } from '../hosts.js';
import type { HolderState, ServerState, TrayIcon } from '../state.js';

const RUNNING: ServerState = { kind: 'running', version: '0.9.0', build: 'aaaaaaa', installed: 'aaaaaaa' };
const HOLDER: HolderState = { kind: 'not-running', logged: true };
/** A host's images, each naming its state, so a view showing another host's image fails. */
const ICONS: Record<TrayIcon, string> = { running: 'host-running', starting: 'host-starting', update: 'host-update', stopped: 'host-stopped', error: 'host-error' };

/** The host's end of the lines: what the tray sent, a way to send it a message, and its exit, which closing its stdin also brings. */
function fakeHost(): { io: HostIo; sent: Record<string, unknown>[]; say(message: Record<string, unknown>): void; exit(why: string): void } {
  const sent: Record<string, unknown>[] = [];
  let listener: (message: Record<string, unknown>) => void = () => {
    throw new Error('the tray sent a message before it listened');
  };
  let end: (why: string) => void = () => {};
  const ended = new Promise<string>((done) => (end = done));

  return {
    io: { send: (message) => sent.push(message as Record<string, unknown>), onMessage: (one) => (listener = one), ended, close: () => end('stdin closed') },
    sent,
    say: (message) => listener(message),
    exit: (why) => end(why),
  };
}

type Fixture = ReturnType<typeof fixture>;

function fixture(state: { server: ServerState; holder?: HolderState }) {
  const host = fakeHost();
  const current = { server: state.server, holder: state.holder ?? HOLDER, autostart: false, off: false, newBuild: false };
  const deps = {
    host: host.io,
    icons: ICONS,
    read: vi.fn(async () => ({ server: current.server, holder: current.holder })),
    autostartOn: vi.fn(async () => current.autostart),
    setAutostart: vi.fn(async (on: boolean) => {
      current.autostart = on;
      return null;
    }),
    openLink: vi.fn(async () => 'http://127.0.0.1:47700/page?t=one-time'),
    startServer: vi.fn(async (): Promise<string | null> => null),
    post: vi.fn(async (_path: '/shutdown' | '/restart'): Promise<string | null> => null),
    killTree: vi.fn(async (_pid: number): Promise<{ error: string } | null> => null),
    endProcess: vi.fn(async (_pid: number): Promise<{ error: string } | null> => null),
    open: vi.fn((_target: string) => {}),
    settingsFile: () => 'C:\\config\\settings.json',
    serverLog: 'C:\\home\\.volant\\server.log',
    holderLog: 'C:\\home\\.volant\\holder.log',
    folder: 'C:\\home\\.volant',
    turnedOff: () => current.off,
    newBuild: () => current.newBuild,
    log: vi.fn(),
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, Math.min(ms, 5))),
  } satisfies TrayDeps;
  const tray = new Tray(deps);
  const run = tray.run();

  return { host, current, deps, run };
}

/** The views the host was sent, by their tooltips. */
const views = (sent: Record<string, unknown>[]): unknown[] => sent.filter((message) => 'tip' in message).map((message) => message['tip']);

async function quit(one: Fixture): Promise<void> {
  one.host.say({ menu: 'quit' });
  expect(await one.run).toBe('quit');
}

describe('Tray', () => {
  it('sends the view with its icon once, and again only when it changes', async () => {
    const one = fixture({ server: RUNNING });

    await vi.waitFor(() => expect(one.deps.read.mock.calls.length).toBeGreaterThan(3));
    expect(views(one.host.sent)).toEqual(['Volant Code: server running · terminal host not running']);
    expect(one.host.sent[0]).toMatchObject({ icon: 'running', image: 'host-running' });

    one.current.server = { kind: 'stopped', at: 0 };
    await vi.waitFor(() => expect(views(one.host.sent)).toHaveLength(2));
    expect(one.host.sent[1]).toMatchObject({ icon: 'stopped', image: 'host-stopped', tip: 'Volant Code: server stopped · terminal host not running' });
    await quit(one);
  });

  it('opens the page on a left click while the server runs, and Open settings at its Settings', async () => {
    const one = fixture({ server: RUNNING });

    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    one.host.say({ click: 'open' });
    await vi.waitFor(() => expect(one.deps.open).toHaveBeenCalledWith('http://127.0.0.1:47700/page?t=one-time'));
    one.host.say({ menu: 'settings' });
    await vi.waitFor(() => expect(one.deps.open).toHaveBeenCalledWith('http://127.0.0.1:47700/page?t=one-time#settings'));
    expect(one.deps.startServer).not.toHaveBeenCalled();
    await quit(one);
  });

  it('starts a stopped server on a left click and opens the page once it answers, showing it starting meanwhile', async () => {
    const one = fixture({ server: { kind: 'stopped', at: 0 } });

    one.deps.startServer.mockImplementation(async () => {
      one.current.server = { kind: 'starting' };
      return null;
    });
    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    one.host.say({ click: 'open' });
    await vi.waitFor(() => expect(views(one.host.sent)).toContain('Volant Code: server starting · terminal host not running'));
    expect(one.deps.startServer).toHaveBeenCalledTimes(1);
    expect(one.deps.open).not.toHaveBeenCalled();

    one.current.server = RUNNING;
    await vi.waitFor(() => expect(one.deps.open).toHaveBeenCalledWith('http://127.0.0.1:47700/page?t=one-time'));
    expect(one.deps.open).toHaveBeenCalledTimes(1);
    await quit(one);
  });

  it('asks the started server for its link once it answers, and keeps Open settings\' hash', async () => {
    const one = fixture({ server: { kind: 'stopped', at: 0 } });

    one.deps.startServer.mockImplementation(async () => {
      one.current.server = { kind: 'starting' };
      return null;
    });
    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    one.host.say({ menu: 'settings' });
    await vi.waitFor(() => expect(one.deps.startServer).toHaveBeenCalledTimes(1));
    expect(one.deps.openLink).not.toHaveBeenCalled();

    one.current.server = RUNNING;
    await vi.waitFor(() => expect(one.deps.open).toHaveBeenCalledWith('http://127.0.0.1:47700/page?t=one-time#settings'));
    expect(one.deps.openLink).toHaveBeenCalledTimes(1);
    await quit(one);
  });

  it('opens nothing later once a start it made fails, and logs why the tray could not start the server', async () => {
    const one = fixture({ server: { kind: 'not-running' } });

    one.deps.startServer.mockResolvedValue('No server is installed in C:\\home\\.volant\\server.js');

    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    one.host.say({ click: 'open' });
    await vi.waitFor(() => expect(one.deps.log).toHaveBeenCalledWith('tray: the server did not start: No server is installed in C:\\home\\.volant\\server.js', 'warn'));
    one.current.server = RUNNING;
    await vi.waitFor(() => expect(views(one.host.sent)).toHaveLength(2));
    expect(one.deps.open).not.toHaveBeenCalled();
    await quit(one);
  });

  it('runs each menu item: the server control routes, the files and the folder', async () => {
    const one = fixture({ server: RUNNING });

    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));

    for (const menu of ['stop', 'restart', 'server-log', 'holder-log', 'folder']) {
      one.host.say({ menu });
    }

    await vi.waitFor(() => expect(one.deps.open).toHaveBeenCalledTimes(3));
    expect(one.deps.post.mock.calls).toEqual([['/shutdown'], ['/restart']]);
    expect(one.deps.open.mock.calls.map(([target]) => target).sort()).toEqual(['C:\\home\\.volant', 'C:\\home\\.volant\\holder.log', 'C:\\home\\.volant\\server.log']);

    one.current.server = { kind: 'did-not-start', reason: 'settings.json is not valid JSON', settings: true };
    await vi.waitFor(() => expect(views(one.host.sent)).toHaveLength(2));
    one.host.say({ menu: 'settings-file' });
    await vi.waitFor(() => expect(one.deps.open).toHaveBeenLastCalledWith('C:\\config\\settings.json'));
    await quit(one);
  });

  it('logs a refused stop', async () => {
    const one = fixture({ server: RUNNING });

    one.deps.post.mockResolvedValue('the server (pid 7) did not answer');

    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    one.host.say({ menu: 'stop' });
    await vi.waitFor(() => expect(one.deps.log).toHaveBeenCalledWith('tray: could not stop the server: the server (pid 7) did not answer', 'warn'));
    await quit(one);
  });

  it('turns autostart to the other state and shows it checked once read again', async () => {
    const one = fixture({ server: RUNNING });

    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    expect(one.host.sent[0]!['menu']).toContainEqual({ id: 'autostart', label: 'Start automatically', checked: false });
    one.host.say({ menu: 'autostart' });
    await vi.waitFor(() => expect(one.host.sent.at(-1)!['menu']).toContainEqual({ id: 'autostart', label: 'Start automatically', checked: true }));
    expect(one.deps.setAutostart).toHaveBeenCalledWith(true);
    await quit(one);
  });

  it('ends a server that does not answer, but not the terminal host it started, and starts it again', async () => {
    const one = fixture({ server: { kind: 'not-answering', pid: 18244 } });

    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    one.host.say({ menu: 'end-server' });
    await vi.waitFor(() => expect(one.deps.startServer).toHaveBeenCalledTimes(1));
    expect(one.deps.endProcess).toHaveBeenCalledWith(18244);
    expect(one.deps.killTree).not.toHaveBeenCalled();
    await quit(one);
  });

  it('keeps a click to open while a read from before it was under way, and opens the page once the server answers', async () => {
    const one = fixture({ server: { kind: 'stopped', at: 0 } });
    let finish: (() => void) | null = null;

    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    // The next read holds until after the click, then answers what it found before it: stopped.
    one.deps.read.mockImplementationOnce(async () => {
      const before = { server: one.current.server, holder: one.current.holder };

      await new Promise<void>((done) => (finish = done));
      return before;
    });
    await vi.waitFor(() => expect(finish).not.toBeNull());
    one.deps.startServer.mockImplementation(async () => {
      one.current.server = { kind: 'starting' };
      return null;
    });
    one.host.say({ click: 'open' });
    await vi.waitFor(() => expect(one.deps.startServer).toHaveBeenCalledTimes(1));
    finish!();
    one.current.server = RUNNING;
    await vi.waitFor(() => expect(one.deps.open).toHaveBeenCalledWith('http://127.0.0.1:47700/page?t=one-time'));
    await quit(one);
  });

  it('asks before ending a terminal host that does not answer, and ends it only once confirmed', async () => {
    const one = fixture({ server: RUNNING, holder: { kind: 'not-answering', pid: 9120 } });

    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    one.host.say({ menu: 'end-holder' });
    await vi.waitFor(() =>
      expect(one.host.sent).toContainEqual({
        confirm: { id: 'end-holder 9120', title: 'Volant Code', text: 'End the terminal host? The terminal host is not answering (pid 9120). The sessions in the terminal host will end, and the server will start a new terminal host with the next session.', ok: 'End terminal host' },
      }),
    );
    expect(one.deps.killTree).not.toHaveBeenCalled();
    one.host.say({ confirmed: 'end-holder 9120' });
    await vi.waitFor(() => expect(one.deps.killTree).toHaveBeenCalledWith(9120));
    await quit(one);
  });

  it('ends no terminal host that replaced the one the confirm named', async () => {
    const one = fixture({ server: RUNNING, holder: { kind: 'not-answering', pid: 9120 } });

    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    one.host.say({ menu: 'end-holder' });
    await vi.waitFor(() => expect(one.host.sent).toContainEqual({ confirm: expect.objectContaining({ id: 'end-holder 9120' }) }));
    one.current.holder = { kind: 'not-answering', pid: 9121 };
    one.host.say({ menu: 'folder' });
    await vi.waitFor(() => expect(JSON.stringify(one.host.sent.at(-1))).toContain('pid 9121'));
    one.host.say({ confirmed: 'end-holder 9120' });
    await quit(one);
    expect(one.deps.killTree).not.toHaveBeenCalled();
  });

  it('quits on Quit tray by telling the host and closing its stdin', async () => {
    const one = fixture({ server: RUNNING });

    await vi.waitFor(() => expect(one.host.sent).toHaveLength(1));
    await quit(one);
    expect(one.host.sent.at(-1)).toEqual({ quit: true });
    expect(await one.host.io.ended).toBe('stdin closed');
  });

  it('exits when its host ends, logging why', async () => {
    const one = fixture({ server: RUNNING });

    one.host.exit('it exited with code 1: Add-Type failed');
    expect(await one.run).toBe('host');
    expect(one.deps.log).toHaveBeenCalledWith('tray: the tray host ended, so the tray exits: it exited with code 1: Add-Type failed', 'warn');
  });

  it('quits once server.js tray off turns it off, and once a new build is installed', async () => {
    const off = fixture({ server: RUNNING });

    off.current.off = true;
    expect(await off.run).toBe('off');
    expect(off.host.sent.at(-1)).toEqual({ quit: true });

    const update = fixture({ server: RUNNING });

    update.current.newBuild = true;
    expect(await update.run).toBe('new-build');
  });
});

describe('runTrayCommand', () => {
  const homes: string[] = [];

  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { recursive: true, force: true });
    }
  });

  function command(argv: string[], home: string, host: HostCommand | { unsupported: string } = { command: 'host', args: [], icons: ICONS }) {
    const out: string[] = [];
    const err: string[] = [];
    const deps = { home, host, run: vi.fn(async () => 'quit' as const), startTray: vi.fn(), out: (text: string) => out.push(text), err: (text: string) => err.push(text) };

    return { done: runTrayCommand(argv, deps), deps, out, err };
  }

  function testHome(): string {
    const home = mkdtempSync(join(tmpdir(), 'tray-command-'));

    homes.push(home);
    mkdirSync(volantFolderOf(home), { recursive: true });
    return home;
  }

  it('turns the tray off, so a run does nothing, says so in status, and on again, starting it', async () => {
    const home = testHome();
    const off = command(['off'], home);

    expect(await off.done).toBe(0);
    expect(existsSync(trayOffPath(home))).toBe(true);

    const run = command([], home);

    expect(await run.done).toBe(0);
    expect(run.deps.run).not.toHaveBeenCalled();

    const status = command(['status'], home);

    expect(await status.done).toBe(0);
    expect(status.out.join('')).toBe('Tray: off (server.js tray off); server.js tray on turns it on, not running.\n');

    const on = command(['on'], home);

    expect(await on.done).toBe(0);
    expect(existsSync(trayOffPath(home))).toBe(false);
    expect(on.deps.startTray).toHaveBeenCalledTimes(1);
  });

  it.runIf(process.platform === 'darwin')('takes the lock over the socket file a killed tray left, and holds it until it is closed', async () => {
    const home = testHome();

    writeFileSync(trayAddress(home), '');

    const lock = await holdTrayLock(home);

    expect(lock).not.toBeNull();
    expect(await answers(trayAddress(home))).toBe(true);
    expect(await holdTrayLock(home)).toBeNull();

    await new Promise((done) => lock!.close(done));
    expect(await answers(trayAddress(home))).toBe(false);
  });

  it('starts no second tray while one holds the lock, and runs the tray otherwise, starting the new build\'s tray after a new build ends it', async () => {
    const home = testHome();
    const lock = await holdTrayLock(home);

    expect(await holdTrayLock(home)).toBeNull();

    const on = command(['on'], home);

    expect(await on.done).toBe(0);
    expect(on.deps.startTray).not.toHaveBeenCalled();
    await new Promise((done) => lock!.close(done));

    const run = command([], home);

    run.deps.run.mockResolvedValue('new-build' as never);
    expect(await run.done).toBe(0);
    expect(run.deps.startTray).toHaveBeenCalledTimes(1);
  });

  it('refuses usage errors, and a run or on where this OS has no tray host', async () => {
    const home = testHome();
    const usage = command(['sideways'], home);

    expect(await usage.done).toBe(1);
    expect(usage.err.join('')).toBe('Usage: server.js tray [on | off | status]\n');

    const none = command([], home, { unsupported: 'the tray icon works on Windows and Linux, not yet on darwin' });

    expect(await none.done).toBe(1);
    expect(none.err.join('')).toBe('No tray: the tray icon works on Windows and Linux, not yet on darwin.\n');
    expect(none.deps.run).not.toHaveBeenCalled();
  });
});
