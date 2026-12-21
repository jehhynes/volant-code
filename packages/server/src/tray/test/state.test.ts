import { describe, expect, it } from 'vitest';
import { trayView } from '../state.js';
import type { HolderState, MenuItem, ServerState, Services } from '../state.js';

const RUNNING: ServerState = { kind: 'running', version: '0.9.0', build: '4f2a91c0aa11bb22', installed: '4f2a91c0aa11bb22' };
const HOLDER: HolderState = { kind: 'running', build: '9be21d0011223344', older: false };
const view = (server: ServerState, holder: HolderState = HOLDER, autostart = true) => trayView({ server, holder, autostart } satisfies Services);

/** A menu as lines: a status line as its text, an action as `[id] label`, a check mark as `✓`, a separator as `---`. */
const lines = (menu: MenuItem[]): string[] =>
  menu.map((item) => ('separator' in item ? '---' : 'id' in item ? `[${item.id}] ${item.checked === true ? '✓ ' : ''}${item.label}` : item.label));

/** The foot every menu ends with, less the logs a fault offers beside its service. */
const foot = (logs: string[] = ['[server-log] Open server log', '[holder-log] Open terminal host log']) => ['[autostart] ✓ Start automatically', '[settings] Open settings', ...logs, '[folder] Open Volant Code folder', '---', '[quit] Quit tray'];

