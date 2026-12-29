import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HolderControl } from '../../sessions/holderCli.js';
import { runUninstall } from '../uninstall.js';
import type { UninstallDeps } from '../uninstall.js';

let home: string;
const inFolder = (name: string) => join(home, '.volant', name);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'volant-uninstall-'));
  mkdirSync(inFolder('holder'), { recursive: true });
  for (const name of ['server.js', 'hook.mjs', 'volant.db', 'settings.json', 'server.log']) writeFileSync(inFolder(name), name);
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

/** An installed Volant Code with its server, tray, supervisor and login entries on, over a terminal host with `live` open sessions. */
function setup({ live = 0, host = true, deps = {} }: { live?: number; host?: boolean; deps?: Partial<UninstallDeps> } = {}) {
  const state = { live, host, working: 0, answers: true, calls: [] as string[], said: '' };
  const holder: HolderControl = {
    welcome: { protocol: 1, build: 'b', pid: 1 },
    list: async () => Array.from({ length: state.live }, () => ({ exitedAt: null })) as unknown as Awaited<ReturnType<HolderControl['list']>>,
    kill: async () => null,
    shutdown: async () => {
      if (state.live > 0) throw new Error('it holds a live session');
      state.calls.push('host ended');
      state.host = false;
    },
    close: () => {},
  };
  const call = <T>(name: string, value: T) => async () => { state.calls.push(name); return value; };
  const all: UninstallDeps = {
    home,
    installed: true,
    holder: async () => (state.host && state.answers ? holder : null),
    holderLocked: async () => state.host,
    stopSessions: async () => { state.calls.push('sessions ended'); state.live = 0; state.host = false; return 0; },
    working: () => state.working,
    autostartOn: async () => true,
    autostart: async (on) => { state.calls.push(`autostart ${on ? 'on' : 'off'}`); return 0; },
    quitTray: async () => { state.calls.push('tray quit'); return () => void state.calls.push('tray started'); },
    stopServer: call('server stopped', { ran: true }),
    startServer: call('server started', 0),
    removeHooks: () => void state.calls.push('hooks removed'),
    sleep: async () => {},
    out: (text) => void (state.said += text),
    err: (text) => void (state.said += text),
    ...deps,
  };

  return { state, run: (...args: string[]) => runUninstall(args, all), all };
}

const kept = () => expect([existsSync(inFolder('server.js')), existsSync(inFolder('holder'))]).toEqual([true, true]);

describe('server.js uninstall', () => {
  it('stops what could start a session before it ends the terminal host, then removes the program and keeps the data', async () => {
    const { state, run } = setup();

    expect(await run()).toBe(0);
    expect(state.calls).toEqual(['autostart off', 'tray quit', 'server stopped', 'host ended', 'hooks removed']);
    expect(['server.js', 'hook.mjs', 'holder'].map((name) => existsSync(inFolder(name)))).toEqual([false, false, false]);
    expect(['volant.db', 'settings.json', 'server.log'].map((name) => existsSync(inFolder(name)))).toEqual([true, true, true]);
  });

  it('goes on when no terminal host runs', async () => {
    expect(await setup({ host: false }).run()).toBe(0);
  });

  it('touches nothing while sessions are open, or while the terminal host does not answer', async () => {
    const open = setup({ live: 2 });

    expect(await open.run()).toBe(3);
    expect(open.state.said).toContain('2 open sessions run.');

    const silent = setup();

    silent.state.answers = false;
    expect(await silent.run()).toBe(3);
    expect(silent.state.said).toContain('does not answer');
    expect([open.state.calls, silent.state.calls]).toEqual([[], []]);
    kept();
  });

  it('starts everything again when a session started meanwhile', async () => {
    const late = setup();

    late.all.stopServer = async () => { late.state.live = 1; return { ran: true }; };
    expect(await late.run()).toBe(3);
    expect(late.state.calls).toEqual(['autostart off', 'tray quit', 'server started', 'autostart on', 'tray started']);
    expect(late.state.said).toContain('1 open session runs.');
    kept();
  });

  it('starts everything again when the server does not stop', async () => {
    const { state, run } = setup({ deps: { stopServer: async () => ({ error: 'The server did not stop.' }) } });

    expect(await run()).toBe(3);
    expect(state.calls).toEqual(['autostart off', 'tray quit', 'autostart on', 'tray started']);
    kept();
  });

  it('leaves a turn outside the terminal host running, whatever the arguments, also one that started meanwhile', async () => {
    for (const args of [[], ['--yes']]) {
      // Also with the server stopped, which leaves Codex's daemon and its turn running.
      const codex = setup({ host: false, deps: { stopServer: async () => ({ ran: false }) } });

      codex.state.working = 1;
      expect(await codex.run(...args)).toBe(3);
      expect(codex.state.said).toContain('1 session outside the terminal host, such as in Codex, is recorded as active');
      expect(codex.state.calls).not.toContain('autostart off');
    }

    const late = setup();

    late.all.stopServer = async () => { late.state.working = 1; return { ran: true }; };
    expect(await late.run()).toBe(3);
    expect(late.state.calls).toEqual(['autostart off', 'tray quit', 'server started', 'autostart on', 'tray started']);
  });

  it('ends open sessions with --yes', async () => {
    const { state, run } = setup({ live: 1 });

    expect(await run('--yes')).toBe(0);
    expect(state.calls[0]).toBe('sessions ended');
    expect(existsSync(inFolder('server.js'))).toBe(false);
  });

  it('refuses another argument, and a folder with no server', async () => {
    expect(await setup().run('--now')).toBe(1);
    expect(await setup({ deps: { installed: false } }).run()).toBe(1);
    kept();
  });
});
