// The tab choice's commands: the tab each pane shows (`TabChoice`, which the page's tab kinds register into
// once built), choosing, showing and closing a tab, and the tab kept for the shown work item in the server for every device. Its `savedTabs`
// slice holds the tabs the server keeps for the shown work item, from its `hello` and each `tabs` event, with this page's choice over them
// until the server echoes it. Only this module writes it.
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import type { PageTabs } from '@volant/shared/routes/tabRoutes';
import { PAGE_TABS } from '@volant/shared/routes/tabRoutes';
import type { Route as Declared } from '@volant/shared/routes/route';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Route } from '../shell/route.js';
import { inTabWindow } from '../shell/tabWindow.js';
import { listeners } from '../shell/listeners.js';
import type { Store } from '../shell/store.js';
import type { Pool } from './linksFeature.js';
import { tabChoice } from './tabChoice.js';
import type { TabPlaces, TabWindow } from './tabPlaces.js';
import type { TabChoice, TabKindSet } from './tabChoice.js';
import { stripTabs } from './tabs.js';
import type { TabKind, TabView } from './tabs.js';

/**
 * The tabs the server keeps for a work item (`page-tabs`): the tab kept as the operator's choice for every device, null for none, and the artifact
 * tabs closed on every device, with the `opId` of this page's request a `tabs` event answers.
 */
export interface SavedTabs {
  readonly workItemId: number;
  readonly tab: PageTabs['tab'];
  readonly closed: readonly Readonly<PageTabs['closed'][number]>[];
  readonly opId?: string;
}

/** What the tab choice is given from outside the page's state. */
export interface TabPorts {
  readonly store: Store;
  /** Calls a declared route (call.ts) with the page key. */
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  /** The conversation's head and the column's, which hold the strips. */
  readonly head: HTMLElement;
  readonly detailHead: HTMLElement;
  /** Focuses the element `find` gives once the page has drawn its pending change. */
  focusAfterDraw(find: () => HTMLElement | null): void;
  /** Which tabs are not in the strip. */
  readonly places: Pick<TabPlaces, 'out' | 'close' | 'move' | 'take' | 'onReturn'>;
  /** Opens a tab of the shown work item in a window of its own; null where the browser gives none. */
  openTabWindow(tab: Pick<Route, 't' | 'with'>): TabWindow | null;
  /** The address's hash for a tab of the shown work item. */
  hashOf(tab: Pick<Route, 't' | 'with'>): string;
}

/**
 * The owners the tab choice reads: the layout, whose column has its own place or is maximized and whose phone's list covers the panes; the scope
 * shown; the work item opening under its placeholder; and, built after it, the pool ticket that covers the work item and that a chosen tab ends.
 */
export interface TabOwners {
  readonly layout: Pick<PageLayoutSlice, 'wide' | 'maximized' | 'listing'>;
  readonly session: { scope(): ScopeView | null };
  readonly selection: Pick<SelectionSlice, 'placeholder'>;
  readonly parts: () => { readonly links: { readonly pool: Pick<Pool, 'end' | 'shown'> } };
}

