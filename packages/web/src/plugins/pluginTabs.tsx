// The plugins' work item tabs: one kind, `plugin`, that gives a tab per plugin whose page module adds one (`PluginPage.workItem`) and applies to
// the shown work item, as the link kind gives a tab per link. The plugin shown is kept apart from the tab choice, in the `pluginTab` slice.
import type { VNode } from 'preact';
import { MenuRow } from '../shell/menu.js';
import type { Store } from '../shell/store.js';
import { useSlice } from '../shell/store.js';
import { soon } from '../shell/soon.js';
import type { TabSetPart } from '../tabs/tabSets.js';
import { TabLabel, withClose } from '../tabs/strip.js';
import { FIT_REST } from '../tabs/tabs.js';
import type { TabKind, TabView } from '../tabs/tabs.js';
import { failureText, PluginBoundary } from './pluginPages.js';
import type { PluginPages, WorkItemTab, WorkItemTabItem, WorkItemTabProps } from './pluginPages.js';
import type { ListRow } from '../list/listState.js';

/** The kind's id, and the prefix of each tab's id and address (`t=plugin:<id>`). */
const KIND = 'plugin';
const PREFIX = `${KIND}:`;

/** A list row's work item as a plugin's tab sees it; null for a pool ticket's row, which has none. */
export function tabItemOf(row: ListRow): WorkItemTabItem | null {
  if (row.workItemId === null) return null;

  return {
    id: row.workItemId,
    title: row.title,
    project: row.project ?? null,
    ticket: { kind: row.sourceKind, key: row.ticket, url: row.url === '' ? null : row.url, ref: row.ref ?? null },
    playbook: row.standIn === true || row.playbook === '' ? null : row.playbook,
    links: row.links.map(({ label, url }) => ({ label, url })),
    branch: row.branch ?? null,
  };
}

/** What the plugins' tabs read and do. */
export interface PluginTabsInput {
  /** The operator chooses a tab (`TabPlaces.take`): true when its window was brought forward instead. */
  take(id: string): boolean;
  pages: Pick<PluginPages, 'workItemTabs' | 'starting' | 'failed' | 'get' | 'subscribe'>;
  /** The shown work item as its tab sees it, and the address of its environment; null with none, as under a pool ticket. */
  item(): WorkItemTabProps | null;
  /** Chooses the kind as the operator's choice and keeps it in the server (`TabCommands.pick`). */
  pick(kind: TabKind): void;
  /** Chooses the kind as no choice of the operator's (`TabCommands.choose`). */
  choose(kind: TabKind): void;
  /** Whether the kind is the column's or the conversation's choice, whose plugin the device keeps. */
  chosen(): boolean;
}

/** The plugins' tabs' kind, and its part of a work item's kept tabs (`TabSetPart`). */
export interface PluginTabs {
  readonly kind: TabKind;
  readonly tabs: TabSetPart;
}

interface Applying {
  readonly plugin: string;
  readonly tab: WorkItemTab;
  readonly error: string | null;
}

