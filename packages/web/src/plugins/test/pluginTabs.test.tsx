import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ListRow } from '../../list/listState.js';
import { deviceStorage } from '../../shell/deviceStorage.js';
import { Store } from '../../shell/store.js';
import { tabChoice } from '../../tabs/tabChoice.js';
import { tabSets } from '../../tabs/tabSets.js';
import type { PaneContext, TabKind } from '../../tabs/tabs.js';
import { pluginTabs, tabItemOf } from '../pluginTabs.js';
import type { WorkItemTab, WorkItemTabItem, WorkItemTabProps } from '../pluginPages.js';

const ITEM: WorkItemTabItem = { id: 12, title: 'Fix the login', project: 'acme', ticket: { kind: 'github', key: 'acme/app#3', url: 'https://github.test/acme/app/issues/3', ref: '#3' }, playbook: 'fix', links: [], branch: 'fix/login' };
const HERE: WorkItemTabProps = { address: 'http://own.test', workItem: ITEM };

/** The plugin tabs over fake plugin pages: `tabs` as the started plugins' contributions, `starting` the plugins still importing. */
function setup(tabs: Array<{ plugin: string; tab: WorkItemTab; error?: string | null; run?: number }>, starting: string[] = []) {
  const store = new Store();
  const drawn = store.own<'pluginPages', number>('pluginPages', 0);
  const failed = vi.fn((plugin: string, error: string) => {
    const one = tabs.find((each) => each.plugin === plugin);

    if (one !== undefined) one.error = error;
    drawn.set(drawn.get() + 1);
  });
  const state = { item: HERE as WorkItemTabProps | null, chosen: false };
  const pick = vi.fn();
  const choose = vi.fn();
  const plugins = pluginTabs(store, {
    pages: {
      workItemTabs: () => tabs.map(({ plugin, tab, error, run }) => ({ plugin, run: run ?? 1, tab, error: error ?? null })),
      starting: (id) => starting.includes(id),
      failed,
      get: drawn.get,
      subscribe: drawn.subscribe,
    },
    item: () => state.item,
    take: () => false,
    pick,
    choose,
    chosen: () => state.chosen,
  });

  return { plugins, kind: plugins.kind, failed, pick, choose, state, starting, tabs };
}

const tab = (label: string, extra: Partial<WorkItemTab> = {}): WorkItemTab => ({ label, icon: 'book', Tab: ({ address, workItem }) => <p data-tab-for={label}>{`${address} ${workItem.id} ${workItem.title}`}</p>, ...extra });
const context = (shown = 'conversation'): PaneContext => ({ shown, layout: 'wide', pick: () => {} });
const settle = () => new Promise((done) => setTimeout(done, 0));
const roots: HTMLElement[] = [];

function draw(kind: TabKind): HTMLElement {
  const root = document.createElement('div');
  const { Pane } = kind.pane;

  roots.push(root);
  act(() => render(<Pane workItemId={12} />, root));
  return root;
}

function press(node: { tab(): unknown }): void {
  const root = document.createElement('div');

  roots.push(root);
  render(node.tab() as never, root);
  root.querySelector<HTMLElement>('button')!.click();
}

afterEach(() => {
  for (const root of roots.splice(0)) render(null, root);
});

