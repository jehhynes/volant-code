import { describe, expect, it } from 'vitest';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import { Store } from '../../shell/store.js';
import { listSlice, mergeGroups, PROJECT_KEY } from '../listSlice.js';
import { rowKey } from '../listState.js';
import { otherEnvironment } from '../../connection/environment.js';
import { OWN, ownOnly } from '../../test/pageKeys.js';
import { GITHUB_ICON, listGroup, listRow, scope } from '../../test/pageFixtures.js';

const header = (icon = GITHUB_ICON): PageHeader => ({ notices: [], sources: [{ kind: 'github', icon, enabled: true, title: 'GitHub', sources: [] }], repos: [], schedules: [], autoStart: true, harnesses: [] });
const vsCode = { label: 'Open in VS Code', icon: 'vscode' };
const notes = { label: 'notes.md', icon: 'file', file: 'D:/w/notes.md' };

describe('the list slice', () => {
  it("gives the selected work item's row, a row by its key and whether the selected one is in Ready for review", () => {
    let shown: ScopeView | null = null;
    const list = listSlice(new Store(), ownOnly(true), { scope: () => shown });
    const ready = listRow(1);
    const other = listRow(2);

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

    it('shows one project at a time, the page\'s own first, marks the one whose rows are the operator\'s turn, and keeps the choice', () => {
      const { environments } = two({ on: true });
      const kept = new Map<string, string>();
      const storage = { read: (key: string) => kept.get(key) ?? null, write: (key: string, value: string) => void kept.set(key, value) };
      const list = listSlice(new Store(), environments, { scope: () => null }, () => null, storage);

      list.apply(OWN, { type: 'list', groups: [listGroup('progress', [listRow(1)])], header: project('acme') });
      list.apply(LAPTOP, { type: 'list', groups: [listGroup('review', [listRow(4, { stripe: 'turn' })])], header: project('home') });

      expect(list.projects()).toEqual([
        { key: 'acme', name: 'ACME', waiting: false },
        { key: 'home', name: 'HOME', waiting: true },
      ]);
      expect(list.project()).toBe('acme');
      expect(list.get().groups.flatMap((group) => group.rows.map(rowKey))).toEqual(['item:1']);
      expect(list.projectOf(LAPTOP.address)).toEqual({ key: 'home', name: 'HOME' });

      list.openProject('home');
      expect(list.get().groups.flatMap((group) => group.rows.map(rowKey))).toEqual(['item:env-b/4']);
      expect(kept.get(PROJECT_KEY)).toBe('home');
      expect(listSlice(new Store(), environments, { scope: () => null }, () => null, storage).project()).toBeNull();
    });

    it("lists every project an environment runs, shows the chosen one, and binds each environment that shows another to it", () => {
      const { environments } = two({ on: true });
      const kept = new Map<string, string>([[PROJECT_KEY, 'contoso']]);
      const storage = { read: (key: string) => kept.get(key) ?? null, write: (key: string, value: string) => void kept.set(key, value) };
      const list = listSlice(new Store(), environments, { scope: () => null }, () => null, storage);
      const catalog = [
        { key: 'acme', name: 'ACME', managedBy: null, waiting: false },
        { key: 'contoso', name: 'CONTOSO', managedBy: null, waiting: true },
      ];

      // Before the page chose there, the own environment shows its first project; the laptop runs acme alone.
      list.apply(OWN, { type: 'list', groups: [listGroup('progress', [listRow(1)])], header: project('acme'), projects: catalog });
      list.apply(LAPTOP, { type: 'list', groups: [listGroup('progress', [listRow(4)])], header: project('acme'), projects: [catalog[0]!] });

      expect(list.projects()).toEqual([
        { key: 'acme', name: 'ACME', waiting: false },
        { key: 'contoso', name: 'CONTOSO', waiting: true },
      ]);
      expect(list.project()).toBe('contoso');
      expect(list.binding(OWN.address)).toEqual(['contoso']);
      // The laptop runs none of the page's projects, so it is told to show none.
      expect(list.binding(LAPTOP.address)).toEqual(['contoso']);

      list.apply(OWN, { type: 'list', groups: [listGroup('progress', [listRow(2)])], header: project('contoso'), projects: catalog });
      list.apply(LAPTOP, { type: 'list', groups: [listGroup('progress', [])], header: { ...header(), project: null }, projects: [catalog[0]!] });
      expect([list.binding(OWN.address), list.binding(LAPTOP.address)]).toEqual([null, null]);
      expect(list.get().groups.flatMap((group) => group.rows.map(rowKey))).toEqual(['item:2']);
      expect(list.projectOf(LAPTOP.address)).toBeNull();
      expect(list.projects().map((one) => one.key)).toEqual(['acme', 'contoso']);

      // A click on another name shows it alone.
      list.openProject('acme');
      expect([list.binding(OWN.address), list.binding(LAPTOP.address)]).toEqual([['acme'], ['acme']]);
    });

    it('takes the header of the environment the project names as its manager, else one that names none, and says when they disagree', () => {
      const { environments } = two({ on: true });
      const list = listSlice(new Store(), environments, { scope: () => null });
      const laptopHeader = { ...project('acme', 'env-b'), autoStart: false };

      list.apply(OWN, { type: 'list', groups: [], header: project('acme', 'env-b') });
      list.apply(LAPTOP, { type: 'list', groups: [], header: laptopHeader });
      expect(list.managing()).toBe(LAPTOP.address);
      expect(list.get().header).toBe(laptopHeader);
      expect(list.managedTwice()).toBe(false);

      list.apply(OWN, { type: 'list', header: project('acme') });
      expect(list.managing()).toBe(OWN.address);
      expect(list.managedTwice()).toBe(true);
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

      expect(list.managing()).toBe(OWN.address);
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
      expect(list.get().header).toBe(ownHeader);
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
  });
});
