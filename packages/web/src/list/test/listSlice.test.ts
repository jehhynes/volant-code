import { describe, expect, it } from 'vitest';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import { Store } from '../../shell/store.js';
import { checkedProjects, listSlice, mergeGroups, mergeSources, PROJECTS_KEY } from '../listSlice.js';
import { autoStartPress } from '../listHeader.js';
import { rowKey } from '../listState.js';
import { otherEnvironment } from '../../connection/environment.js';
import { OWN, ownOnly } from '../../test/pageKeys.js';
import { GITHUB_ICON, listGroup, listRow, scope } from '../../test/pageFixtures.js';

const header = (icon = GITHUB_ICON): PageHeader => ({ notices: [], sources: [{ kind: 'github', icon, enabled: true, title: 'GitHub', sources: [{ name: 'board', enabled: true }] }], repos: [], autoStart: true, harnesses: [] });
const vsCode = { label: 'Open in VS Code', icon: 'vscode' };
const notes = { label: 'notes.md', icon: 'file', file: 'D:/w/notes.md' };

describe('the list slice', () => {
  it("gives the selected work item's row, a row by its key and whether the selected one is in Ready for review", () => {
    let shown: ScopeView | null = null;
    const list = listSlice(new Store(), ownOnly(true), { scope: () => shown });
    const project = `@${OWN.address}`;
    const ready = listRow(1, { project });
    const other = listRow(2, { project });

    list.apply(OWN, { type: 'hello', key: 'k', groups: [listGroup('review', [ready]), listGroup('working', [other])], header: header(), scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    expect(list.row()).toBeNull();
    expect(list.review()).toBe(false);
    shown = scope;
    expect(list.row()).toBe(ready);
    expect(list.review()).toBe(true);
    shown = { ...scope, workItemId: 2 };
    expect(list.row()).toBe(other);
    expect(list.review()).toBe(false);
    shown = { ...scope, workItemId: 3 };
    expect(list.row()).toBeNull();
    expect(list.rowByKey('item:2')).toBe(other);
    expect(list.rowByKey('item:3')).toBeNull();
  });

  it('gives the Done work items, those of projects not checked and the older ones too', () => {
    const list = listSlice(new Store(), ownOnly(true), { scope: () => null }, () => null, { read: () => JSON.stringify(['a']), write: () => undefined });
    const project = (key: string) => ({ key, name: key, managedBy: null, autoStart: true, waiting: false });

    list.apply(OWN, { type: 'hello', key: 'k', projects: [project('a'), project('b')], groups: [listGroup('progress', [listRow(1, { project: 'a' })]), listGroup('done', [listRow(2, { project: 'a' }), listRow(3, { project: 'b' })])], header: header(), scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    expect(list.rowByKey('item:3')).toBeNull();
    expect([...list.done()]).toEqual([2, 3]);
    // An older row read before its work item was opened again gives way to the list's.
    list.readOlder(() => [listRow(1), listRow(4), { ...listRow(5), environment: 'https://laptop.example' }]);
    expect([...list.done()]).toEqual([2, 3, 4]);
  });

  it("keeps the header's icons through a list event without a header, and takes a new one", () => {
    const list = listSlice(new Store(), ownOnly(true), { scope: () => null });
    const changes: number[] = [];

    list.subscribe((next) => changes.push(next.groups.length));
    list.apply(OWN, { type: 'hello', key: 'k', groups: [], header: header(), scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    expect(list.icons()).toEqual({ github: GITHUB_ICON });
    list.apply(OWN, { type: 'list', groups: [listGroup('working', [listRow(1)])] });
    expect(list.icons()).toEqual({ github: GITHUB_ICON });
    expect(list.rowByKey('item:1')).not.toBeNull();
    list.apply(OWN, { type: 'list', groups: [], header: { ...header(), sources: [] } });
    expect(list.icons()).toEqual({});
    // Another event leaves the list as it was.
    list.apply(OWN, { type: 'scope', scope });
    expect(changes).toEqual([0, 1, 0]);
  });

  it("names each project's sources by kind, adding a source's name only where its project has several of that kind", () => {
    const list = listSlice(new Store(), ownOnly(true), { scope: () => null });
    const labelled: PageHeader = { ...header(), sources: [{ ...header().sources[0]!, label: 'GitHub' }] };
    const labels = (rows: Array<Parameters<typeof listRow>[1]>) => list.sourcesOf(rows.map((row, at) => listRow(at + 1, row))).map((one) => `${one.project} ${one.label}`);

    list.apply(OWN, { type: 'list', groups: [], header: labelled });
    expect(labels([{ project: 'p', source: 'app' }, { project: 'p', source: 'app' }, { project: 'p', source: 'schedule', sourceKind: 'schedule' }, { project: 'p', source: 'adhoc', sourceKind: 'adhoc' }, { project: 'q', source: 'adhoc', sourceKind: 'adhoc' }])).toEqual(['p Ad-hoc', 'q Ad-hoc', 'p GitHub', 'p Schedule']);
    expect(labels([{ project: 'p', source: 'docs' }, { project: 'p', source: 'app' }, { project: 'p', source: 'forum', sourceKind: 'forum' }])).toEqual(['p forum', 'p GitHub: app', 'p GitHub: docs']);
    expect(labels([{ project: 'p', source: 'app' }, { project: 'q', source: 'app' }, { project: 'q', source: 'docs' }])).toEqual(['p GitHub', 'q GitHub: app', 'q GitHub: docs']);
    expect(list.sourcesOf([listRow(1)])[0]!.icon).toBe(GITHUB_ICON);
  });

  it("gives a row that names no project its environment's, so its source keeps its key", () => {
    const list = listSlice(new Store(), ownOnly(true), { scope: () => null });

    list.apply(OWN, { type: 'list', groups: [listGroup('working', [listRow(1, { source: 'app' })])], header: { ...header(), project: { key: 'p', name: 'P', managedBy: null } } });
    expect(list.sourcesOf(list.get().groups.flatMap((group) => group.rows)).map((one) => [one.key, one.project])).toEqual([['p app', 'p']]);
  });

  it("keeps a row's Open in VS Code on this computer's page only, and its files on every page", () => {
    const groups = [listGroup('working', [listRow(1, { opens: [vsCode, notes] })])];
    const local = listSlice(new Store(), ownOnly(true), { scope: () => null });
    const paired = listSlice(new Store(), ownOnly(false), { scope: () => null });

    local.apply(OWN, { type: 'list', groups });
    paired.apply(OWN, { type: 'list', groups });
    expect(local.rowByKey('item:1')?.opens).toEqual([vsCode, notes]);
    expect(paired.rowByKey('item:1')?.opens).toEqual([notes]);
  });

  describe('across environments', () => {
    const LAPTOP = otherEnvironment('https://laptop.example.ts.net', 'env-b');
    const project = (key: string, managedBy: string | null = null): PageHeader => ({ ...header(), project: { key, name: key.toUpperCase(), managedBy } });
    const two = (laptopConnected: { on: boolean }) => {
      const listeners = new Set<() => void>();
      const environments = {
        all: () => [
          { environment: OWN, link: { local: () => true, connected: () => true, id: () => 'env-a' } },
          { environment: LAPTOP, link: { local: () => false, connected: () => laptopConnected.on, id: () => 'env-b' } },
        ],
        subscribe: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)),
      };

      return { environments, changed: () => listeners.forEach((listener) => listener()) };
    };

    it("merges a group's rows by their order, ties in the environments' order, and hides an environment's rows while no command can go to it", () => {
      const laptop = { on: true };
      const { environments, changed } = two(laptop);
      let shown: ScopeView | null = null;
      let shownEnvironment: string | null = null;
      const list = listSlice(new Store(), environments, { scope: () => shown }, () => shownEnvironment);

      list.apply(OWN, { type: 'list', groups: [listGroup('progress', [listRow(1, { order: [5] }), listRow(2, { order: [9] })]), listGroup('done', [])], header: project('acme') });
      list.apply(LAPTOP, { type: 'list', groups: [listGroup('blocked', [listRow(1, { order: [2], stripe: 'turn' })]), listGroup('progress', [listRow(1, { order: [5] }), listRow(7, { order: [6], opens: [vsCode, notes] })])], header: project('acme') });

      expect(list.get().groups.map((group) => [group.key, group.rows.map(rowKey)])).toEqual([
        ['blocked', ['item:env-b/1']],
        ['progress', ['item:1', 'item:env-b/1', 'item:env-b/7', 'item:2']],
        ['done', []],
      ]);
      // The laptop is another computer: its rows keep no Open in VS Code.
      expect(list.rowByKey('item:env-b/7')?.opens).toEqual([notes]);
      expect(list.shownEnvironments()).toEqual([OWN.address, LAPTOP.address]);

      // The selected row is the shown environment's, of two with one ID.
      shown = scope;
      expect(list.row()?.environment).toBeUndefined();
      shownEnvironment = LAPTOP.address;
      expect(list.row()?.environmentId).toBe('env-b');
      expect(list.firstBlocked()).toEqual({ workItemId: 1, title: 'Item 1', environment: LAPTOP.address });

      laptop.on = false;
      changed();
      expect(list.get().groups.map((group) => [group.key, group.rows.map(rowKey)])).toEqual([
        ['progress', ['item:1', 'item:2']],
        ['done', []],
      ]);
      laptop.on = true;
      changed();
      expect(list.rowByKey('item:env-b/7')).not.toBeNull();
    });

    /** A device's storage, as a map. */
    const storageOf = (kept = new Map<string, string>()) => ({ kept, read: (key: string) => kept.get(key) ?? null, write: (key: string, value: string) => void kept.set(key, value) });
    const catalog = [
      { key: 'acme', name: 'ACME', managedBy: null, waiting: false },
      { key: 'contoso', name: 'CONTOSO', managedBy: null, waiting: true },
    ];
    const rowsOf = (list: ReturnType<typeof listSlice>) => list.get().groups.flatMap((group) => group.rows.map(rowKey));

    it('checks every project on a device with no saved set, keeps the set whole, never pruned, and keeps one project checked', () => {
      const { environments } = two({ on: true });
      const storage = storageOf();
      const list = listSlice(new Store(), environments, { scope: () => null }, () => null, storage);

      list.apply(OWN, { type: 'list', groups: [listGroup('progress', [listRow(1, { project: 'acme' }), listRow(2, { project: 'contoso' })])], header: project('acme'), projects: catalog });
      list.apply(LAPTOP, { type: 'list', groups: [listGroup('review', [listRow(4, { project: 'home', stripe: 'turn' })])], header: project('home'), projects: [{ key: 'home', name: 'HOME', managedBy: null, waiting: true }] });

      expect(list.checked()).toEqual(['acme', 'contoso', 'home']);
      expect(rowsOf(list)).toEqual(['item:env-b/4', 'item:1', 'item:2']);
      // Each row names its project while several are checked.
      expect(list.rowByKey('item:1')?.shownProject).toEqual({ key: 'acme', name: 'ACME' });

      list.toggle('home');
      expect(list.checked()).toEqual(['acme', 'contoso']);
      expect(JSON.parse(storage.kept.get(PROJECTS_KEY)!)).toEqual(['acme', 'contoso']);
      expect(rowsOf(list)).toEqual(['item:1', 'item:2']);

      list.toggle('contoso');
      expect(list.checked()).toEqual(['acme']);
      expect(list.rowByKey('item:1')?.shownProject).toBeUndefined();
      // The last checked project stays checked.
      list.toggle('acme');
      expect(list.checked()).toEqual(['acme']);

      // A saved key no machine reports now is kept, and comes back when its machine does.
      const later = listSlice(new Store(), environments, { scope: () => null }, () => null, storageOf(new Map([[PROJECTS_KEY, JSON.stringify(['home', 'acme'])]])));

      later.apply(OWN, { type: 'list', groups: [], header: project('acme'), projects: catalog });
      expect(later.checked()).toEqual(['acme']);
      expect(later.binding(OWN.address)).toEqual(['home', 'acme']);
      later.toggle('contoso');
      expect(later.binding(OWN.address)).toEqual(['home', 'acme', 'contoso']);

      // While none of the saved set is reached every project shows; a box changes that and keeps the saved keys.
      const asleep = storageOf(new Map([[PROJECTS_KEY, JSON.stringify(['home'])]]));
      const fallback = listSlice(new Store(), environments, { scope: () => null }, () => null, asleep);

      fallback.apply(OWN, { type: 'list', groups: [], header: project('acme'), projects: catalog });
      expect(fallback.checked()).toEqual(['acme', 'contoso']);
      fallback.toggle('contoso');
      expect(fallback.checked()).toEqual(['acme']);
      expect(JSON.parse(asleep.kept.get(PROJECTS_KEY)!)).toEqual(['home', 'acme']);
    });

    it('checks the projects of the saved set that are reached, else every reached one', () => {
      expect(checkedProjects(null, ['acme', 'contoso'])).toEqual(['acme', 'contoso']);
      expect(checkedProjects(['contoso', 'home'], ['acme', 'contoso'])).toEqual(['contoso']);
      expect(checkedProjects(['home'], ['acme', 'contoso'])).toEqual(['acme', 'contoso']);
    });

    it('marks a project whose rows are the operator\'s turn, and binds each environment that lists its projects to the checked ones', () => {
      const { environments } = two({ on: true });
      const list = listSlice(new Store(), environments, { scope: () => null }, () => null, storageOf(new Map([[PROJECTS_KEY, JSON.stringify(['contoso'])]])));

      list.apply(OWN, { type: 'list', groups: [listGroup('progress', [listRow(2, { project: 'contoso' })])], header: project('contoso'), projects: catalog });
      // An older server lists no projects and takes no bind.
      list.apply(LAPTOP, { type: 'list', groups: [listGroup('progress', [listRow(4)])], header: project('acme') });

      expect(list.projects()).toEqual([
        { key: 'acme', name: 'ACME', waiting: false },
        { key: 'contoso', name: 'CONTOSO', waiting: true },
      ]);
      expect([list.binding(OWN.address), list.binding(LAPTOP.address)]).toEqual([['contoso'], null]);
      expect(rowsOf(list)).toEqual(['item:2']);

      list.toggle('acme');
      expect(list.binding(OWN.address)).toEqual(['contoso', 'acme']);
      expect(rowsOf(list)).toEqual(['item:2', 'item:env-b/4']);
    });

    it("merges the header from each checked project's managing environment, names each source's project, and shows auto-start mixed", () => {
      const { environments } = two({ on: true });
      const list = listSlice(new Store(), environments, { scope: () => null });
      const source = (name: string, project: string) => ({ kind: 'github', icon: GITHUB_ICON, enabled: project === 'acme', title: 'GitHub', sources: [{ name, enabled: project === 'acme', project }] });
      const both = [
        { key: 'acme', name: 'ACME', managedBy: 'env-a', waiting: false, autoStart: true },
        { key: 'contoso', name: 'CONTOSO', managedBy: 'env-b', waiting: false, autoStart: false },
      ];
      // Each environment sends both projects' entries; only the managing one's count.
      const entries = (at: string): PageHeader => ({
        ...project('acme', 'env-a'),
        sources: [source(`acme-board-${at}`, 'acme'), source(`contoso-board-${at}`, 'contoso')],
      });

      list.apply(OWN, { type: 'list', groups: [], header: entries('a'), projects: both });
      list.apply(LAPTOP, { type: 'list', groups: [], header: entries('b'), projects: both });

      expect(list.managingOf('acme')).toBe(OWN.address);
      expect(list.managingOf('contoso')).toBe(LAPTOP.address);
      expect(list.get().header?.sources).toEqual([
        { ...source('acme-board-a', 'acme'), enabled: true, title: 'acme-board-a (ACME): on\ncontoso-board-b (CONTOSO): off', sources: [{ name: 'acme-board-a', enabled: true, project: 'acme' }, { name: 'contoso-board-b', enabled: false, project: 'contoso' }] },
      ]);
      expect(list.autoStart()).toEqual({ projects: ['acme', 'contoso'], state: 'mixed' });
      expect(list.projectNotices()).toEqual([]);

      list.toggle('acme');
      expect(list.autoStart()).toEqual({ projects: ['contoso'], state: 'off' });
      // One project checked: its source keeps the server's tooltip.
      expect(list.get().header?.sources[0]?.title).toBe('GitHub');
    });

    it('says, for each checked project, when its environments disagree on its manager or it is not reached', () => {
      const laptop = { on: true };
      const { environments, changed } = two(laptop);
      const list = listSlice(new Store(), environments, { scope: () => null });

      // The own environment names itself; the laptop leaves managedBy out, so it names itself too.
      list.apply(OWN, { type: 'list', groups: [], header: project('acme'), projects: [{ ...catalog[0]!, managedBy: 'env-a' }] });
      list.apply(LAPTOP, { type: 'list', groups: [], header: project('acme'), projects: [catalog[0]!] });
      expect(list.managingOf('acme')).toBe(OWN.address);
      expect(list.projectNotices()).toEqual([{ key: 'acme', name: 'ACME', managedTwice: true, managerLeftOut: ['laptop'], unmanaged: false, managers: ['This computer', 'laptop'], unreachedManagers: [], ownDeclares: true }]);
      expect(list.hiddenEnvironments()).toEqual([]);

      list.apply(OWN, { type: 'list', projects: [{ ...catalog[0]!, managedBy: 'env-b' }] });
      list.apply(LAPTOP, { type: 'list', projects: [{ ...catalog[0]!, managedBy: 'env-b' }] });
      expect(list.managingOf('acme')).toBe(LAPTOP.address);
      expect(list.projectNotices()).toEqual([]);
      laptop.on = false;
      changed();
      expect(list.projectNotices()).toEqual([{ key: 'acme', name: 'ACME', managedTwice: false, managerLeftOut: [], unmanaged: true, managers: [], unreachedManagers: ['laptop'], ownDeclares: true }]);
      // Its rows are hidden, its last list having run a checked project; once that project is unchecked, it hides none.
      expect(list.hiddenEnvironments()).toEqual([LAPTOP.address]);
      // With only the laptop's project checked, the list falls back to this computer's while the laptop is not reached; the line still names it.
      laptop.on = true;
      changed();
      list.apply(LAPTOP, { type: 'list', projects: [{ ...catalog[1]!, managedBy: 'env-b' }] });
      list.toggle('acme');
      laptop.on = false;
      changed();
      expect([list.checked(), list.hiddenEnvironments()]).toEqual([['acme'], [LAPTOP.address]]);
      // Once its project is unchecked, it hides none.
      laptop.on = true;
      changed();
      list.toggle('acme');
      list.toggle('contoso');
      laptop.on = false;
      changed();
      expect(list.hiddenEnvironments()).toEqual([]);
    });

    it('shows no source to turn on or off while the managing environment is not reached', () => {
      const laptop = { on: true };
      const { environments, changed } = two(laptop);
      const list = listSlice(new Store(), environments, { scope: () => null });
      const managed = [{ ...catalog[0]!, managedBy: 'env-b' }];

      list.apply(OWN, { type: 'list', groups: [], header: project('acme', 'env-b'), projects: managed });
      list.apply(LAPTOP, { type: 'list', groups: [], header: project('acme', 'env-b'), projects: managed });
      expect(list.get().header?.sources).toHaveLength(1);
      laptop.on = false;
      changed();
      expect(list.get().header?.sources).toEqual([]);
    });

    it("names the sources of an earlier build's header, which name no project, by that environment's one project", () => {
      const { environments } = two({ on: true });
      const list = listSlice(new Store(), environments, { scope: () => null });
      const github = (name: string, project?: string) => ({ kind: 'github', icon: GITHUB_ICON, enabled: true, title: 'GitHub', sources: [{ name, enabled: true, ...(project === undefined ? {} : { project }) }] });

      list.apply(OWN, { type: 'list', groups: [], header: { ...project('acme'), sources: [github('board', 'acme')] }, projects: [catalog[0]!] });
      list.apply(LAPTOP, { type: 'list', groups: [], header: { ...project('home'), sources: [github('board')] } });

      expect(list.checked()).toEqual(['acme', 'home']);
      expect(list.get().header?.sources[0]?.sources).toEqual([
        { name: 'board', enabled: true, project: 'acme' },
        { name: 'board', enabled: true, project: 'home' },
      ]);
      expect(list.managingOf('home')).toBe(LAPTOP.address);
    });

    it("shows auto-start while an environment the page reaches allows it, over the checked projects whose manager allows it", () => {
      const laptop = { on: true };
      const { environments, changed } = two(laptop);
      const list = listSlice(new Store(), environments, { scope: () => null });
      const both = [
        { key: 'acme', name: 'ACME', managedBy: 'env-a', waiting: false, autoStart: false },
        { key: 'contoso', name: 'CONTOSO', managedBy: 'env-b', waiting: false, autoStart: true },
      ];

      list.apply(OWN, { type: 'list', groups: [], header: { ...project('acme', 'env-a'), autoStart: false, autoStartAllowed: false }, projects: both });
      list.apply(LAPTOP, { type: 'list', groups: [], header: { ...project('contoso', 'env-b'), autoStartAllowed: true }, projects: both });
      // ACME's manager holds auto-start off, so the switch neither shows it nor sets it.
      expect(list.autoStart()).toEqual({ projects: ['contoso'], state: 'on' });

      // The laptop still allows it while it runs no checked project: the switch shows, with nothing to set.
      list.toggle('contoso');
      expect(list.autoStart()).toEqual({ projects: [], state: null });

      // Gone while no environment reached allows it.
      laptop.on = false;
      changed();
      expect(list.autoStart()).toBeNull();

      // An earlier build's header does not say, and allows it; Contoso, whose manager is not reached, counts for nothing though this computer runs it.
      list.apply(OWN, { type: 'list', groups: [], header: project('acme', 'env-a'), projects: both });
      list.toggle('contoso');
      expect(list.checked()).toEqual(['acme', 'contoso']);
      expect(list.autoStart()).toEqual({ projects: ['acme'], state: 'off' });
    });

    it('presses the auto-start switch on from all off, else off', () => {
      expect([autoStartPress('off'), autoStartPress('on'), autoStartPress('mixed')]).toEqual([true, false, false]);
    });

    it('merges source groups of one kind from several headers', () => {
      const group = (name: string, enabled: boolean) => ({ kind: 'zoho', enabled, title: '', sources: [{ name, enabled }] });

      expect(mergeSources([group('desk', false), group('forum', true)])).toEqual([{ kind: 'zoho', enabled: true, title: 'desk: off\nforum: on', sources: [{ name: 'desk', enabled: false }, { name: 'forum', enabled: true }] }]);
    });

    it("gives each row the source logos and harness marks of the environment that supplied it, whatever the managing one's header declares", () => {
      const { environments } = two({ on: true });
      const list = listSlice(new Store(), environments, { scope: () => null });
      const laptopIcon = { ...GITHUB_ICON, color: '#123456' };
      // A harness registered on the laptop alone, and a source kind both register with their own logos.
      const antigravity = { id: 'antigravity', label: 'Antigravity', icon: 'M1 1' };

      list.apply(OWN, { type: 'list', groups: [listGroup('progress', [listRow(1, { order: [1], harness: { id: 'antigravity', live: true } })])], header: project('acme', 'env-a') });
      list.apply(LAPTOP, { type: 'list', groups: [listGroup('progress', [listRow(2, { order: [2], harness: { id: 'antigravity', live: true } })])], header: { ...project('acme', 'env-a'), sources: [{ kind: 'github', icon: laptopIcon, enabled: true, title: 'GitHub', sources: [] }], harnesses: [antigravity] } });

      const own = list.rowByKey('item:1')!;
      const laptop = list.rowByKey('item:env-b/2')!;

      expect(list.managingOf('acme')).toBe(OWN.address);
      expect(list.icons()).toEqual({ github: GITHUB_ICON });
      expect([list.iconsOf(own), list.iconsOf(laptop)]).toEqual([{ github: GITHUB_ICON }, { github: laptopIcon }]);
      expect([list.harnessesOf(own), list.harnessesOf(laptop)]).toEqual([[], [antigravity]]);
    });

    it("gives the header of the environment whose work item the page shows, for its session's harness, else the page's own", () => {
      const { environments } = two({ on: true });
      let shownEnvironment: string | null = null;
      const list = listSlice(new Store(), environments, { scope: () => null }, () => shownEnvironment);
      const laptopHeader = { ...project('acme', 'env-a'), harnesses: [{ id: 'antigravity', label: 'Antigravity', icon: 'M1 1' }] };
      const ownHeader = project('acme', 'env-a');

      list.apply(OWN, { type: 'list', groups: [], header: ownHeader });
      list.apply(LAPTOP, { type: 'list', groups: [], header: laptopHeader });
      expect(list.shownHeader()).toBe(ownHeader);
      shownEnvironment = LAPTOP.address;
      expect(list.shownHeader()).toBe(laptopHeader);
      expect(list.get().header?.harnesses).toBe(ownHeader.harnesses);
    });

    it("bands merged Done rows by the page's clock from their done time", () => {
      const now = new Date(2026, 11, 12, 15).getTime();
      const groups = mergeGroups(
        [
          { own: true, address: OWN.address, id: 'env-a', groups: [listGroup('done', [listRow(1, { band: 'Yesterday', order: [-(now - 60_000)] })])] },
          { own: false, address: LAPTOP.address, id: 'env-b', groups: [listGroup('done', [listRow(2, { band: 'Today', order: [-(now - 3 * 86_400_000)] })])] },
        ],
        now,
      );

      expect(groups[0]!.rows.map((row) => [rowKey(row), row.band])).toEqual([
        ['item:1', 'Today'],
        ['item:env-b/2', expect.stringMatching(/^(Earlier this week|Last week)$/)],
      ]);
    });

    it("names one environment's Done bands in the page's language, which the server's can differ from", () => {
      const now = new Date(2026, 11, 12, 15).getTime();
      const groups = mergeGroups([{ own: true, address: OWN.address, id: 'env-a', groups: [listGroup('done', [listRow(1, { band: 'Heute', order: [-(now - 60_000)] })])] }], now);

      expect(groups[0]!.rows.map((row) => row.band)).toEqual(['Today']);
    });
  });
});