export function pluginTabs(store: Store, input: PluginTabsInput): PluginTabs {
  const slice = store.own<'pluginTab', string | null>('pluginTab', null);
  // Each plugin start (`<plugin> <run>`) whose `shows` threw: it gives no tab until its module starts again.
  const threw = new Set<string>();
  // The plugin and work item whose Tab threw (`<plugin> <address> <id>`), whose tab stays, showing why, while it is the tab chosen.
  let broke: string | null = null;
  // Whether the device's kept plugin, put back last, no longer applies (`TabKind.lapsed`).
  let lapsed = false;
  const at = (plugin: string, item: WorkItemTabProps): string => `${plugin} ${item.address} ${item.workItem.id}`;
  const fail = (plugin: string, run: number, error: unknown): void => {
    threw.add(`${plugin} ${run}`);
    // Recorded after the draw that asked, so no selector writes the store.
    soon(() => input.pages.failed(plugin, failureText(error)), 'A plugin tab failure');
  };

  /**
   * The plugins whose tab applies to the shown work item, in load order; one whose Tab threw only while it stays the tab chosen for that work
   * item, so its pane shows why.
   */
  const applying = (): Applying[] => {
    const item = input.item();

    if (item === null) return [];

    return input.pages.workItemTabs().flatMap(({ plugin, run, tab, error }): Applying[] => {
      if (threw.has(`${plugin} ${run}`)) return [];
      if (error !== null) return broke === at(plugin, item) && plugin === slice.get() && input.chosen() ? [{ plugin, tab, error }] : [];

      try {
        return tab.shows === undefined || tab.shows(item.workItem, item.address) === true ? [{ plugin, tab, error }] : [];
      } catch (thrown) {
        fail(plugin, run, thrown);
        return [];
      }
    });
  };
  /** Whether plugin `id` has a tab for the shown work item, or may have once its module, still starting, starts. */
  const offered = (id: string): boolean => input.item() !== null && (input.pages.starting(id) || applying().some((one) => one.plugin === id));
  const pluginOf = (t: string | null | undefined): string | null => (t != null && t.startsWith(PREFIX) && t.length > PREFIX.length ? t.slice(PREFIX.length) : null);

  const Pane = (): VNode | null => {
    const shown = useSlice(slice);

    useSlice(input.pages);

    const item = input.item();
    const one = shown === null ? undefined : applying().find((each) => each.plugin === shown);

    if (item === null || one === undefined) return null;
    if (one.error !== null) return <p class="error">{one.error}</p>;

    const { Tab } = one.tab;

    return (
      <PluginBoundary key={`${one.plugin} ${item.address} ${item.workItem.id}`} fallback={(message) => <p class="error">{message}</p>} failed={(message) => ((broke = at(one.plugin, item)), input.pages.failed(one.plugin, message))}>
        <Tab address={item.address} workItem={item.workItem} />
      </PluginBoundary>
    );
  };

  const kind: TabKind = {
    id: KIND,
    tabs: (context) =>
      applying().map(({ plugin, tab }): TabView => {
        const selected = context.shown === KIND && slice.get() === plugin;
        const press = (): void => {
          if (input.take(`${PREFIX}${plugin}`)) return;

          slice.set(plugin);
          input.pick(kind);
        };

        return {
          id: `${PREFIX}${plugin}`,
          fit: FIT_REST,
          selected,
          unread: false,
          closable: true,
          subject: plugin,
          label: tab.label,
          choose: press,
          tab: () =>
            withClose(
              <button class="tab-open" type="button" role="tab" data-plugin-tab={plugin} onClick={press} aria-selected={selected} tabindex={selected ? 0 : -1} data-tip={tab.label} aria-label={tab.label}>
                <span class={`codicon codicon-${tab.icon}`} aria-hidden="true"></span>
                <TabLabel label={tab.label} />
              </button>,
              'plugin',
              tab.label,
              selected,
              (focused) => context.close?.(`${PREFIX}${plugin}`, focused),
            ),
          row: () => <MenuRow note="" data={{ 'data-plugin-tab': plugin }} icon={tab.icon} label={tab.label} onClick={press} />,
        };
      }),
    shows: () => {
      const shown = slice.get();

      return shown !== null && offered(shown);
    },
    pane: { Pane, classes: () => ['plugin-tab-pane'] },
    open: (route) => {
      const plugin = pluginOf(route.t);

      if (plugin === null) return false;

      slice.set(plugin);
      input.choose(kind);
      return true;
    },
    route: () => ({ t: `${PREFIX}${slice.get() ?? ''}` }),
    routeOf: (tab) => ({ t: `${PREFIX}${tab.subject}` }),
    showLast: (tab) => {
      slice.set(tab.subject);
      input.choose(kind);
    },
    everyLayout: true,
    lapsed: () => lapsed,
    saved: {
      reopen: (t) => {
        const plugin = pluginOf(t);

        if (plugin === null || !offered(plugin)) return false;

        slice.set(plugin);
        return true;
      },
    },
  };

  return {
    kind,
    tabs: {
      valid: (set) => set['plugin'] === undefined || typeof set['plugin'] === 'string',
      keep: () => {
        const shown = slice.get();

        return shown !== null && input.chosen() ? { plugin: shown } : {};
      },
      // A kept plugin that no longer applies lapses, so the work item opens on the server's choice and the opening rules (`TabKind.lapsed`).
      restore: (set) => {
        const plugin = set['plugin'];

        lapsed = typeof plugin === 'string' && !offered(plugin);
        if (typeof plugin === 'string' && !lapsed) slice.set(plugin);
      },
    },
  };
}
