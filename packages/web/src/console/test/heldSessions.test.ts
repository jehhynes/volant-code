import { expectWorking } from '../../test/working.js';
import { rendered } from '../../test/rendered.js';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { h, render } from 'preact';
import { heldSessions, nestHeldRows, parseIdleSeconds, parseMemoryBytes, ServerHead, ServerNav, ServerPane, sortHeldRows } from '../heldSessions.js';
import type { HeldEnvironments, HeldRow, PluginServerPage } from '../heldSessions.js';
import type { Post } from '../../connection/call.js';
import type { EnvironmentChoice } from '../../connection/dialogEnvironment.js';
import { Store } from '../../shell/store.js';
import { posts, answers, root, start, flush, click, review, hello, header, orphans, listGroup, listRow } from '../../list/test/listHeaderFixtures.js';
import { scope } from '../../test/pageFixtures.js';

const DESK: EnvironmentChoice = { address: 'https://desk.test', name: 'desk', icon: 'monitor', local: true, reached: true };
const LAPTOP: EnvironmentChoice = { address: 'https://laptop.test', name: 'laptop', icon: 'laptop', local: false, reached: true };
const BUILD: EnvironmentChoice = { address: 'https://build.test', name: 'build', icon: 'server', local: false, reached: true };

/** One environment, the desk, answering every command with `answer`. */
const onDesk = (answer: Post): HeldEnvironments => ({ choices: () => [DESK], postAt: () => answer });

describe('Server sorting helpers', () => {
  it("moves each child session's row under its parent's, whatever the sort, and keeps a child whose parent is not listed", () => {
    const base: HeldRow = { session: 's1', item: 'gh 1', workItemId: 1, nativeSessionId: 'n1', cwd: 'D:/a', state: 'idle', idle: '0m', memory: '10 MB', clients: 0, orphan: false, exited: false, environment: DESK };
    const rows: HeldRow[] = [
      { ...base, session: 'c1', parent: { id: 's1', name: 'session s1' } },
      { ...base, session: 's2' },
      { ...base, session: 's1' },
      { ...base, session: 'c9', parent: { id: 'gone', name: 'session gone' } },
    ];

    expect(nestHeldRows(rows).map((row) => row.session)).toEqual(['s2', 's1', 'c1', 'c9']);
    // The same session IDs on another environment nest under their own environment's parent; a child whose parent only another lists stays.
    const laptop: HeldRow[] = [{ ...base, session: 'c1', parent: { id: 's1', name: 'session s1' }, environment: LAPTOP }, { ...base, session: 's1', environment: LAPTOP }, { ...base, session: 'c2', parent: { id: 's2', name: 'session s2' }, environment: LAPTOP }];

    expect(nestHeldRows([...rows, ...laptop]).map((row) => `${row.environment.name} ${row.session}`)).toEqual(['desk s2', 'desk s1', 'desk c1', 'desk c9', 'laptop s1', 'laptop c1', 'laptop c2']);
  });

  it('parses memory sizes in B, KB, MB, GB, TB and returns -1 for missing values', () => {
    expect(parseMemoryBytes('-')).toBe(-1);
    expect(parseMemoryBytes('')).toBe(-1);
    expect(parseMemoryBytes('512 B')).toBe(512);
    expect(parseMemoryBytes('10 KB')).toBe(10 * 1024);
    expect(parseMemoryBytes('128 MB')).toBe(128 * 1024 * 1024);
    expect(parseMemoryBytes('1.5 GB')).toBe(1.5 * 1024 ** 3);
    expect(parseMemoryBytes('2 TB')).toBe(2 * 1024 ** 4);
  });

  it('parses idle durations with s, m, h, d units and returns -1 for missing values', () => {
    expect(parseIdleSeconds('-')).toBe(-1);
    expect(parseIdleSeconds('')).toBe(-1);
    expect(parseIdleSeconds('0m')).toBe(0);
    expect(parseIdleSeconds('45s')).toBe(45);
    expect(parseIdleSeconds('2h 5m')).toBe(2 * 3600 + 5 * 60);
    expect(parseIdleSeconds('1d 3h 10m')).toBe(86400 + 3 * 3600 + 10 * 60);
  });

  it('sorts rows numerically for memory, idle, and clients, and case-insensitively for text columns', () => {
    const base: HeldRow = { session: 's1', item: 'gh 1', workItemId: 1, nativeSessionId: 'n1', cwd: 'D:/a', state: 'idle', idle: '0m', memory: '10 MB', clients: 0, orphan: false, exited: false, environment: DESK };
    const rows: HeldRow[] = [
      { ...base, session: 'a', memory: '1.5 GB', idle: '2h 5m', clients: 2 },
      { ...base, session: 'b', memory: '512 KB', idle: '30m', clients: 0 },
      { ...base, session: 'c', memory: '128 MB', idle: '1d 1h', clients: 1 },
      { ...base, session: 'd', memory: '-', idle: '-', clients: 3 },
    ];

    expect(sortHeldRows(rows, 'memory', 'asc').map((row) => row.session)).toEqual(['d', 'b', 'c', 'a']);
    expect(sortHeldRows(rows, 'memory', 'desc').map((row) => row.session)).toEqual(['a', 'c', 'b', 'd']);
    expect(sortHeldRows(rows, 'idle', 'asc').map((row) => row.session)).toEqual(['d', 'b', 'a', 'c']);
    expect(sortHeldRows(rows, 'idle', 'desc').map((row) => row.session)).toEqual(['c', 'a', 'b', 'd']);
    expect(sortHeldRows(rows, 'clients', 'asc').map((row) => row.session)).toEqual(['b', 'c', 'a', 'd']);
    expect(sortHeldRows(rows, 'clients', 'desc').map((row) => row.session)).toEqual(['d', 'a', 'c', 'b']);
    expect(sortHeldRows([{ ...rows[0]!, environment: LAPTOP }, rows[1]!, { ...rows[2]!, environment: BUILD }], 'environment', 'asc').map((row) => row.session)).toEqual(['c', 'b', 'a']);
  });
});