describe('trayView', () => {
  it('shows a running server with its actions, the terminal host as status only, and the setup items, with Open Volant Code the default', () => {
    const shown = view(RUNNING);

    expect(shown.icon).toBe('running');
    expect(shown.tip).toBe('Volant Code: server running · terminal host running');
    expect(lines(shown.menu)).toEqual([
      '[open] Open Volant Code',
      '[sign-in] Sign in a browser on this computer',
      '---',
      'Server: running · 0.9.0 build 4f2a91c',
      '[restart] Restart server',
      '[stop] Stop server',
      '---',
      'Terminal host: running · build 9be21d0',
      '---',
      ...foot(),
    ]);
    expect(shown.menu[0]).toMatchObject({ id: 'open', default: true });
    expect(shown.menu.filter((item) => 'enabled' in item).every((item) => 'enabled' in item && item.enabled === false)).toBe(true);
  });

  it('names both builds while an update waits, and an older terminal host build, with the update icon', () => {
    const server = view({ ...RUNNING, installed: '7c03be1999999999' });

    expect(server.icon).toBe('update');
    expect(server.tip).toBe('Volant Code: server older build · terminal host running');
    expect(lines(server.menu).slice(3, 6)).toEqual(['Server: running · build 4f2a91c, 7c03be1 installed', '[restart] Restart server', '[stop] Stop server']);

    const holder = view(RUNNING, { ...HOLDER, older: true });

    expect(holder.icon).toBe('update');
    expect(holder.tip).toBe('Volant Code: server running · terminal host older build');
    expect(lines(holder.menu)[7]).toBe('Terminal host: running · older build 9be21d0');
  });

  it('shows Starting with no action and no sign-in', () => {
    const shown = view({ kind: 'starting' });

    expect(shown.icon).toBe('starting');
    expect(lines(shown.menu)).toEqual(['[open] Open Volant Code', '---', 'Server: starting…', '---', 'Terminal host: running · build 9be21d0', '---', ...foot()]);
  });

  it('shows Stopped with the time and Start server, on the gray icon', () => {
    const at = new Date(2026, 11, 14, 12, 10).getTime();
    const shown = view({ kind: 'stopped', at });

    expect(shown.icon).toBe('stopped');
    expect(lines(shown.menu).slice(2, 4)).toEqual(['Server: stopped at 12:10', '[start] Start server']);
    expect(lines(shown.menu).slice(7)).toEqual(foot());
  });

  it('offers Start server and the server log under Not running, and leaves the log out of the foot', () => {
    const shown = view({ kind: 'not-running' }, { kind: 'not-running', logged: true }, false);

    expect(shown.icon).toBe('error');
    expect(shown.tip).toBe('Volant Code: server not running · terminal host not running');
    expect(lines(shown.menu)).toEqual([
      '[open] Open Volant Code',
      '---',
      'Server: not running',
      '[start] Start server',
      '[server-log] Open server log',
      '---',
      'Terminal host: not running (starts with the first session)',
      '---',
      '[autostart] Start automatically',
      '[settings] Open settings',
      '[holder-log] Open terminal host log',
      '[folder] Open Volant Code folder',
      '---',
      '[quit] Quit tray',
    ]);
  });

  it('leaves out the terminal host log until a terminal host has written one', () => {
    expect(lines(view(RUNNING, { kind: 'not-running', logged: false }).menu).slice(9)).toEqual(foot(['[server-log] Open server log']));
  });

  it('shows why the server did not start, with Open settings.json only when the reason names it', () => {
    const settings = view({ kind: 'did-not-start', reason: 'C:\\Users\\me\\.volant\\settings.json is not valid JSON', settings: true });

    expect(settings.icon).toBe('error');
    expect(lines(settings.menu).slice(2, 7)).toEqual(['Server: did not start', 'C:\\Users\\me\\.volant\\settings.json is not valid JSON', '[start] Start server', '[settings-file] Open settings.json', '[server-log] Open server log']);
    expect(lines(settings.menu).slice(10)).toEqual(foot(['[holder-log] Open terminal host log']));

    const other = view({ kind: 'did-not-start', reason: 'the store is locked', settings: false });

    expect(lines(other.menu).slice(2, 6)).toEqual(['Server: did not start', 'the store is locked', '[start] Start server', '[server-log] Open server log']);
  });

  it('offers to end a server that does not answer, naming its pid when known', () => {
    const shown = view({ kind: 'not-answering', pid: 18244 });

    expect(shown.icon).toBe('error');
    expect(shown.tip).toBe('Volant Code: server not answering · terminal host running');
    expect(lines(shown.menu).slice(2, 5)).toEqual(['Server: not answering (pid 18244)', '[end-server] End server process and start again', '[server-log] Open server log']);
    expect(lines(view({ kind: 'not-answering', pid: null }).menu)[2]).toBe('Server: not answering');
  });

  it('offers End terminal host… and its log only while the terminal host does not answer, with the error icon over a running server', () => {
    const shown = view(RUNNING, { kind: 'not-answering', pid: 9120 });

    expect(shown.icon).toBe('error');
    expect(lines(shown.menu).slice(7, 10)).toEqual(['Terminal host: not answering (pid 9120)', '[end-holder] End terminal host…', '[holder-log] Open terminal host log']);
    expect(lines(shown.menu).slice(11)).toEqual(foot(['[server-log] Open server log']));
    expect(lines(view(RUNNING).menu).some((line) => line.includes('end-holder'))).toBe(false);
  });

  it('lets the worse state win the icon: error, then starting, stopped, update waiting and running', () => {
    const older: HolderState = { ...HOLDER, older: true };
    const hung: HolderState = { kind: 'not-answering', pid: 1 };

    expect(view({ kind: 'starting' }, hung).icon).toBe('error');
    expect(view({ kind: 'stopped', at: 0 }, hung).icon).toBe('error');
    expect(view({ kind: 'starting' }, older).icon).toBe('starting');
    expect(view({ kind: 'stopped', at: 0 }, older).icon).toBe('stopped');
    expect(view({ ...RUNNING, installed: null }).icon).toBe('running');
  });

  it("keeps every tooltip within NotifyIcon's 63 characters", () => {
    const servers: ServerState[] = [RUNNING, { ...RUNNING, installed: 'x' }, { kind: 'starting' }, { kind: 'stopped', at: 0 }, { kind: 'not-running' }, { kind: 'did-not-start', reason: 'r', settings: false }, { kind: 'not-answering', pid: 1 }];
    const holders: HolderState[] = [HOLDER, { ...HOLDER, older: true }, { kind: 'not-running', logged: true }, { kind: 'not-running', logged: false }, { kind: 'not-answering', pid: 1 }];

    for (const server of servers) {
      for (const holder of holders) {
        expect(view(server, holder).tip.length).toBeLessThanOrEqual(63);
      }
    }
  });
});