describe('pluginTabs', () => {
  it("gives a tab per plugin that applies, by its label and codicon; a press picks the kind with that plugin, which the server keeps", () => {
    const { kind, pick } = setup([{ plugin: 'week', tab: tab('Week') }, { plugin: 'notes', tab: tab('Notes', { shows: (item, address) => item.ticket.kind === 'github' && address === HERE.address }) }, { plugin: 'jira', tab: tab('Jira', { shows: (item) => item.ticket.kind === 'jira' }) }]);
    const [week, notes] = kind.tabs(context());

    expect(kind.tabs(context()).map(({ id, selected, closable }) => [id, selected, closable])).toEqual([['plugin:week', false, true], ['plugin:notes', false, true]]);

    const root = document.createElement('div');

    roots.push(root);
    render(notes!.tab() as never, root);
    expect([root.querySelector('.codicon-book') !== null, root.textContent]).toEqual([true, 'Notes']);

    press(notes!);
    expect(pick).toHaveBeenCalledWith(kind);
    expect([kind.route(), kind.shows(), kind.tabs(context('plugin')).map(({ selected }) => selected)]).toEqual([{ t: 'plugin:notes' }, true, [false, true]]);

    press(week!);
    expect([kind.route(), kind.tabs(context('plugin')).map(({ selected }) => selected)]).toEqual([{ t: 'plugin:week' }, [true, false]]);
  });

  it("draws the plugin's Tab with the work item's address and item, and none for a work item it no longer applies to or with no work item", () => {
    const { kind, state } = setup([{ plugin: 'week', tab: tab('Week', { shows: (item) => item.id === 12 }) }]);

    kind.open({ w: 12, t: 'plugin:week' });
    state.item = { address: 'https://laptop.test', workItem: ITEM };
    expect(draw(kind).querySelector('[data-tab-for="Week"]')?.textContent).toBe('https://laptop.test 12 Fix the login');

    state.item = { ...HERE, workItem: { ...ITEM, id: 13 } };
    expect([kind.shows(), kind.tabs(context()).length]).toEqual([false, 0]);
    state.item = null;
    expect([kind.shows(), kind.tabs(context()).length, draw(kind).innerHTML]).toEqual([false, 0, '']);
  });

  it("opens the tab an address names, choosing the kind without keeping it in the server, and refuses another address's tab", () => {
    const { kind, choose, pick } = setup([{ plugin: 'week', tab: tab('Week') }]);

    expect([kind.open({ w: 12, t: 'changes' }), kind.open({ w: 12, t: 'plugin:' })]).toEqual([false, false]);
    expect(kind.open({ w: 12, t: 'plugin:week' })).toBe(true);
    expect([choose.mock.calls.length, pick.mock.calls.length, kind.route()]).toEqual([1, 0, { t: 'plugin:week' }]);
  });

  it("keeps the choice of a plugin still starting, so a cold link keeps its tab, until it starts with or without a tab, or fails", () => {
    const { kind, starting, tabs } = setup([], ['week', 'notes', 'slow']);

    expect(kind.open({ w: 12, t: 'plugin:week' })).toBe(true);
    expect([kind.shows(), draw(kind).innerHTML]).toEqual([true, '']);

    // It started with its tab.
    starting.splice(starting.indexOf('week'), 1);
    tabs.push({ plugin: 'week', tab: tab('Week') });
    expect([kind.shows(), draw(kind).querySelector('[data-tab-for="Week"]') !== null]).toEqual([true, true]);

    // It started with none.
    kind.open({ w: 12, t: 'plugin:notes' });
    starting.splice(starting.indexOf('notes'), 1);
    expect(kind.shows()).toBe(false);

    // Its import failed: it is no longer starting, and has no tab.
    kind.open({ w: 12, t: 'plugin:slow' });
    starting.splice(starting.indexOf('slow'), 1);
    expect(kind.shows()).toBe(false);
  });

  it("reopens the server's plugin only while its tab applies or its module starts, so the opening rules apply otherwise", () => {
    const { kind } = setup([{ plugin: 'week', tab: tab('Week') }, { plugin: 'jira', tab: tab('Jira', { shows: () => false }) }], ['slow']);
    const reopen = (t: string) => (kind.saved as { reopen(t: string): boolean }).reopen(t);

    expect([reopen('console'), reopen('plugin:jira'), reopen('plugin:gone')]).toEqual([false, false, false]);
    expect([reopen('plugin:slow'), kind.route()]).toEqual([true, { t: 'plugin:slow' }]);
    expect([reopen('plugin:week'), kind.route()]).toEqual([true, { t: 'plugin:week' }]);
  });

  it("keeps the device's plugin while the kind is chosen, and restores it only while it applies, leaving the server's choice otherwise", () => {
    const { kind, plugins, state } = setup([{ plugin: 'week', tab: tab('Week') }, { plugin: 'jira', tab: tab('Jira', { shows: () => false }) }]);
    const reopen = (t: string) => (kind.saved as { reopen(t: string): boolean }).reopen(t);

    expect([plugins.tabs.valid({}), plugins.tabs.valid({ plugin: 'week' }), plugins.tabs.valid({ plugin: 3 })]).toEqual([true, true, false]);
    kind.open({ w: 12, t: 'plugin:week' });
    expect(plugins.tabs.keep()).toEqual({});
    state.chosen = true;
    expect(plugins.tabs.keep()).toEqual({ plugin: 'week' });

    // The server named week; the device's jira no longer applies, and an empty part names none.
    reopen('plugin:week');
    plugins.tabs.restore({ plugin: 'jira' }, 12);
    plugins.tabs.restore({}, 12);
    expect(kind.route()).toEqual({ t: 'plugin:week' });
  });

  it('keeps the pane of a Tab that throws with why while it stays the tab chosen for that work item, recording the failure on its plugin', () => {
    const { kind, failed, state } = setup([{ plugin: 'week', tab: tab('Week', { Tab: () => { throw new Error('no week'); } }) }]);

    state.chosen = true;
    kind.open({ w: 12, t: 'plugin:week' });
    expect(draw(kind).querySelector('.error')?.textContent).toBe('no week. Update the plugin.');
    expect(failed).toHaveBeenCalledWith('week', 'no week. Update the plugin.');
    // The failed plugin keeps its tab while it is the one shown, so its pane shows why.
    expect([kind.shows(), kind.tabs(context('plugin')).map(({ id }) => id), draw(kind).querySelector('.error')?.textContent]).toEqual([true, ['plugin:week'], 'no week. Update the plugin.']);
    kind.open({ w: 12, t: 'plugin:other' });
    expect(kind.tabs(context()).length).toBe(0);

    // Leaving it for a built-in tab, or showing another work item, takes the failed tab away.
    kind.open({ w: 12, t: 'plugin:week' });
    expect(kind.tabs(context('plugin')).length).toBe(1);
    state.chosen = false;
    expect([kind.tabs(context()).length, kind.shows()]).toEqual([0, false]);
    state.chosen = true;
    state.item = { ...HERE, workItem: { ...ITEM, id: 13 } };
    expect(kind.tabs(context('plugin')).length).toBe(0);
  });

  it("hides the tab of a shows that throws, records the failure after the draw, and never brings it back as an error, though it was shown", async () => {
    let broken = false;
    const { kind, failed } = setup([{ plugin: 'week', tab: tab('Week', { shows: () => { if (broken) throw new Error('no shows'); return true; } }) }]);

    kind.open({ w: 12, t: 'plugin:week' });
    broken = true;
    expect(kind.tabs(context('plugin'))).toEqual([]);
    expect(failed).not.toHaveBeenCalled();
    await settle();
    expect(failed).toHaveBeenCalledWith('week', 'no shows. Update the plugin.');
    expect([kind.shows(), kind.tabs(context('plugin')), draw(kind).innerHTML]).toEqual([false, [], '']);
  });

  it('gives the tab again once its module starts again, though the new start returns the same contribution', async () => {
    let broken = true;
    const week = tab('Week', { shows: () => { if (broken) throw new Error('no shows'); return true; } });
    const { kind, tabs } = setup([{ plugin: 'week', tab: week }]);

    expect(kind.tabs(context())).toEqual([]);
    await settle();
    broken = false;
    expect(kind.tabs(context())).toEqual([]);
    tabs[0] = { plugin: 'week', tab: week, run: 2 };
    expect(kind.tabs(context()).map(({ id }) => id)).toEqual(['plugin:week']);
  });

  it("opens on the server's tab in place of the device's kept plugin once that no longer applies, and on the device's while it does", () => {
    localStorage.clear();
    const { kind, plugins, state } = setup([{ plugin: 'week', tab: tab('Week') }, { plugin: 'jira', tab: tab('Jira', { shows: () => !jiraGone }) }]);
    let jiraGone = false;
    const plain = (id: string, extra: Partial<TabKind> = {}): TabKind => ({ id, tabs: () => [], shows: () => true, pane: { Pane: () => null }, open: () => false, route: () => ({ t: null }), ...extra });
    const chat = plain('conversation');
    const changes = plain('changes');
    const console = plain('console', { saved: { reopen: (t) => t === 'console' } });
    const choice = tabChoice({ home: chat, kinds: [chat, changes, kind, console], fallbacks: [changes] }, { wide: () => true }, new Store());
    const kept = tabSets({ storage: deviceStorage(() => localStorage), choice, parts: { plugins: plugins.tabs } });

    state.chosen = true;
    kind.open({ w: 12, t: 'plugin:jira' });
    choice.choose(kind);
    kept.keep(12);

    // Another device chose Console; jira no longer applies here.
    jiraGone = true;
    choice.open('console');
    kept.restore(12);
    expect([choice.side().id, choice.main().id]).toEqual(['console', 'conversation']);

    // It applies again: the device's kept plugin wins over the server's Console.
    jiraGone = false;
    choice.open('console');
    kept.restore(12);
    expect([choice.side().id, kind.route()]).toEqual(['plugin', { t: 'plugin:jira' }]);
  });

  it("gives a list row's work item to a plugin's tab, with what an older server left out as null, and none for a pool ticket's row", () => {
    const row = { workItemId: 12, title: 'Fix the login', ticket: 'acme/app#3', sourceKind: 'github', url: '', playbook: 'ad-hoc', standIn: true, links: [{ label: '#4', url: 'https://github.test/acme/app/pull/4', kind: 'pr' }] } as unknown as ListRow;

    expect(tabItemOf(row)).toEqual({ id: 12, title: 'Fix the login', project: null, ticket: { kind: 'github', key: 'acme/app#3', url: null, ref: null }, playbook: null, links: [{ label: '#4', url: 'https://github.test/acme/app/pull/4' }], branch: null });
    expect(tabItemOf({ ...row, project: 'acme', url: 'https://github.test/x', ref: '#3', playbook: 'fix', standIn: undefined, branch: 'fix/login' } as unknown as ListRow)).toMatchObject({ project: 'acme', ticket: { url: 'https://github.test/x', ref: '#3' }, playbook: 'fix', branch: 'fix/login' });
    expect(tabItemOf({ ...row, standIn: undefined, playbook: '' } as unknown as ListRow)?.playbook).toBeNull();
    expect(tabItemOf({ ...row, workItemId: null } as ListRow)).toBeNull();
  });
});