describe("Server's plugin pages", () => {
  it("lists a plugin's page after Server log, names it in the bar without a picker, draws it for the picked address, and shows Sessions once its plugin is gone", async () => {
    const reads: string[] = [];
    const ended = new AbortController();
    const held = heldSessions(new Store(), onDesk(async (name) => (reads.push(name), { status: 200, body: { held: [] } })), ended.signal);
    let plugins: PluginServerPage[] = [{ page: 'plugin:quotas', label: 'Subscriptions', draw: (address) => h('p', { 'data-quotas': address }, 'Quotas') }];
    const host = document.body.appendChild(document.createElement('div'));
    const draw = (): void => {
      void act(() => render(h('div', null, h(ServerNav, { held, plugins }), h(ServerHead, { held, plugins, pickers: { sessions: h('i', { 'data-picker': 'sessions' }), log: h('i', { 'data-picker': 'log' }) } }), h(ServerPane, { held, plugins, address: 'https://laptop.test', fetch: (() => {}) as never, onOpenWorkItem: () => {} })), host));
    };

    held.open();
    await flush();
    draw();
    expect([...host.querySelectorAll('.settings-nav-entry')].map((entry) => entry.getAttribute('data-page'))).toEqual(['sessions', 'log', 'plugin:quotas']);
    // Each of Server's own pages has its picker in its bar, before Sessions' Refresh.
    expect([...host.querySelectorAll('.settings-main-head > *')].map((one) => one.getAttribute('data-picker') ?? one.className)).toEqual(['icon settings-back', 'settings-title server-page-title', 'sessions', 'icon server-refresh']);
    act(() => host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="log"]')!.click());
    draw();
    expect(host.querySelector('[data-picker]')?.getAttribute('data-picker')).toBe('log');

    act(() => host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="plugin:quotas"]')!.click());
    draw();
    expect([host.querySelector('.settings-title')?.textContent, host.querySelector('[data-quotas]')?.getAttribute('data-quotas'), host.querySelector('[data-action="list-held-refresh"]'), host.querySelector('[data-picker]')]).toEqual(['Subscriptions', 'https://laptop.test', null, null]);

    // Still added: nothing changes. Gone: Sessions shows, its list read again, a phone's page drill kept.
    const before = reads.length;

    held.keep(['plugin:quotas']);
    expect([held.get().page, reads.length]).toEqual(['plugin:quotas', before]);
    plugins = [];
    held.keep([]);
    await flush();
    draw();
    expect(host.querySelector('.settings-nav-entry[data-page="plugin:quotas"]')).toBeNull();
    expect([held.get().page, held.get().drill, reads.length, host.querySelector('.settings-title')?.textContent]).toEqual(['sessions', 'page', before + 1, 'Sessions']);
    ended.abort();
    render(null, host);
    host.remove();
  });
});

