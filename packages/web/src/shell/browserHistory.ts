// The address and the browser's history: the address follows what the page shows and this
// device keeps it; the page shows what an address names at the start and on the browser's back and forward; and a phone's Back, its button or
// a swipe right, goes back to the list, or out of the worktree browser's worktree.
import type { HeldSessions } from '../console/heldSessions.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { Settings } from '../settings/settings.js';
import type { Pool } from '../tabs/linksFeature.js';
import type { TabChoice } from '../tabs/tabChoice.js';
import type { OpenedSlice } from '../tabs/tabs.js';
import { device } from './deviceStorage.js';
import { isPhone } from './layout.js';
import type { Opening } from './opening.js';
import type { PageLayoutSlice } from './pageLayout.js';
import type { PluginApps } from '../plugins/pluginApps.js';
import type { MainView } from './mainView.js';
import { CONVERSATION_ENTRY, conversationEntry, LIST_HASH, SETTINGS_HASH, parseRoute, ROUTE_KEY, routeHash, workHash, itemPlace, startRoute, viewEntry, viewState, worktreesEntry } from './route.js';
import type { Route, RoutingSlice } from './route.js';
import type { SelectCommands } from './selectCommands.js';
import type { SelectionSlice } from './selection.js';
import type { Frame } from './shell.js';
import type { WorktreeBrowser } from '../worktrees/worktreeBrowser.js';
import { browserBackPreview, swipeBack } from './swipeBack.js';
import { useLayoutEffect } from 'preact/hooks';
import { soon } from './soon.js';

/** What the browser's history reads of the page and the commands it calls. */
export interface BrowserHistoryOwners {
  readonly layout: Pick<PageLayoutSlice, 'wide' | 'listing' | 'workItemOpen' | 'chooseList'>;
  readonly selection: Pick<SelectionSlice, 'wanted' | 'wantedEnvironment' | 'start'>;
  /** The environments by the IDs a route names them by (environments.ts). */
  readonly environments: { routeId(address: string | null): string | null; byId(id: string): { readonly environment: { readonly address: string; readonly own: boolean } } | null };
  readonly session: Pick<SessionSlice, 'scope'>;
  readonly opened: Pick<OpenedSlice, 'item' | 'place'>;
  readonly routing: Pick<RoutingSlice, 'wait' | 'waiting'>;
  readonly selecting: Pick<SelectCommands, 'select'>;
  readonly pool: Pick<Pool, 'shown'>;
  /** The list header's New session draft in the conversation's place, which has no route either. */
  readonly cover?: { shown(): boolean };
  readonly held: Pick<HeldSessions, 'isOpen' | 'close' | 'subscribe' | 'canBack' | 'back'>;
  readonly settings: Pick<Settings, 'open' | 'isOpen' | 'canBack' | 'back' | 'requestClose' | 'subscribe'>;
  readonly choice: Pick<TabChoice, 'main' | 'side'>;
  readonly worktrees: Pick<WorktreeBrowser, 'isOpen' | 'get' | 'subscribe' | 'show' | 'close' | 'back'>;
  /** The plugins' apps, whose view has an address and, on a phone, a history entry of its own. */
  readonly apps: Pick<PluginApps, 'shown' | 'open' | 'close' | 'client' | 'subscribe'>;
  /** The opening the page draws; null with none. */
  opening(): Opening | null;
  /** Shows the tab the route waiting names for the work item shown (workItemTabs.ts). */
  routeTab(): void;
  /** Focuses the element `find` gives once the page has drawn the change a command made. */
  focusAfterDraw(find: () => HTMLElement | null): void;
}

export interface BrowserHistory {
  /** Back to the list on a phone, from the Back button or a swipe right, with the focus on the selected row. */
  back(): void;
  /** Switches to the work items list on a phone (from the bottom bar), closing Server and reconciling history entries. */
  showList(): void;
  /** The work item shown was deleted: a phone shows the list, as after Back, and neither Forward nor an installed app started again opens it. */
  deleted(workItemId: number, environmentId?: string | null): void;
  /**
   * The page's own environment listed the environments it is paired with, as each of its hellos does: a first route that named one of them shows
   * now, unless the page moved since, and Settings opens for a page started at `#settings`.
   */
  listed(): void;
  /** In the page's tree: puts the route of what it drew in the address and keeps it on this device, once the work item asked for shows. */
  Route(): null;
}