/** Adds the `savedTabs` slice to the store and gives the tab choice's commands and selectors; `register` takes the page's tab kinds. */
export function tabCommands({ store, callRoute, head, detailHead, focusAfterDraw, places, openTabWindow, hashOf }: TabPorts, { layout, session, selection, parts }: TabOwners) {
  const slice = store.own<'savedTabs', SavedTabs | null>('savedTabs', null);
  /** What runs after each change of the tab choice (`subscribeChoice`), which owners built before the tab kinds subscribe to. */
  const choosing = listeners<[]>();
  /** What runs when a feature's own choice ends (`clearChoices`). */
  const clearing = listeners<[]>();
  const clearChoices = (): void => clearing.run();
  let registered: { choice: TabChoice; kinds: readonly TabKind[] } | null = null;
  const kinds = (): { choice: TabChoice; kinds: readonly TabKind[] } => {
    if (registered === null) {
      throw new Error('The tab kinds are not registered.'); // not UI text: a programming error
    }

    return registered;
  };
  const choice = (): TabChoice => kinds().choice;
  /** The kind whose pane shows: the column's on a wide page, else the conversation pane's. */
  const shown = (): TabKind => (layout.wide() ? choice().side() : choice().main());
  /** The kind whose pane the page shows now: `shown`, but null with no work item, while one opens, under a pool ticket and under the phone's list. */
  const showing = (): TabKind | null =>
    session.scope() === null || selection.placeholder() !== null || parts().links.pool.shown() !== null || layout.listing() ? null : shown();
  /** The strip host shown. */
  const strip = (): HTMLElement => (layout.wide() ? detailHead : head);
  /** Gives a kind's tab the focus once drawn. */
  const focusTab = (kind: TabKind): void => focusAfterDraw(() => strip().querySelector<HTMLElement>(`[data-side="${kind.id}"], [data-tab="${kind.id}"]`));
  /** The work item's tabs: those in the strip shown, or with `every` those out of it too. */
  const tabsNow = (every = false) =>
    stripTabs({ shown: shown().id, layout: layout.wide() ? 'wide' : 'narrow', pick: pickNamed, close: (id, focused) => closeTab(id, focused) }, kinds().kinds).filter((one) => every || !places.out(one.id));
  /** The operator chooses a tab: true when it is in a window, which comes forward, showing `tab` when given (`TabPlaces.take`). */
  const take = (id: string, tab?: Pick<Route, 't' | 'with'>): boolean => places.take(id, tab === undefined ? undefined : hashOf(tab));
  /** Shows a fixed tab as the operator's choice, and keeps it in the server; its tab takes the focus with `focus`. */
  const pick = (kind: TabKind, focus = false): void => {
    if (!choose(kind)) return;
    clearChoices();
    saveTab();

    if (focus) focusTab(kind);
  };
  /** A fixed tab pressed, in the column's strip or the conversation's: its kind opens its own way (`TabKind.select`), else is picked. */
  const pickNamed = (id: string): void => {
    const kind = choice().named(id);

    if (kind?.select !== undefined) kind.select();
    else if (kind !== null) pick(kind);
  };
  /** Chooses a kind's tab; false when it is in a window, which comes forward in its place. A kind of several tabs takes its own first. */
  const choose = (kind: TabKind): boolean => {
    const tab = kind.tabs({ shown: kind.id, layout: 'wide', pick: pickNamed }).find((one) => one.selected && one.subject === '');

    if (tab !== undefined && take(tab.id)) return false;

    // A tab chosen is the work item's, which shows again in a pool ticket's place.
    parts().links.pool.end();
    choice().choose(kind);
    return true;
  };
  /**
   * Keeps the operator's choice of Console or an artifact for the open work item in the server, for every device; History or Browser chosen keeps no
   * tab, so the work item opens by the opening rules again (`openTabs`).
   */
  const saveTab = (): void => {
    const workItemId = session.scope()?.workItemId ?? null;
    const kind = shown();

    // A tab the server does not keep, as Changes, lasts as long as the page shows the work item; a tab window keeps none.
    if (inTabWindow() || workItemId === null || kind.saved === undefined) {
      return;
    }

    const tab = kind.saved === 'clears' ? null : kind.route().t;
    const saved = slice.get();

    // Over the server's until its echo (`tabs`), so the work item's tabs opened meanwhile open on it.
    if (saved?.workItemId === workItemId) {
      slice.set({ ...saved, tab });
    }

    void callRoute(PAGE_TABS, { workItemId, tab });
  };
  /** Chooses the opened work item's tabs by the opening rules (`TabChoice.open`), from the tab the server keeps for it. */
  const openTabs = (): void => {
    clearChoices();

    const saved = slice.get();

    choice().open(saved?.workItemId === session.scope()?.workItemId ? saved?.tab : null);
  };

  /**
   * Closes tabs with close marks: History, links, artifacts or files, each through its kind. Closing the tab shown chooses `keep`, as the tab
   * whose menu closed the others; without it, it shows the closed tab's neighbor in the strip, the one before it, else the one after it, or with
   * none `sideFallback` on a wide page and the conversation on a narrow one; closing others changes nothing else. A neighbor shown is no choice
   * of the operator's, so it posts no `page-tabs`; only an artifact's close is kept, for every device. The focus goes to the tab shown when a
   * closed tab showed or had the focus (`focused`).
   */
  const closeTabs = (ids: readonly string[], keep: Pick<TabView, 'choose'> | null = null, focused = false): void =>
    leave(ids, keep, focused, (tab) => (tab.kind.close === undefined ? places.close(tab.id) : tab.kind.close(tab)));
  /**
   * With no neighbor to show: the conversation on a narrow page; on a wide one the column's fallback while its tab is in the strip, else another
   * tab left in it, else the empty panel.
   */
  const showRest = (): void => {
    const fallback = layout.wide() ? choice().sideFallback() : choice().home;
    const last = fallback === choice().empty ? tabsNow().find((one) => one.kind.showLast !== undefined) : undefined;

    if (last === undefined) choose(fallback);
    else last.kind.showLast?.(last);
  };
  /** Takes tabs out of the strip by `out`, and shows another tab in place of the one shown, as `closeTabs` says. */
  const leave = (ids: readonly string[], keep: Pick<TabView, 'choose'> | null, focused: boolean, out: (tab: TabView & { readonly kind: TabKind }) => void): void => {
    const leaving = new Set(ids);
    // A kind without `show`, as Changes, Files or the Console, is never the neighbor shown.
    const tabs = tabsNow().filter((one) => one.closable && (leaving.has(one.id) || one.kind.show !== undefined));
    const at = tabs.findIndex((one) => one.selected && leaving.has(one.id));

    for (const tab of tabs) {
      if (leaving.has(tab.id)) out(tab);
    }

    if (at !== -1) {
      const stays = (one: TabView): boolean => !leaving.has(one.id);
      const next = tabs.slice(0, at).filter(stays).at(-1) ?? tabs.slice(at + 1).find(stays);

      if (keep !== null) {
        keep.choose();
      } else if (next === undefined) {
        showRest();
      } else {
        next.kind.show?.(next);
      }
    }

    if (at !== -1 || focused) {
      focusAfterDraw(() => strip().querySelector<HTMLElement>('.tabs [role="tab"][aria-selected="true"]'));
    }
  };
  const closeTab = (id: string, focused = false): void => closeTabs([id], null, focused);

  /** The address's part of the tab of the strip shown that `id` names; null for the conversation's, which no tab window shows. */
  const routeOf = (id: string): Pick<Route, 't' | 'with'> | null => {
    const tab = tabsNow().find((one) => one.id === id);

    return tab === undefined || tab.kind === choice().home ? null : (tab.kind.routeOf?.(tab) ?? tab.kind.route());
  };

  /** Moves a tab to a window of its own, which stands in for it until it closes; with no window, the tab stays. */
  const toWindow = (id: string): void => {
    const route = routeOf(id);
    const opened = route === null ? null : openTabWindow(route);

    if (opened !== null && !inTabWindow()) leave([id], null, false, () => places.move(id, opened));
  };

  // A tab back from its window shows again only where the panel is empty.
  places.onReturn((back) => {
    if (registered === null || !layout.wide() || showing() !== choice().empty) return;

    const tab = tabsNow().find((one) => back(one.id));

    (tab?.kind.show ?? tab?.kind.showLast)?.(tab!);
  });

  return {
    /** Builds the choice of the page's tab kinds, given in strip order, once they are built; the page reads the choice for its draw. */
    register(set: TabKindSet): TabChoice {
      const built = tabChoice(set, layout, store, places.out);

      registered = { choice: built, kinds: set.kinds };
      built.subscribe(() => choosing.run());
      return built;
    },

    // ---- Selectors ----
    shown,
    showing,
    /** The column's tab where no other applies (`TabChoice.sideFallback`). */
    sideFallback: (): TabKind => choice().sideFallback(),
    /** Whether the conversation itself shows: its tab, with no maximized column over it. */
    homeShown: (): boolean => choice().homeShown() && !layout.maximized(),
    /** Whether the conversation's tab is the one chosen, under a maximized column or not. */
    homeChosen: (): boolean => choice().homeShown(),
    /** The tabs the server keeps for the shown work item; null before a `hello` with a work item. */
    saved: (): SavedTabs | null => slice.get(),
    /** Runs `listener` after each change of the tab choice's `tabChoice` slice, until the returned function is called. */
    subscribeChoice: choosing.subscribe,
    /** Runs `listener` each time a feature's own choice ends (`clearChoices`), until the returned function is called. */
    subscribeClear: clearing.subscribe,

    // ---- Commands ----
    /** Chooses a tab of the column or of the conversation (`TabChoice.choose`). */
    choose: (kind: TabKind): void => void choose(kind),
    /**
     * Shows a kind's tab. Asked for from a menu (`menu`), it is a tab the page chose (`clearChoices`) and its tab takes the focus once drawn.
     */
    show(kind: TabKind, menu = false): void {
      if (!choose(kind)) return;

      if (menu) {
        clearChoices();
        focusTab(kind);
      }
    },
    /** Runs `change`, which shows a kind's tab as the column's fallback, keeping what chose the tabs as it was. */
    asFallback(change: () => void): void {
      const by = choice().by;

      change();
      choice().by = by;
    },
    /** Chooses the tab of a kind that opens one of its documents; the page draws once the kind's own state changes. */
    open(kind: TabKind): void {
      choose(kind);
    },
    /** Makes `to` the column's choice in place of `from`, as on a narrow page, without changing what shows; false when `from` was not its choice. */
    replaceColumn: (from: TabKind, to: TabKind): boolean => choice().replaceColumn(from, to),
    /** Shows the conversation's tab as the operator's choice, as for a link to a card or files dropped on another tab. */
    showHome(): void {
      choose(choice().home);
      clearChoices();
      saveTab();
    },
    /** Shows a fixed tab of the column's strip or the conversation's as the operator's choice, and keeps it in the server. */
    pick,
    pickNamed,
    /**
     * Ends a feature's own choice, as the artifact chosen: the page chose a work item, a session or a tab other than through the feature's own
     * tabs, or opened a work item's tabs anew.
     */
    clearChoices,
    /** Where the column folds into the conversation's strip, shows the conversation's tab, or the kind that opens in its place (`TabChoice.fold`). */
    fold: (): void => choice().fold(),
    saveTab,
    closeTab,
    closeTabs,
    routeOf,
    take,
    toWindow,
    /** Whether a tab is not in the strip. */
    out: places.out,
    /** Every tab of the work item, in the strip or not. */
    every: () => tabsNow(true),
    /**
     * Closes the selected tab of the strip shown when it has a close mark (`closeTab`), as Ctrl+W in the installed app; does nothing while the page
     * shows no work item's tabs or when the selected tab has no close mark.
     */
    closeShown(): void {
      const tab = showing() === null ? undefined : tabsNow().find((one) => one.selected && one.closable);

      if (tab !== undefined) {
        closeTab(tab.id);
      }
    },
    openTabs,
    /**
     * A kind whose tabs came late, as the link tabs once the extension answers, while the operator chose no tab: tabs the opening rules chose are
     * chosen again, and tabs kept or routed keep the column's tab, but where the column folds the page shows the tab every opening shows there.
     */
    ready(): void {
      const by = choice().by;

      if (by === 'rules') {
        openTabs();
      } else if (by === 'kept' && !layout.wide()) {
        choice().fold();
      }
    },

    // ---- Writes ----
    /** Takes one event of the stream; `scope` is the page's scope before it, whose work item's `tabs` events it takes. */
    apply(event: PageEvent, scope: ScopeView | null): void {
      if (event.type === 'hello') {
        slice.set(event.scope?.workItemId == null ? null : { workItemId: event.scope.workItemId, tab: event.tabs?.tab ?? null, closed: event.tabs?.closed ?? [] });
      } else if (event.type === 'tabs' && event.workItemId === scope?.workItemId) {
        slice.set({ workItemId: event.workItemId, tab: event.tabs.tab, closed: event.tabs.closed, ...(event.opId === undefined ? {} : { opId: event.opId }) });
      }
    },
  };
}

export type TabCommands = ReturnType<typeof tabCommands>;