describe('Sessions across environments', () => {
  const view = (session: string, extra: Record<string, unknown> = {}) => ({ session, item: `item ${session}`, workItemId: 1, nativeSessionId: `n-${session}`, cwd: 'D:/a', state: 'idle', idle: '0m', memory: '10 MB', clients: 0, orphan: false, exited: false, ...extra });
  /** Desk, laptop and build; each environment's answers wait for `release`, and `posts` records each command by environment. */
  const setup = () => {
    const choices: EnvironmentChoice[] = [DESK, LAPTOP, BUILD];
    const posts: Array<[string, string, unknown]> = [];
    const lists: Record<string, unknown[]> = { [DESK.address]: [view('s1')], [LAPTOP.address]: [view('s1'), view('c1', { parent: { id: 's1', name: 'session s1' } })], [BUILD.address]: [view('b1')] };
    const refusals: Record<string, string> = {};
    const waits: Array<() => void> = [];
    let holding = false;
    let stopRefusal: string | null = null;
    const reached = new Set(choices.map((one) => one.address));
    const postAt = (address: string): Post | null =>
      !reached.has(address) ? null : async (name, body) => {
        posts.push([address, name, body]);
        if (holding) await new Promise<void>((resolve) => waits.push(resolve));
        if (name.endsWith('held-stop')) return stopRefusal === null ? { status: 200, body: { stopped: (body as { id: string }).id } } : { status: 404, body: { error: stopRefusal } };

        return refusals[address] !== undefined ? { status: 500, body: { error: refusals[address] } } : { status: 200, body: { held: lists[address] } };
      };
    const ended = new AbortController();
    const held = heldSessions(new Store(), { choices: () => choices.map((one) => ({ ...one, reached: reached.has(one.address) })), postAt }, ended.signal);
    const host = document.body.appendChild(document.createElement('div'));
    const opened: Array<[number, string]> = [];
    const draw = (): void => {
      void act(() => render(h(ServerPane, { held, load: (address: string) => (address === BUILD.address ? null : h('p', { class: 'load-line' }, `load ${address}`)), fetch: (() => {}) as never, onOpenWorkItem: (id: number, address: string) => opened.push([id, address]) }), host));
    };
    const rows = () => [...host.querySelectorAll('.hs-row')].map((row) => `${row.querySelector('.hs-env [role="img"]')?.getAttribute('aria-label') ?? '-'} ${row.getAttribute('data-session')}`);
    /** Opens a row's More actions and chooses Stop. */
    const stopRow = (selector: string): void => {
      act(() => host.querySelector<HTMLButtonElement>(`${selector} [data-action="held-more"]`)!.click());
      act(() => host.querySelector<HTMLButtonElement>('.hs-row-menu [data-action="list-held-stop"]')!.click());
    };
    const end = (): void => {
      ended.abort();
      render(null, host);
      host.remove();
    };

    return { held, posts, lists, refusals, reached, draw, rows, stopRow, host, opened, end, hold: (on: boolean) => (holding = on), release: () => waits.splice(0).forEach((go) => go()), refuseStop: (why: string) => (stopRefusal = why) };
  };

  it("lists every shown environment's sessions with an Environment column and named load lines, and drops an unchecked one's", async () => {
    const { held, posts, refusals, draw, rows, host, opened, end } = setup();

    held.open('sessions');
    await flush();
    draw();
    expect(posts.map(([address]) => address)).toEqual([DESK.address, LAPTOP.address, BUILD.address]);
    // Laptop's child nests under laptop's own s1, not under desk's.
    expect(rows()).toEqual(['desk s1', 'laptop s1', 'laptop c1', 'build b1']);
    expect([...host.querySelectorAll('.hs-head [role="columnheader"]')].map((cell) => cell.getAttribute('aria-label')).slice(0, 2)).toEqual(['Work item', 'Environment']);
    // A load line per environment with one, each named; build has none, so no empty heading.
    expect([...host.querySelectorAll('.server-load')].map((one) => [one.querySelector('.hs-environment-name')?.textContent, one.querySelector('.load-line')?.textContent])).toEqual([['desk', `load ${DESK.address}`], ['laptop', `load ${LAPTOP.address}`]]);
    // Sorted by Environment, by its name.
    act(() => host.querySelector<HTMLButtonElement>('button.hs-sort[data-sort="environment"]')!.click());
    draw();
    expect(rows()).toEqual(['build b1', 'desk s1', 'laptop s1', 'laptop c1']);
    act(() => host.querySelector<HTMLButtonElement>(`.hs-row[data-environment="${LAPTOP.address}"] [data-action="task-manager-open-item"]`)!.click());
    expect(opened).toEqual([[1, LAPTOP.address]]);

    // Unchecking laptop drops its rows at once and reads the others again; one failing says so by name while the other's rows show.
    refusals[BUILD.address] = 'No holder.';
    posts.length = 0;
    held.toggleEnvironment(LAPTOP.address);
    draw();
    expect(rows()).toEqual([]);
    await flush();
    draw();
    expect([posts.map(([address]) => address), rows(), [...host.querySelectorAll('.dialog-error')].map((one) => one.textContent)]).toEqual([[DESK.address, BUILD.address], ['desk s1'], ['build: No holder.']]);
    delete refusals[BUILD.address];
    held.refresh();
    await flush();
    draw();
    expect([rows(), host.querySelector('.dialog-error')]).toEqual([['build b1', 'desk s1'], null]);

    // With one environment shown, no Environment column or load line names.
    held.toggleEnvironment(BUILD.address);
    await flush();
    draw();
    expect([held.shown().map((one) => one.name), rows(), host.querySelector('.server-load .hs-environment'), host.querySelector('.load-line')?.textContent]).toEqual([['desk'], ['- s1'], null, `load ${DESK.address}`]);
    // A sort by Environment lapses with its column.
    expect([host.querySelector('[data-action="held-sort"]')?.getAttribute('aria-label'), host.querySelector('[aria-sort]')]).toEqual(['Sort', null]);
    // The last one shown stays checked.
    held.toggleEnvironment(DESK.address);
    expect(held.shown().map((one) => one.name)).toEqual(['desk']);
    // Kept as a phone goes back to the navigation, and as Server closes and opens again.
    held.show('sessions');
    held.back();
    held.close();
    held.open();
    expect(held.shown().map((one) => one.name)).toEqual(['desk']);
    end();
  });

  it("marks a child session's work item with the child mark, naming its parent, in its row and in its Stop question", async () => {
    const { held, draw, stopRow, host, end } = setup();

    held.open('sessions');
    await flush();
    draw();
    const child = `.hs-row[data-environment="${LAPTOP.address}"][data-session="c1"]`;
    const mark = host.querySelector(`${child} .hs-item-icon`)!;

    expect([mark.className, mark.getAttribute('role'), mark.getAttribute('aria-label')]).toEqual(['codicon codicon-child-session child-mark hs-item-icon', 'img', 'Child of session s1']);
    expect(host.querySelector(`.hs-row[data-environment="${LAPTOP.address}"][data-session="s1"] .hs-item-icon`)!.className).toBe('codicon codicon-briefcase hs-item-icon');
    stopRow(child);
    draw();
    const asked = host.querySelector('.hs-stop-item > .hs-item-icon')!;

    expect([asked.className, asked.getAttribute('aria-hidden')]).toEqual(['codicon codicon-child-session child-mark hs-item-icon', 'true']);
    end();
  });

  it("stops a session through its own environment alone, naming it, and says when that environment is no longer reached", async () => {
    const { held, posts, reached, draw, stopRow, host, end } = setup();

    held.open('sessions');
    await flush();
    draw();
    stopRow(`.hs-row[data-environment="${LAPTOP.address}"][data-session="s1"]`);
    draw();
    expect([host.querySelector('.hs-stop-dialog .dialog-title')?.textContent, host.querySelector('.hs-stop-what')?.textContent]).toEqual(['Stop this session?', 'item s1laptops1']);
    posts.length = 0;
    await held.stop();
    expect(posts.filter(([, name]) => name.endsWith('held-stop'))).toEqual([[LAPTOP.address, expect.stringContaining('held-stop'), { id: 's1' }]]);

    // Laptop gone before the confirmation: nothing goes to another environment.
    draw();
    stopRow(`.hs-row[data-environment="${LAPTOP.address}"][data-session="s1"]`);
    reached.delete(LAPTOP.address);
    posts.length = 0;
    await held.stop();
    draw();
    expect([posts.filter(([, name]) => name.endsWith('held-stop')), held.get().error]).toEqual([[], 'laptop is not reachable now.']);
    end();
  });

  it("keeps a Stop's outcome when the environments shown change while it waits, naming the environment that refused", async () => {
    const { held, reached, draw, stopRow, host, hold, release, refuseStop, end } = setup();

    held.open('sessions');
    await flush();
    draw();
    stopRow(`.hs-row[data-environment="${LAPTOP.address}"][data-session="s1"]`);
    refuseStop('No open session s1.');
    hold(true);
    const stopped = held.stop();

    await flush();
    // Build goes away while laptop's answer waits.
    reached.delete(BUILD.address);
    held.reconcile();
    expect(held.get().busy).toBe(true);
    // Stop is on its way: its question no longer cancels.
    draw();
    act(() => host.querySelector<HTMLButtonElement>('[data-action="list-held-cancel"]')!.click());
    expect(held.get().stopping?.session).toBe('s1');
    hold(false);
    release();
    await stopped;
    await flush();
    draw();
    expect([held.get().busy, held.get().error, host.querySelector('.dialog-error')?.textContent]).toEqual([false, 'laptop: No open session s1.', 'laptop: No open session s1.']);
    end();
  });

  it('names the environment of a Stop that answers after Sessions came to show another', async () => {
    const { held, reached, draw, stopRow, hold, release, refuseStop, end } = setup();

    held.open('sessions', LAPTOP.address);
    await flush();
    draw();
    stopRow('.hs-row[data-session="s1"]');
    refuseStop('No open session s1.');
    hold(true);
    const stopped = held.stop();

    await flush();
    // Laptop goes away: Sessions falls back to desk and build while laptop's answer waits.
    reached.delete(LAPTOP.address);
    held.reconcile();
    hold(false);
    release();
    await stopped;
    expect(held.get().error).toBe('laptop: No open session s1.');
    end();
  });

  it("marks each state, moves through More actions with the arrow keys, and on a phone shows it and Stop's question as sheets in the page's host", async () => {
    const { held, lists, draw, host, end } = setup();

    lists[DESK.address] = [view('r', { state: 'running' }), view('l', { state: 'live' }), view('w', { state: 'waiting' }), view('i', { state: 'idle' }), view('st', { state: 'starting' }), view('e', { state: 'ended' }), view('x', { state: 'exited', exited: true }), view('o', { state: 'other' })];
    held.open('sessions', DESK.address);
    await flush();
    draw();
    expect([...host.querySelectorAll('.hs-row')].map((row) => [row.querySelector('.hs-state')?.textContent, row.querySelector('.hs-dot')?.className.replace('hs-dot ', '') ?? 'spinner', row.classList.contains('exited')])).toEqual([
      ['running', 'on', false],
      ['live', 'on', false],
      ['waiting', 'idle', false],
      ['idle', 'idle', false],
      ['starting', 'spinner', false],
      ['ended', 'off', false],
      ['exited', 'off', true],
      ['other', 'idle', false],
    ]);

    // The menu's arrow keys reach each Copy, then Stop.
    act(() => host.querySelector<HTMLButtonElement>('.hs-row[data-session="r"] [data-action="held-more"]')!.click());
    const menu = host.querySelector<HTMLElement>('.hs-row-menu')!;
    const order: string[] = [];

    for (let step = 0; step < 4; step++) {
      act(() => void (document.activeElement ?? menu).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
      order.push(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '');
    }
    expect([menu.getAttribute('role'), order]).toEqual(['menu', ['Copy Folder D:/a', 'Copy Volant Code ID r', 'Copy Agent ID n-r', 'Stop']]);
    end();

    // A phone: More actions is a sheet in the page's host, with plain buttons; Stop closes it and asks in a sheet of its own.
    const phone = setup();
    const sheet = document.body.appendChild(document.createElement('div'));
    const sync = vi.fn();
    const drawPhone = (): void => void act(() => render(h(ServerPane, { held: phone.held, phone: true, sheet: { host: sheet, sync }, fetch: (() => {}) as never, onOpenWorkItem: () => {} }), phone.host));

    phone.held.open('sessions', DESK.address);
    await flush();
    drawPhone();
    act(() => phone.host.querySelector<HTMLButtonElement>('[data-action="held-more"]')!.click());
    drawPhone();
    expect([sheet.querySelector('.hs-more-sheet .dialog-title')?.textContent, sheet.querySelector('.dialog-subtitle')?.textContent, sheet.querySelector('[data-action="held-copy"]')?.getAttribute('role') ?? null, sheet.querySelectorAll('[data-action="held-copy"]').length, sync.mock.calls.length > 0]).toEqual(['More actions', 'item s1', null, 3, true]);
    act(() => sheet.querySelector<HTMLButtonElement>('[data-action="list-held-stop"]')!.click());
    drawPhone();
    expect([sheet.querySelector('.hs-more-sheet'), sheet.querySelectorAll('.dialog').length, document.activeElement?.getAttribute('data-action')]).toEqual([null, 1, 'list-held-cancel']);
    act(() => sheet.querySelector<HTMLButtonElement>('[data-action="list-held-cancel"]')!.click());
    drawPhone();
    expect([sheet.querySelector('.dialog'), document.activeElement?.getAttribute('data-action')]).toEqual([null, 'held-more']);
    phone.end();
    sheet.remove();
  });

  it("passes over a child's parent and an agent ID with nothing to copy on its way to Stop, and drops a phone's sheet whose row went", async () => {
    const { held, lists, draw, host, end } = setup();

    lists[LAPTOP.address] = [view('s1'), view('c1', { parent: { id: 's1', name: 'session s1' }, nativeSessionId: '-' })];
    held.open('sessions', LAPTOP.address);
    await flush();
    draw();
    act(() => host.querySelector<HTMLButtonElement>('.hs-row[data-session="c1"] [data-action="held-more"]')!.click());
    const menu = host.querySelector<HTMLElement>('.hs-row-menu')!;
    const order: string[] = [];

    for (let step = 0; step < 3; step++) {
      act(() => void (document.activeElement ?? menu).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
      order.push(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '');
    }
    expect(order).toEqual(['Copy Folder D:/a', 'Copy Volant Code ID c1', 'Stop']);
    expect([...menu.querySelectorAll('[role="menuitem"]:disabled')].map((one) => one.textContent)).toEqual(['Agent ID: -', 'Terminals: 0', 'Parent: session s1']);
    end();

    // A phone's More actions goes with its row and stays gone once the row is back.
    const phone = setup();
    const sheet = document.body.appendChild(document.createElement('div'));
    const drawPhone = (): void => void act(() => render(h(ServerPane, { held: phone.held, phone: true, sheet: { host: sheet, sync: () => {} }, fetch: (() => {}) as never, onOpenWorkItem: () => {} }), phone.host));

    phone.held.open('sessions', DESK.address);
    await flush();
    drawPhone();
    act(() => phone.host.querySelector<HTMLButtonElement>('[data-action="held-more"]')!.click());
    drawPhone();
    expect(sheet.querySelector('.hs-more-sheet [data-action="list-held-stop"]')?.getAttribute('role')).toBeNull();
    phone.refusals[DESK.address] = 'No holder.';
    phone.held.refresh();
    await flush();
    drawPhone();
    drawPhone();
    expect(sheet.querySelector('.hs-more-sheet')).toBeNull();
    delete phone.refusals[DESK.address];
    phone.held.refresh();
    await flush();
    drawPhone();
    expect([phone.host.querySelectorAll('.hs-row').length, sheet.querySelector('.hs-more-sheet')]).toEqual([1, null]);
    // Nor once Sessions reads anew, as when another environment goes, which drops the rows while it reads.
    act(() => phone.host.querySelector<HTMLButtonElement>('[data-action="held-more"]')!.click());
    drawPhone();
    expect(sheet.querySelector('.hs-more-sheet')).not.toBeNull();
    phone.reached.delete(LAPTOP.address);
    phone.held.toggleEnvironment(BUILD.address);
    drawPhone();
    drawPhone();
    expect([phone.held.get().rows, sheet.querySelector('.hs-more-sheet')]).toEqual([null, null]);
    await flush();
    drawPhone();
    expect([phone.host.querySelectorAll('.hs-row').length > 0, sheet.querySelector('.hs-more-sheet')]).toEqual([true, null]);
    phone.end();
    sheet.remove();
  });

  it('claims no open sessions while a read failed', async () => {
    const { held, refusals, lists, draw, host, end } = setup();

    lists[DESK.address] = [];
    lists[BUILD.address] = [];
    refusals[LAPTOP.address] = 'No holder.';
    held.open('sessions');
    await flush();
    draw();
    expect([host.querySelector('.task-manager-empty'), host.querySelector('.dialog-error')?.textContent]).toEqual([null, 'laptop: No holder.']);
    delete refusals[LAPTOP.address];
    lists[LAPTOP.address] = [];
    held.refresh();
    await flush();
    draw();
    expect(host.querySelector('.task-manager-empty')?.textContent).toBe('No open sessions.');
    end();
  });

  it('falls back to every reached environment when none checked is reached, toggles from what it shows, and ignores a read the toggle overtook', async () => {
    const { held, posts, reached, draw, rows, hold, release, end } = setup();

    // Laptop alone, as a load card row opens it, reads laptop alone.
    held.open('sessions', LAPTOP.address);
    await flush();
    expect(posts.map(([address]) => address)).toEqual([LAPTOP.address]);

    // Laptop gone: desk and build show; unchecking desk leaves build, not laptop's choice.
    reached.delete(LAPTOP.address);
    held.reconcile();
    await flush();
    expect(held.shown().map((one) => one.name)).toEqual(['desk', 'build']);
    held.toggleEnvironment(DESK.address);
    await flush();
    expect(held.shown().map((one) => one.name)).toEqual(['build']);
    reached.add(LAPTOP.address);
    held.reconcile();
    expect(held.shown().map((one) => one.name)).toEqual(['build']);

    // A read on its way when desk is checked again answers nothing of the set before.
    hold(true);
    held.toggleEnvironment(LAPTOP.address);
    held.toggleEnvironment(BUILD.address);
    hold(false);
    release();
    await flush();
    release();
    await flush();
    draw();
    expect(rows()).toEqual(['- s1', '- c1']);
    end();
  });
});

describe('heldSessions (Server)', () => {
  /** Opens a row's More actions and chooses Stop. */
  const askStop = async (session: string): Promise<void> => {
    await click(`.hs-row[data-session="${session}"] [data-action="held-more"]`);
    await click('.hs-row-menu [data-action="list-held-stop"]');
  };

  it('lists held sessions in the Server table from the icon strip and Review, confirms Stop, refreshes, and shows server refusals verbatim', async () => {
    const { page, source } = start(false);
    const orphan = { session: 'orphan', item: 'No work item', workItemId: null, nativeSessionId: '-', cwd: 'D:/scratch/<folder>', state: 'live', idle: '2h 5m', memory: '128 MB', clients: 0, orphan: true, exited: false };
    const owned = { ...orphan, session: 'owned', item: 'gh 8 · Fix login', workItemId: 8, nativeSessionId: 'native-8', state: 'idle', clients: 2, orphan: false };
    let list!: () => void;

    answers['/held-list'] = { status: 200, body: { held: [orphan, owned, { ...owned, session: 'exited', state: 'exited', exited: true }] }, wait: new Promise<void>((resolve) => (list = resolve)) };
    await hello(source, { header: header({ notices: [orphans] }) });
    await click('[data-action="icon-strip-task-manager"]');
    // The list's column holds Server's title over its navigation, in the work items' place; no Back: the bottom bar's Work leads back.
    expect(root.querySelector('.side-head .settings-title')?.textContent).toBe('Server');
    expect(root.querySelector('.side-head .codicon-arrow-left')).toBeNull();
    expect(root.querySelector('.side .row')).toBeNull();
    expect([...root.querySelectorAll('.side nav[aria-label="Server pages"] .settings-nav-entry')].map((entry) => [entry.textContent, entry.getAttribute('aria-current')])).toEqual([['Sessions', 'page'], ['Server log', null]]);
    // The page's bar names it, with Refresh an icon button at its end, not a button above the table.
    expect(root.querySelector('.main .settings-main-head .settings-title')?.textContent).toBe('Sessions');
    expect(root.querySelector('.settings-main-head > button.icon[data-action="list-held-refresh"]:last-child .codicon-refresh')).not.toBeNull();
    expect(root.querySelector('.task-manager [data-action="list-held-refresh"]')).toBeNull();
    expect(root.querySelector('.task-manager')?.textContent).toContain('Loading…');
    list();
    await flush();
    expect(root.querySelectorAll('.hs-row')).toHaveLength(3);
    expect([...root.querySelectorAll('.hs-head [role="columnheader"]')].map((cell) => cell.textContent?.trim())).toEqual(['Work item', 'State', 'Memory', 'Idle', 'Terminals', 'Folder', 'ID', 'Agent ID', 'Actions']);
    // Opened heaviest first; cells in the headers' order, each measure with its caption, which the table keeps for screen readers alone.
    expect([...root.querySelectorAll('.hs-row')].map((row) => row.getAttribute('data-session'))).toEqual(['orphan', 'owned', 'exited']);
    expect([...root.querySelectorAll('.hs-row')[0]!.querySelectorAll('[role="cell"]')].slice(0, 8).map((cell) => cell.textContent)).toEqual(['No work item', 'live', '128 MBMemory', '2h 5mIdle', '0Terminals', 'D:/scratch/<folder>', 'orphan', '-']);
    expect(root.querySelector('.hs-row[data-session="owned"] [data-action="task-manager-open-item"]')?.textContent).toBe('gh 8 · Fix login');
    // A row's work item link leads with the work item's briefcase; its name stays the work item's.
    expect(root.querySelector('.hs-row[data-session="owned"] [data-action="task-manager-open-item"] > .codicon')?.className).toBe('codicon codicon-briefcase hs-item-icon');
    expect(root.querySelector('.hs-row[data-session="owned"] .hs-item')?.getAttribute('data-tip')).toBe('gh 8 · Fix login');
    // Stop is in each row's More actions, after the folder and IDs, each with Copy; an exited session's is disabled.
    expect(root.querySelector('.hs-row [data-action="list-held-stop"]')).toBeNull();
    await click('.hs-row[data-session="exited"] [data-action="held-more"]');
    expect([...root.querySelectorAll('.hs-row-menu .hs-fact')].map((one) => [one.querySelector('.hs-fact-label')?.textContent, one.querySelector('.hs-fact-value')?.textContent, one.querySelector('[data-action="held-copy"]')?.getAttribute('aria-label') ?? null])).toEqual([
      ['Folder', 'D:/scratch/<folder>', 'Copy Folder D:/scratch/<folder>'],
      ['Volant Code ID', 'exited', 'Copy Volant Code ID exited'],
      ['Agent ID', 'native-8', 'Copy Agent ID native-8'],
      ['Terminals', '2', null],
    ]);
    expect(root.querySelector<HTMLButtonElement>('.hs-row-menu [data-action="list-held-stop"]')!.disabled).toBe(true);
    // Copy says so only once the browser took it.
    const writes: string[] = [];
    let refuse = false;

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => (refuse ? Promise.reject(new Error('denied')) : void writes.push(text)) } });
    await click('.hs-row-menu [data-copy="agent"]');
    await vi.waitFor(() => expect(root.querySelector('#toast .toast-default')?.textContent).toContain('Copied.'));
    expect(root.querySelector('#toast .toast-icon')?.className).toBe('codicon codicon-check toast-icon');
    expect([writes, root.querySelector('.hs-row-menu')]).toEqual([['native-8'], null]);
    refuse = true;
    await click('.hs-row[data-session="exited"] [data-action="held-more"]');
    await click('.hs-row-menu [data-copy="folder"]');
    await vi.waitFor(() => expect(root.querySelector('#toast')?.textContent).toContain('Could not copy "Folder".'));
    await click('.hs-row[data-session="exited"] [data-action="held-more"]');
    // An exited session has nothing to stop: its disabled Stop asks nothing.
    await click('.hs-row-menu [data-action="list-held-stop"]');
    expect(root.querySelector('.hs-stop-dialog')).toBeNull();
    await askStop('orphan');
    expect([root.querySelector('.hs-row-menu'), root.querySelector('.hs-stop-dialog .dialog-title')?.textContent, root.querySelector('.hs-stop-what')?.textContent, root.querySelector('.hs-stop-dialog .dialog-detail')?.textContent]).toEqual([null, 'Stop this session?', 'No work itemThis computerorphan', 'The session\'s process will end, and anything the session is doing will stop.']);
    expect(document.activeElement?.textContent).toBe('Cancel');
    // Escape cancels the Stop question, and ⋯ takes the focus back.
    act(() => void root.querySelector('.hs-stop-dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await rendered();
    expect([root.querySelector('.hs-stop-dialog'), document.activeElement?.closest('.hs-row')?.getAttribute('data-session'), document.activeElement?.getAttribute('data-action')]).toEqual([null, 'orphan', 'held-more']);
    expect(posts.some((post) => post.url.endsWith('/held-stop'))).toBe(false);
    await askStop('owned');
    expect(root.querySelector('.hs-stop-what')?.textContent).toBe('gh 8 · Fix loginThis computerowned');
    answers['/held-stop'] = { status: 404, body: { error: 'No open session owned.' } };
    await click('[data-action="list-held-confirm"]');
    await vi.waitFor(() => expect(root.querySelector('.dialog-error')?.textContent).toBe('No open session owned.'));
    await askStop('orphan');
    answers['/held-stop'] = { status: 200, body: { stopped: 'orphan' } };
    answers['/held-list'] = { status: 200, body: { held: [] } };
    await click('[data-action="list-held-confirm"]');
    await vi.waitFor(() => expect(root.querySelector('.task-manager')?.textContent).toContain('No open sessions.'));
    expect(posts.filter((post) => post.url.endsWith('/held-stop')).map((post) => post.body['id'])).toEqual(['owned', 'orphan']);
    await vi.waitFor(() => expect(root.querySelector('#toast')?.textContent).toContain('Stopped open session orphan.'));
    expect(root.querySelector('#toast .toast:last-child .toast-icon')?.className).toBe('codicon codicon-debug-stop toast-icon');
    await click('[data-action="bottom-bar-work"]');
    expect(root.querySelector('.task-manager')).toBeNull();
    await review();
    await flush();
    expect(root.querySelector('.task-manager')).not.toBeNull();
    page.close();
  });

  it('toggles from the icon strip with active state, hides #detail while open, and sorts table columns', async () => {
    window.innerWidth = 1600;
    const { page, source } = start();
    const rows = [
      { session: 's-big', item: 'gh 2 · Big', workItemId: 2, nativeSessionId: 'n2', cwd: 'D:/b', state: 'running', idle: '2h 5m', memory: '1.5 GB', clients: 2, orphan: false, exited: false },
      { session: 's-small', item: 'gh 1 · Small', workItemId: 1, nativeSessionId: 'n1', cwd: 'D:/a', state: 'idle', idle: '10m', memory: '64 MB', clients: 0, orphan: false, exited: false },
      { session: 's-none', item: 'No work item', workItemId: null, nativeSessionId: '-', cwd: 'D:/c', state: 'exited', idle: '-', memory: '-', clients: 1, orphan: true, exited: true },
    ];

    answers['/held-list'] = { status: 200, body: { held: rows } };
    await hello(source, {
      groups: [listGroup('progress', [listRow(1, { title: 'Small' }), listRow(2, { title: 'Big' })])],
      scope,
    });
    expect(root.classList.contains('wide')).toBe(true);

    const toggleButton = () => root.querySelector<HTMLButtonElement>('[data-action="icon-strip-task-manager"]')!;

    expect(toggleButton().getAttribute('aria-pressed')).toBe('false');
    expect(toggleButton().classList.contains('active')).toBe(false);

    await click('[data-action="icon-strip-task-manager"]');
    await flush();
    expect(toggleButton().getAttribute('aria-pressed')).toBe('true');
    expect(toggleButton().classList.contains('active')).toBe(true);
    expect(root.querySelector('.task-manager')).not.toBeNull();
    // Detail column and composer hide while Server is open.
    expect(root.classList.contains('wide')).toBe(false);
    expect(root.classList.contains('off-conversation')).toBe(true);

    // Opened heaviest first; a measure's first press sorts it highest first, the next lowest first.
    const rowOrder = () => [...root.querySelectorAll<HTMLElement>('.hs-row')].map((row) => row.dataset['session']);
    const sortOf = (key: string) => root.querySelector(`button.hs-sort[data-sort="${key}"]`)?.closest('[role="columnheader"]')?.getAttribute('aria-sort') ?? null;

    expect([sortOf('memory'), rowOrder()]).toEqual(['descending', ['s-big', 's-small', 's-none']]);
    await click('button.hs-sort[data-sort="memory"]');
    expect([sortOf('memory'), rowOrder()]).toEqual(['ascending', ['s-none', 's-small', 's-big']]);

    // Sort by Idle, highest first; text sorts from A.
    await click('button.hs-sort[data-sort="idle"]');
    expect([sortOf('idle'), sortOf('memory'), rowOrder()]).toEqual(['descending', null, ['s-big', 's-small', 's-none']]);
    await click('button.hs-sort[data-sort="item"]');
    expect([sortOf('item'), rowOrder()]).toEqual(['ascending', ['s-small', 's-big', 's-none']]);
    await click('button.hs-sort[data-sort="idle"]');

    // The Sort menu shares the headers' sort: it names the column and direction, checks its row, and a second press turns it round.
    expect(root.querySelector('[data-action="held-sort"]')?.getAttribute('aria-label')).toBe('Sort: Idle, descending');
    await click('[data-action="held-sort"]');
    expect([...root.querySelectorAll('.hs-sort-menu .menu-row')].filter((one) => one.getAttribute('aria-checked') === 'true').map((one) => one.getAttribute('data-sort'))).toEqual(['idle']);
    await click('.hs-sort-menu .menu-row[data-sort="idle"]');
    // Its radio rows leave it open, so a second press turns the order round.
    expect(root.querySelector('.hs-sort-menu .menu-row[data-sort="idle"]')?.getAttribute('aria-checked')).toBe('true');
    expect([root.querySelector('[data-action="held-sort"]')?.getAttribute('aria-label'), sortOf('idle'), rowOrder()]).toEqual(['Sort: Idle, ascending', 'ascending', ['s-none', 's-small', 's-big']]);

    // Clicking the icon strip button again closes Server and restores the detail column.
    await click('[data-action="icon-strip-task-manager"]');
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(toggleButton().getAttribute('aria-pressed')).toBe('false');
    expect(toggleButton().classList.contains('active')).toBe(false);
    expect(root.classList.contains('wide')).toBe(true);
    page.close();
  });

  it("opens a work item and closes Server from the table's work item link, and shows the work items from the strip's group button", async () => {
    const { page, source } = start();
    const rows = [
      { session: 's2', item: 'gh 2 · Second', workItemId: 2, nativeSessionId: 'n2', cwd: 'D:/w', state: 'running', idle: '1m', memory: '100 MB', clients: 1, orphan: false, exited: false },
    ];

    answers['/held-list'] = { status: 200, body: { held: rows } };
    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'First' }), listRow(2, { title: 'Second' })])] });

    // Open Server, then click work item 2 inside the table.
    await click('[data-action="icon-strip-task-manager"]');
    await flush();
    expect(root.querySelector('.task-manager')).not.toBeNull();
    await click('[data-action="task-manager-open-item"][data-work-item="2"]');
    await flush();
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(posts.some((post) => post.url.endsWith('/select') && post.body['workItemId'] === 2)).toBe(true);

    // Reopen Server: its navigation takes the list's column, so a group button closes it and shows the work items, as from Settings.
    await click('[data-action="icon-strip-task-manager"]');
    await flush();
    expect(root.querySelector('.side [data-work-item="1"]')).toBeNull();
    await click('.icon-strip [data-group="progress"]');
    await flush();
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(root.querySelector('.side [data-work-item="1"]')).not.toBeNull();
    page.close();
  });

  it('refreshes held state while open, preserves focus, and ignores answers after closing', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    const row = { session: 's', item: 'gh 8', workItemId: 8, nativeSessionId: 'native', cwd: 'D:/w', state: 'running', idle: '0m', memory: '-', clients: 1, orphan: false, exited: false };

    answers['/held-list'] = { status: 200, body: { held: [row] } };
    await hello(source);
    await click('[data-action="icon-strip-task-manager"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    const button = root.querySelector<HTMLElement>('[data-action="held-more"]')!;

    button.focus();
    await rendered();
    answers['/held-list'] = { status: 200, body: { held: [{ ...row, state: 'idle', clients: 0 }] } };
    await vi.advanceTimersByTimeAsync(5000);
    await rendered();
    expect(root.querySelector('.hs-row')?.textContent).toContain('idle');
    expect(document.activeElement).toBe(button);
    let refreshDone: () => void = () => {};

    answers['/held-list'] = { status: 200, body: { held: [row] }, wait: new Promise<void>((resolve) => (refreshDone = resolve)) };
    await vi.advanceTimersByTimeAsync(5000);
    await rendered();
    expect(document.activeElement).toBe(button);
    refreshDone();
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    await askStop('s');
    await vi.advanceTimersByTimeAsync(10000);
    await rendered();
    expect(root.querySelector('.hs-stop-dialog')).not.toBeNull();
    await click('[data-action="list-held-cancel"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    let release: () => void = () => {};

    answers['/held-list'] = { status: 200, body: { held: [] }, wait: new Promise<void>((resolve) => (release = resolve)) };
    await click('[data-action="list-held-refresh"]');
    await click('[data-action="icon-strip-task-manager"]');
    release();
    await vi.advanceTimersByTimeAsync(10000);
    await rendered();
    expect(root.querySelector('.task-manager')).toBeNull();
    page.close();
  });

  it('drops a list started before Stop and refreshes after that action', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    const row = { session: 's', item: 'No work item', workItemId: null, nativeSessionId: '-', cwd: 'D:/w', state: 'live', idle: '0m', memory: '-', clients: 0, orphan: true, exited: false };

    answers['/held-list'] = { status: 200, body: { held: [row] } };
    await hello(source, { header: header({ notices: [orphans] }) });
    await review();
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    let release: () => void = () => {};

    answers['/held-list'] = { status: 200, body: { held: [row] }, wait: new Promise<void>((resolve) => (release = resolve)) };
    await vi.advanceTimersByTimeAsync(5000);
    await rendered();
    await askStop('s');
    let stopped: () => void = () => {};

    answers['/held-stop'] = { status: 200, body: { stopped: 's' }, wait: new Promise<void>((resolve) => (stopped = resolve)) };
    await expectWorking(root, '[data-action="list-held-confirm"]');
    stopped();
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect([root.querySelector('#toast .toast-default')?.textContent, root.querySelector('.hs-stop-dialog')]).toEqual([expect.stringContaining('Stopped open session s.'), null]);
    answers['/held-list'] = { status: 200, body: { held: [] } };
    release();
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.querySelector('.hs-row')).toBeNull();
    expect(root.querySelector('.task-manager')?.textContent).toContain('No open sessions.');
    page.close();
  });

  it('recovers from a list refusal and ignores a closed sheet while a new one loads', async () => {
    const { page, source } = start();

    await hello(source, { header: header({ notices: [orphans] }) });
    answers['/held-list'] = { status: 500, body: { error: 'The holder did not answer.' } };
    await review();
    await flush();
    expect(root.querySelector('.dialog-error')?.textContent).toBe('The holder did not answer.');
    answers['/held-list'] = { status: 200, body: { held: [] } };
    await click('[data-action="list-held-refresh"]');
    await flush();
    expect(root.querySelector('.dialog-error')).toBeNull();
    let release: () => void = () => {};

    answers['/held-list'] = { status: 200, body: { held: [] }, wait: new Promise<void>((resolve) => (release = resolve)) };
    await click('[data-action="list-held-refresh"]');
    await click('[data-action="icon-strip-task-manager"]');
    answers['/held-list'] = { status: 403, body: { error: 'You can no longer use this device with remote access.' } };
    await review();
    await flush();
    expect(root.querySelector('.dialog-error')?.textContent).toBe('You can no longer use this device with remote access.');
    release();
    await flush();
    expect(root.querySelector('.dialog-error')?.textContent).toBe('You can no longer use this device with remote access.');
    page.close();
  });

  it('reads the list no more once the page closed, whatever answer was on its way', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    let release: () => void = () => {};

    answers['/held-list'] = { status: 200, body: { held: [] }, wait: new Promise<void>((resolve) => (release = resolve)) };
    await hello(source);
    await click('[data-action="icon-strip-task-manager"]');
    page.close();
    release();
    await vi.advanceTimersByTimeAsync(20000);
    await rendered();
    expect(posts.filter((post) => post.url.endsWith('/held-list'))).toHaveLength(1);
    expect(root.querySelector('.task-manager')).toBeNull();
  });

  it("focuses the page's entry when Server opens and restores focus to the icon strip button on close", async () => {
    window.innerWidth = 1440;
    const { page, source } = start();

    answers['/held-list'] = { status: 200, body: { held: [] } };
    await hello(source);
    await click('[data-action="icon-strip-task-manager"]');
    // As in Settings, the entry of the page shown takes the focus.
    expect(document.activeElement).toBe(root.querySelector('.side .settings-nav-entry[data-page="sessions"]'));
    // Refresh is an icon button with its name at the bar's end on every layout.
    expect(root.querySelector('.settings-main-head [data-action="list-held-refresh"]')?.getAttribute('aria-label')).toBe('Refresh');
    await flush();
    await click('[data-action="icon-strip-task-manager"]');
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('[data-action="icon-strip-task-manager"]'));
    page.close();
  });

  it('shows its navigation as a column while the list is unpinned, and a group button leaves Server for the list', async () => {
    localStorage.setItem('volant.listUnpinned', '1');
    window.innerWidth = 1024;
    history.replaceState(null, '', '#w=1');
    const { page, source } = start();

    answers['/held-list'] = { status: 200, body: { held: [] } };
    await hello(source, { groups: [listGroup('progress', [listRow(1)])], scope });
    // Open the unpinned drawer first.
    await click('.icon-strip [data-group="progress"]');
    expect(root.classList.contains('drawer-open')).toBe(true);

    // Server closes the drawer and shows its navigation in the list's column, as Settings does (settings.css).
    await click('[data-action="icon-strip-task-manager"]');
    await flush();
    expect(root.classList.contains('drawer-open')).toBe(false);
    expect(root.classList.contains('drawers')).toBe(true);
    expect(root.classList.contains('server-open')).toBe(true);
    expect(root.querySelector('.side nav[aria-label="Server pages"]')).not.toBeNull();

    // A group button closes Server and opens the drawer at its group over the work item.
    await click('.icon-strip [data-group="progress"]');
    await flush();
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(root.classList.contains('server-open')).toBe(false);
    expect(root.classList.contains('drawer-open')).toBe(true);
    page.close();
  });

  it("integrates Server with a phone's browser Back, the bottom bar's Work, and focus restoration", async () => {
    const originalWidth = window.innerWidth;

    window.innerWidth = 390;
    try {
      const { page, source } = start();

      answers['/held-list'] = { status: 200, body: { held: [] } };
      await hello(source, { groups: [listGroup('progress', [listRow(1)])] });
      expect(document.documentElement.classList.contains('phone')).toBe(true);
      expect(root.classList.contains('listing')).toBe(true);

      // Open Server from the phone bottom bar: pushes a history entry and shows Server's navigation as a list, as Settings does.
      await click('[data-action="bottom-bar-task-manager"]');
      await flush();
      expect(root.classList.contains('server-open')).toBe(true);
      expect(root.classList.contains('listing')).toBe(true);
      expect((history.state as Record<string, unknown> | null)?.['volantView']).toBe('task-manager');
      expect(document.activeElement).toBe(root.querySelector('.side .settings-nav-entry[data-page="sessions"]'));

      // An entry shows its page as a screen of its own, its bar's Back focused, and Refresh at the bar's end on Sessions.
      await click('.side .settings-nav-entry[data-page="log"]');
      expect(root.classList.contains('listing')).toBe(false);
      expect(root.querySelector('.main .settings-main-head .settings-title')?.textContent).toBe('Server log');
      expect(root.querySelector('[data-action="list-held-refresh"]')).toBeNull();
      expect(document.activeElement).toBe(root.querySelector('.settings-main-head .settings-back'));
      // The bar's Back returns to the navigation, keeping the page chosen and focusing its entry.
      await click('.settings-main-head .settings-back');
      expect(root.classList.contains('listing')).toBe(true);
      expect(root.querySelector('.side .settings-nav-entry[data-page="log"]')?.getAttribute('aria-current')).toBe('page');
      expect(document.activeElement).toBe(root.querySelector('.side .settings-nav-entry[data-page="log"]'));
      await click('.side .settings-nav-entry[data-page="sessions"]');
      expect(root.querySelector('.settings-main-head > [data-action="list-held-refresh"]:last-child')).not.toBeNull();

      // The browser's Back from a page shows the navigation and keeps Server's history entry.
      const toNav = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      history.back();
      await toNav;
      await rendered();
      expect(root.querySelector('.task-manager')).not.toBeNull();
      expect(root.classList.contains('listing')).toBe(true);
      expect((history.state as Record<string, unknown> | null)?.['volantView']).toBe('task-manager');
      expect(document.activeElement).toBe(root.querySelector('.side .settings-nav-entry[data-page="sessions"]'));

      // Browser/Android Back from the navigation closes Server and returns focus to More actions on the phone list.
      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      history.back();
      await popped;
      await rendered();
      expect(root.querySelector('.task-manager')).toBeNull();
      expect(root.classList.contains('server-open')).toBe(false);
      expect(root.classList.contains('listing')).toBe(true);
      expect(document.activeElement).toBe(root.querySelector('.side-head .more-actions'));

      // Reopen Server, then close it with the bottom bar's Work: pops the history entry.
      await click('[data-action="bottom-bar-task-manager"]');
      await flush();
      expect((history.state as Record<string, unknown> | null)?.['volantView']).toBe('task-manager');
      const poppedBack = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      await click('[data-action="bottom-bar-work"]');
      await poppedBack;
      await rendered();
      expect(root.querySelector('.task-manager')).toBeNull();
      expect((history.state as Record<string, unknown> | null)?.['volantView']).not.toBe('task-manager');
      expect(root.classList.contains('listing')).toBe(true);
      page.close();
    } finally {
      window.innerWidth = originalWidth;
    }
  });

  it('reads the list no more while a Stop waits to be confirmed, and Cancel takes the question away', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    const row = { session: 's', item: 'gh 8', workItemId: 8, nativeSessionId: 'native', cwd: 'D:/w', state: 'running', idle: '0m', memory: '-', clients: 1, orphan: false, exited: false };
    const reads = () => posts.filter((post) => post.url.endsWith('/held-list')).length;

    answers['/held-list'] = { status: 200, body: { held: [row] } };
    await hello(source);
    await click('[data-action="icon-strip-task-manager"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    await askStop('s');
    const asked = reads();

    await vi.advanceTimersByTimeAsync(20000);
    await rendered();
    expect(reads()).toBe(asked);
    await click('[data-action="list-held-cancel"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.querySelector('.hs-stop-dialog')).toBeNull();
    expect(reads()).toBe(asked + 1);
    page.close();
  });

  it("switches between Sessions and Server log from Server's navigation, pausing held-sessions polling on Server log", async () => {
    vi.useFakeTimers();
    window.innerWidth = 1440;
    const { page, source } = start();
    const reads = () => posts.filter((post) => post.url.endsWith('/held-list')).length;
    const current = () => root.querySelector('.side .settings-nav-entry[aria-current="page"]')?.getAttribute('data-page');

    answers['/held-list'] = { status: 200, body: { held: [] } };
    answers['/v1/page/server-log?lines=500'] = { status: 200, body: { text: '2026-12-10T10:00:00.000Z info server: ready\n', more: false, limited: false, missing: false, file: 'server.log', size: 43 } };
    await hello(source);
    await click('[data-action="icon-strip-task-manager"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();

    expect(current()).toBe('sessions');
    expect(root.querySelector('[role="tab"]')).toBeNull();
    expect(root.querySelector('[data-action="list-held-refresh"]')).not.toBeNull();
    expect(root.querySelector('.server-log')).toBeNull();
    expect(reads()).toBe(1);

    // Server log renders LogViewer as the page, its bar named for it without Refresh, and pauses held-sessions polling.
    await click('.side .settings-nav-entry[data-page="log"]');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await rendered();
    expect(current()).toBe('log');
    expect(root.querySelector('.settings-main-head .settings-title')?.textContent).toBe('Server log');
    expect(root.querySelector('[data-action="list-held-refresh"]')).toBeNull();
    expect(root.querySelector('.server-log-output')?.textContent).toContain('server: ready');
    // The entry pressed keeps the focus, as in Settings.
    expect(document.activeElement).toBe(root.querySelector('.side .settings-nav-entry[data-page="log"]'));

    const beforeWait = reads();

    await vi.advanceTimersByTimeAsync(15000);
    await rendered();
    expect(reads()).toBe(beforeWait);

    // Sessions again resumes held-sessions polling and restores Refresh.
    await click('.side .settings-nav-entry[data-page="sessions"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(current()).toBe('sessions');
    expect(root.querySelector('[data-action="list-held-refresh"]')).not.toBeNull();
    expect(root.querySelector('.server-log')).toBeNull();
    expect(reads()).toBe(beforeWait + 1);
    page.close();
  });

  it("opens on Sessions from a notice's Review, on a phone as Sessions' own screen whose Back shows Server's navigation", async () => {
    const originalWidth = window.innerWidth;

    window.innerWidth = 390;
    try {
      const { page, source } = start();

      answers['/held-list'] = { status: 200, body: { held: [] } };
      await hello(source, { header: header({ notices: [orphans] }) });
      await review();
      await flush();
      expect(root.classList.contains('listing')).toBe(false);
      expect(root.querySelector('.settings-main-head .settings-title')?.textContent).toBe('Sessions');
      await click('.settings-main-head .settings-back');
      expect(root.classList.contains('listing')).toBe(true);
      expect(root.querySelector('.side nav[aria-label="Server pages"]')).not.toBeNull();
      page.close();
    } finally {
      window.innerWidth = originalWidth;
    }
  });
});