/**
 * Starts the page on the route the address names, or the one this device kept for an installed app started again with no hash, and follows
 * the browser's history until `signal` aborts; `hosts` are where a swipe right goes back.
 */
export function browserHistory(root: HTMLElement, hosts: Pick<Frame, 'list' | 'main' | 'side'>, owners: BrowserHistoryOwners, signal: AbortSignal): BrowserHistory {
  const { layout, selection, session, opened, routing, selecting, pool, held, settings, choice, worktrees, apps } = owners;
  const wanted = (): number | null => selection.wanted();
  /** The ID a route names the shown environment by, null for the page's own. */
  const wantedId = (): string | null => owners.environments.routeId(selection.wantedEnvironment());
  /** A work item's place in the routes: its environment's ID with its ID, so equal IDs of two environments differ. */
  const placeOf = (route: Pick<Route, 'w' | 'e'>): string => itemPlace(route.e ?? null, route.w ?? 0);
  // The tray's Open settings opens the page at `#settings`: Settings opens over the route this device kept once the page's own environment
  // answers, since it reads settings.json from there, and the address keeps no route for it.
  let settingsAsked = location.hash === SETTINGS_HASH;

  if (settingsAsked) {
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  }

  const firstRoute = startRoute(location.hash, device.read(ROUTE_KEY));

  // WebKit scrolls the document back to a history entry's offset on Back, which iOS lets move the page while its visual viewport is shorter
  // than the page; the page keeps its panes' places itself.
  history.scrollRestoration = 'manual';

  if (firstRoute.w !== null && isPhone() && !conversationEntry(history.state)) {
    // A phone that starts on a conversation puts the list's entry under it, so the browser's back goes to the list as after a row's click. A
    // reload of that entry keeps both and adds none.
    history.replaceState(null, '', LIST_HASH);
    history.pushState({ [CONVERSATION_ENTRY]: true }, '', routeHash(firstRoute));
  } else if (firstRoute.worktrees !== undefined && isPhone()) {
    // A phone that starts on the worktree browser puts the list's entry under the browser's, as opening it from the list does; the worktree's
    // entry comes once it is selected. A reload of the browser's entries keeps them and adds none.
    if (worktreesEntry(history.state) === null) {
      const environment = firstRoute.worktrees.environment;

      history.replaceState(null, '', LIST_HASH);
      history.pushState(viewState('worktrees', { path: null, environment: environment ?? null }), '', routeHash({ w: null, t: null, worktrees: { path: null, environment: environment ?? null } }));
    }
  } else {
    // Outside the phone's layout the mark means nothing, and Back would take an entry from before the page.
    if (!isPhone() && (conversationEntry(history.state) || viewEntry(history.state) !== null)) {
      history.replaceState(null, '');
    }

    if ((firstRoute.w !== null || firstRoute.worktrees !== undefined) && location.hash !== routeHash(firstRoute)) {
      history.replaceState(history.state, '', routeHash(firstRoute));
    }
  }

  /** The route for what the page shows: its work item, and the part of the address of the kind whose pane shows, the column's on a wide page, else the conversation pane's (route.ts). */
  const routeOf = (): Route => {
    const tab = layout.wide() ? choice.side() : choice.main();
    return { w: wanted(), e: wantedId(), ...tab.route() };
  };
  /** The hash last kept. */
  let keptRoute: string | null = null;
  /** The address the page keeps for what it shows: its route's hash, the phone's list, or none while it keeps the one it has. */
  const routeNow = (): string | null => {
    // Until Back's step back lands, the conversation's entry keeps its route, for the browser's forward. A pool ticket, New session's draft, Server, or Settings shown has no route, so
    // the address stays its work item's.
    if (backPending || viewBackPending || worktreesBackPending || pool.shown() !== null || owners.cover?.shown() === true || held.isOpen() || settings.isOpen()) {
      return null;
    }

    if (worktrees.isOpen()) {
      return routeHash({ w: null, t: null, worktrees: { path: worktrees.get().selected, environment: worktrees.get().environment } });
    }

    if (apps.shown() !== null) {
      const client = apps.client();

      return routeHash({ w: null, t: null, app: { id: apps.shown()!, environment: client.environment.own ? null : owners.environments.routeId(client.environment.address) } });
    }

    if (layout.listing()) {
      return LIST_HASH;
    }

    // No work item: none to come back to.
    const waiting = routing.waiting() !== null || (wanted() !== null && (owners.opening() !== null || session.scope()?.workItemId !== wanted()));

    return waiting ? null : routeHash(routeOf());
  };
  const keep = (hash: string | null): void => {
    // The phone's list is `#list` in the address, so a reload shows the list; the device keeps the work item it showed, for an installed app.
    if (hash === LIST_HASH) {
      if (routed(location.hash)) {
        history.replaceState(history.state, '', LIST_HASH);
      }

      keptRoute = null;
      return;
    }

    if (hash === null || hash === keptRoute) {
      return;
    }

    keptRoute = hash;

    // The worktree browser's and an app's address is the address's alone; the device keeps the work item it showed, for an installed app.
    if (parseRoute(hash).worktrees !== undefined || parseRoute(hash).app !== undefined) {
      if (location.hash !== hash) {
        history.replaceState(history.state, '', hash);
      }

      return;
    }

    if ((wanted() !== null || /[#&]h=/.test(location.hash) || parseRoute(location.hash).worktrees !== undefined) && location.hash !== hash) {
      history.replaceState(history.state, '', hash);
    }

    // Refused: kept in the address only.
    device.write(ROUTE_KEY, hash);
  };
  const keepRoute = (): void => keep(routeNow());
  /** Whether an address names a work item or the worktree browser, which the phone's list replaces. */
  const routed = (hash: string): boolean => {
    const route = parseRoute(hash);

    return route.w !== null || route.worktrees !== undefined;
  };
  const back = (): void => {
    if (settings.isOpen()) {
      if (settings.canBack()) {
        settings.back();
        return;
      }

      if (settings.requestClose() && viewEntry(history.state) === 'settings' && !viewBackPending) {
        viewBackPending = true;
        history.back();
      }

      return;
    }

    // Out of the worktree shown, then out of the browser; their history entries follow (`syncWorktrees`).
    if (worktrees.isOpen()) {
      if (worktrees.get().selected !== null) {
        worktrees.back();
      } else {
        worktrees.close();
      }

      return;
    }

    if (held.canBack()) {
      held.back();
      return;
    }

    if (held.isOpen() || apps.shown() !== null) {
      const view = viewEntry(history.state);

      if (held.isOpen()) held.close(true);
      else apps.close();

      if (view !== null && view !== 'settings' && !viewBackPending) {
        viewBackPending = true;
        history.back();
      }

      return;
    }

    layout.chooseList(true);
    owners.focusAfterDraw(() => hosts.list.querySelector<HTMLElement>('.row.selected'));

    // The conversation's history entry goes with it, so the browser's back from the list leaves the page as before.
    if (conversationEntry(history.state) && !backPending) {
      backPending = true;
      history.back();
    }
  };
  const showList = (): void => {
    const wasOverlay = viewEntry(history.state) !== null;
    const wasConversation = conversationEntry(history.state);

    if (held.isOpen()) {
      held.close(false);
    }

    apps.close();
    layout.chooseList(true);
    owners.focusAfterDraw(() => hosts.list.querySelector<HTMLElement>('.row.selected'));

    if (wasOverlay && !backPending) {
      backPending = true;
      toListPending = true;
      viewBackPending = true;
      history.back();
    } else if (wasConversation && !backPending) {
      backPending = true;
      history.back();
    }
  };
  /** Steps back from the conversation's entry, which no longer names a work item, so Forward lands on the list. */
  const dropConversationEntry = (): void => {
    history.replaceState(null, '', LIST_HASH);
    backPending = true;
    history.back();
  };
  /** The work items deleted while this page showed them, whose conversation entries open nothing. */
  const gone = new Set<string>();
  /** Whether a history entry is a conversation's entry for a deleted work item. */
  const goneEntry = (state: unknown): boolean => conversationEntry(state) && gone.has(placeOf(parseRoute(location.hash)));
  /** A work item deleted under Settings or Server left the list showing over its conversation's entry, which goes once they close. */
  const afterOverlay = (state: unknown): void => {
    if (goneEntry(state) && !backPending) {
      dropConversationEntry();
    }
  };
  const deleted = (workItemId: number, environmentId: string | null = wantedId()): void => {
    const place = placeOf({ w: workItemId, e: environmentId });

    gone.add(place);

    if (placeOf(parseRoute(device.read(ROUTE_KEY) ?? '')) === place) {
      device.remove(ROUTE_KEY);
    }

    if (!isPhone()) {
      return;
    }

    layout.chooseList(true);
    owners.focusAfterDraw(() => hosts.list.querySelector<HTMLElement>('.row.selected'));

    // Under Settings or Server the entry is theirs; the conversation's goes once they close (afterOverlay).
    if (conversationEntry(history.state) && !backPending) {
      dropConversationEntry();
    }
  };
  /** Whether Back's `history.back()` has not landed yet. */
  let backPending = false;
  /** Whether `showList()` is popping an overlay entry and should also pop a conversation entry beneath it. */
  let toListPending = false;
  /** Whether Server's or Settings' `history.back()` has not landed yet. */
  let viewBackPending = false;
  /** The address of Server's or Settings' entry: the one under it, the work item's or the list's in the worktree browser's place. */
  const overlayHash = (): string =>
    parseRoute(location.hash).worktrees === undefined ? location.hash || LIST_HASH : wanted() !== null && layout.workItemOpen() ? workHash(wanted()!, wantedId()) : LIST_HASH;
  /** Whether the worktree browser's `history.back()` has not landed yet. */
  let worktreesBackPending = false;
  /**
   * On a phone, the worktree browser's history entries follow what it shows: opening it pushes its list's entry (or replaces Server's or
   * Settings'), and a worktree selected pushes one over it, so the browser's back steps out of the worktree, then closes the browser; leaving the
   * worktree from the page steps back over its entry. Its entries left under another view's are stepped over on the way back (popstate).
   */
  const syncWorktrees = (): void => {
    if (!isPhone() || !worktrees.isOpen() || backPending || viewBackPending || worktreesBackPending) {
      return;
    }

    const { selected, environment } = worktrees.get();
    // Each entry names the environment the browser shows, so back, forward and a reload show the same computer's worktrees.
    const entryOf = (path: string | null) => viewState('worktrees', { path, environment });
    const hashOf = (path: string | null): string => routeHash({ w: null, t: null, worktrees: { path, environment } });
    let top = worktreesEntry(history.state);

    if (top === null) {
      if (viewEntry(history.state) !== null) {
        history.replaceState(entryOf(null), '', hashOf(null));
      } else {
        history.pushState(entryOf(null), '', hashOf(null));
      }

      top = { path: null };
    } else if (top.path === null && (top.environment ?? null) !== environment) {
      history.replaceState(entryOf(null), '', hashOf(null));
    }

    if (selected !== null && (top.path !== selected || (top.environment ?? null) !== environment)) {
      const entry = entryOf(selected);
      const hash = hashOf(selected);

      if (top.path === null) {
        history.pushState(entry, '', hash);
      } else {
        history.replaceState(entry, '', hash);
      }
    } else if (selected === null && top.path !== null) {
      worktreesBackPending = true;
      history.back();
    }
  };

  signal.addEventListener(
    'abort',
    worktrees.subscribe((next, before) => {
      if (next.open === before.open && next.selected === before.selected && next.environment === before.environment) {
        return;
      }

      if (next.open) {
        syncWorktrees();
      } else if (before.open && isPhone()) {
        // Closed from the page, as by Work: its entries go once any view it closed for has added its own.
        soon(() => {
          if (!signal.aborted && !worktrees.isOpen() && isPhone() && worktreesEntry(history.state) !== null && !backPending && !viewBackPending && !worktreesBackPending) {
            worktreesBackPending = true;
            history.back();
          }
        });
      }
    }),
  );
  /** On a phone, a view opening pushes its history entry, or replaces another view's, so the browser's back closes it. */
  const enterView = (view: MainView): void => {
    if (!isPhone() || viewEntry(history.state) === view) {
      return;
    }

    if (viewEntry(history.state) === null) {
      history.pushState(viewState(view), '', location.hash || LIST_HASH);
    } else {
      history.replaceState(viewState(view), '', overlayHash());
    }
  };

  signal.addEventListener('abort', held.subscribe((next, before) => next.open && !before.open && enterView('task-manager')));
  signal.addEventListener('abort', apps.subscribe((next, before) => next !== null && next.id !== before?.id && enterView(`app:${next.id}`)));
  // Settings also drills up on the browser's back, and closing it directly (X, Escape, Save, Discard) pops its entry once any synchronous
  // tab-switch handler has run.
  signal.addEventListener(
    'abort',
    settings.subscribe((next, before) => {
      if (next.open && !before.open) {
        enterView('settings');
      } else if (!next.open && before.open && isPhone() && viewEntry(history.state) === 'settings') {
        soon(() => {
          if (!signal.aborted && !settings.isOpen() && isPhone() && viewEntry(history.state) === 'settings' && !viewBackPending && !backPending) {
            viewBackPending = true;
            history.back();
          }
        });
      }
    }),
  );
  /**
   * Shows what a route names (route.ts), at the start and on the browser's back and forward or an address edited by hand, never on a `tabs`
   * event: its work item, opened as a row's click opens it, then, once that work item shows, its tab (`routeTab`). At the start the stream is
   * not open yet, so the work item opens once it is.
   */
  const applyRoute = (route: Route, cause: 'start' | 'popstate'): void => {
    const named = route.worktrees !== undefined ? (route.worktrees.environment ?? null) : route.app !== undefined ? (route.app.environment ?? null) : (route.e ?? null);

    // An environment the page's own environment lists is reached only after its first `hello`, which applies the first route then (`listed`).
    unreached = cause === 'start' && named !== null && owners.environments.byId(named) === null ? route : null;

    if (unreached !== null) {
      return;
    }

    if (route.worktrees !== undefined) {
      apps.close();
      worktrees.show(route.worktrees.path, route.worktrees.environment ?? null);
      return;
    }

    worktrees.close();

    if (route.app !== undefined) {
      const environment = route.app.environment == null ? null : owners.environments.byId(route.app.environment);

      apps.open(route.app.id, environment === null || environment.environment.own ? null : environment.environment.address);
      return;
    }

    apps.close();

    // Another environment's work item opens only in an environment this page reaches.
    const environment = route.e == null ? null : owners.environments.byId(route.e);

    if (route.w === null || (route.e != null && environment === null)) {
      return;
    }

    const address = environment === null || environment.environment.own ? null : environment.environment.address;

    routing.wait(route);

    if (cause === 'start') {
      selection.start(route.w, address);
    } else if (route.w === wanted() && address === selection.wantedEnvironment() && session.scope()?.workItemId === route.w && opened.place() === placeOf({ w: route.w, e: wantedId() }) && owners.opening() === null) {
      owners.routeTab();
      keepRoute();
    } else {
      void selecting.select(route.w, null, false, address);
    }
  };

  // The browser's back, as Android's back button, leaves a phone's conversation as Back does, and its forward opens it again at its route; the
  // list's entry is `#list`. Outside the phone's layout opening a work item adds no entry (the operator's decision), so only an address edited
  // by hand moves the page, to its route.
  window.addEventListener(
    'popstate',
    (event) => {
      unreached = null;

      const left = backPending;
      const leftToList = toListPending;
      const leftView = viewBackPending;
      const leftWorktrees = worktreesBackPending;

      backPending = false;
      toListPending = false;
      viewBackPending = false;
      worktreesBackPending = false;

      if (!isPhone()) {
        if (location.hash !== keptRoute) {
          applyRoute(parseRoute(location.hash), 'popstate');
        }

        return;
      }

      const browsed = worktreesEntry(event.state);

      // The browser's entries the page is leaving, by Work or closing the browser from the page: stepped over, as the step that came here.
      if (browsed !== null && !worktrees.isOpen() && (leftToList || leftWorktrees)) {
        backPending = left;
        toListPending = leftToList;
        viewBackPending = leftView;
        worktreesBackPending = leftWorktrees;
        history.back();
        return;
      }

      if (leftToList) {
        const listing = !layout.workItemOpen();

        if (listing && conversationEntry(event.state)) {
          backPending = true;
          history.back();
          return;
        }

        keptRoute = null;

        if (listing) {
          history.replaceState(history.state, '', LIST_HASH);
        }

        return;
      }

      // Back from a Settings or Server page shows its navigation first, keeping the view's entry, whatever entry lies under it.
      if (settings.isOpen() && viewEntry(event.state) !== 'settings' && settings.canBack()) {
        history.pushState(viewState('settings'), '', overlayHash());
        settings.back();
        return;
      }

      if (held.canBack() && viewEntry(event.state) !== 'task-manager') {
        history.pushState(viewState('task-manager'), '', overlayHash());
        held.back();
        return;
      }

      // Back or forward to the browser's entry, as from Server, Settings or a work item that took its place, opens it again there.
      if (browsed !== null && !worktrees.isOpen()) {
        if (settings.isOpen()) {
          if (!settings.requestClose(() => worktrees.show(browsed.path, browsed.environment ?? null))) {
            history.pushState(viewState('settings'), '', overlayHash());
          }
        } else {
          worktrees.show(browsed.path, browsed.environment ?? null);
        }

        return;
      }

      if (leftView) {
        afterOverlay(event.state);
        return;
      }

      // A worktree selected again before the step back out of the last landed gets its entry again; once the browser closed, the entry landed
      // on shows as any other.
      if (leftWorktrees && worktrees.isOpen()) {
        syncWorktrees();
        return;
      }

      if (settings.isOpen() && viewEntry(event.state) !== 'settings') {
        if (!settings.requestClose()) {
          history.pushState(viewState('settings'), '', location.hash || LIST_HASH);
        } else {
          afterOverlay(event.state);
        }

        return;
      }

      if (held.isOpen() && viewEntry(event.state) !== 'task-manager') {
        held.close(true);
        afterOverlay(event.state);
        return;
      }

      if (apps.shown() !== null && viewEntry(event.state) !== `app:${apps.shown()}`) {
        apps.close();
        afterOverlay(event.state);
        return;
      }

      // Forward to an app's entry opens it again, in the environment its address names.
      if (viewEntry(event.state)?.startsWith('app:') === true && apps.shown() === null) {
        applyRoute(parseRoute(location.hash), 'popstate');
        return;
      }

      // Back out of a worktree shows the browser's list, and Back from it closes the browser; forward selects the worktree again.
      if (worktrees.isOpen()) {
        if (browsed !== null) {
          worktrees.show(browsed.path, browsed.environment ?? null);
          return;
        }

        // Closed, the page shows the entry landed on, a work item's as after a reload on the browser's address.
        worktrees.close();
      }

      const listing = !layout.workItemOpen();

      // A row opened before Back's own step back landed gets its entry again.
      if (left) {
        keptRoute = null;

        if (listing) {
          history.replaceState(history.state, '', LIST_HASH);
        } else {
          history.pushState({ [CONVERSATION_ENTRY]: true }, '', wanted() === null ? LIST_HASH : workHash(wanted()!, wantedId()));
          keepRoute();
        }

        return;
      }

      // Forward to a deleted work item's conversation stays on the list.
      if (goneEntry(event.state)) {
        history.replaceState(null, '', LIST_HASH);
        return;
      }

      if (conversationEntry(event.state)) {
        layout.chooseList(false);
        applyRoute(parseRoute(location.hash), 'popstate');
        return;
      }

      history.replaceState(history.state, '', LIST_HASH);

      if (!listing) {
        back();
      }
    },
    { signal },
  );
  // The first route, while it names an environment the page does not reach yet.
  let unreached: Route | null = null;

  applyRoute(firstRoute, 'start');
  // A swipe right over a phone's conversation goes back, while no menu, dialog or Settings lies over it. A menu's being open is its own
  // component's state, in no slice, so the page reads what is drawn over the conversation.
  signal.addEventListener(
    'abort',
    swipeBack({
      root,
      host: hosts.main,
      under: hosts.side,
      enabled: () => isPhone() && !settings.isOpen() && (!layout.listing() || held.isOpen() || apps.shown() !== null || (worktrees.isOpen() && worktrees.get().selected !== null)) && document.querySelector('.menu, [role="menu"], [role="listbox"]:not([hidden]), .dialog-backdrop, .settings-backdrop') === null,
      back,
      reducedMotion: () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      nativeEdgeBack: () => browserBackPreview(navigator.userAgent, navigator.platform, navigator.maxTouchPoints, history.length),
    }),
  );

  return {
    back,
    showList,
    deleted,
    // Unless the operator opened something meanwhile.
    listed: (): void => {
      const pending = unreached;

      if (settingsAsked) {
        settingsAsked = false;
        settings.open();
      }

      if (pending !== null && selection.wanted() === null && !worktrees.isOpen()) {
        applyRoute(pending, 'start');
      }
    },
    Route: () => {
      const hash = routeNow();

      useLayoutEffect(() => keep(hash), [hash]);
      return null;
    },
  };
}
