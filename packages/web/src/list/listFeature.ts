// The list: its groups and rows, the list's focus and Tab stop, each row's menu, its controls and their forms, and the
// drawer it is outside the phone's layout. The page reaches it through what `listFeature` returns.
import { inTabWindow } from '../shell/tabWindow.js';
import { t } from '../language/pageTexts.js';
import { mainViews } from '../shell/mainView.js';
import type { PluginApps } from '../plugins/pluginApps.js';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { ListRow } from './listState.js';
import { ROW_OPEN } from '@volant/shared/routes/workItemActionRoutes';
import { h } from 'preact';
import type { ComponentChild } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { dotView } from '../connection/connectionView.js';
import type { CardLinks } from '../conversation/cardLinks.js';
import { RowMenuActionsContext, rowMenuState } from '../conversation/header.js';
import type { RowMenuActions } from '../conversation/header.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import { renderDialog } from '../dialogs/dialog.js';
import type { DialogActions } from '../dialogs/dialog.js';
import type { WorktreeBrowser } from '../worktrees/worktreeBrowser.js';
import type { HeldSessions } from '../console/heldSessions.js';
import type { Documents } from '../documents/documents.js';
import type { Settings } from '../settings/settings.js';
import { isPhone } from '../shell/layout.js';
import { device } from '../shell/deviceStorage.js';
import { renderConnecting } from '../shell/emptyState.js';
import { soon } from '../shell/soon.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import { tabUrl } from '../tabs/linkTab.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import type { Toast } from '../shell/toast.js';
import type { Links } from '../tabs/linksFeature.js';
import type { OpenedSlice } from '../tabs/tabs.js';
import { listDrawer } from './drawer.js';
import type { DrawerHosts } from './drawer.js';
import { isPinned, pinnedEntries, StatusIconStrip, unpinnedRows } from './iconStrip.js';
import { ListActionsContext, pinnedGroup, placeAtRow, renderList, renderListPane } from './list.js';
import type { ListActions } from './list.js';
import { listGroups } from './listGroups.js';
import type { ListSearch } from './search.js';
import { SearchEnd } from './searchEnd.js';
import { ITEM_NUMBERS_KEY, ListShownContext, PROJECT_BADGES_KEY, rowKey, rowLink } from './listState.js';
import { rowActions } from './rowActions.js';
import { rowCards } from './rowCard.js';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import type { RowActionPorts } from './rowActions.js';
import type { RowControlSlice } from './rowControl.js';
import type { ListSlice } from './listSlice.js';

/** What the list draws into and listens on, and what it reaches of the browser and the page's shell. */
export interface ListPorts extends DrawerHosts, RowActionPorts {
  store: Store;
  /** Ends the list's listeners with the page. */
  signal: AbortSignal;
  /** Whether the page runs as the installed app. */
  standalone(): boolean;
  openNewTab(url: string): void;
  /** The card of the row under the pointer or the keyboard's focus (rowCard.tsx). */
  rowCard: HTMLElement;
}

/** The owners whose selectors the list reads and whose commands it calls, each passed whole. */
export interface ListOwners {
  /** The list's groups, rows and header. */
  list: ListSlice;
  /**
   * A work item's start draft (startDraft.tsx), which Start goes through, with the key its draft is kept by for a row;
   * left out, Start runs as a plain row control.
   */
  starting?: { readonly draft: Pick<ComposerFeature['start'], 'pending' | 'changed' | 'inView' | 'send' | 'show' | 'machine'>; keyOf(row: ListRow): string | null; changeStart?(): void };
  /** The shown work item's scope, whose row is the selected one and whose generation a control names. */
  session: Pick<SessionSlice, 'scope'>;
  /** Whether commands can go, whether this is this computer's page, and the connection the row menus wait on while offline. */
  connection: Pick<ConnectionSlice, 'connected' | 'local' | 'view'>;
  selection: Pick<SelectionSlice, 'choice' | 'latest' | 'pending' | 'wanted' | 'wantedEnvironment'>;
  /** The row menu's control waiting for its work item to show. */
  rowControl: RowControlSlice;
  search: ListSearch;
  /** Whether the operator chose the list over the work item, as Back does, whether a work item's conversation shows in its place, and the list's pin. */
  layout: Pick<PageLayoutSlice, 'listChosen' | 'workItemOpen' | 'pinned' | 'pin' | 'maximize'>;
  /** The link tabs: whether a pool ticket's show beside its draft, and a row's link opened in its tab. */
  links: Pick<Links, 'pool' | 'openRowLink'>;
  selecting: { select(workItemId: number, sessionId?: string | null, behind?: boolean, environment?: string | null): boolean };
  /** The drafts a row's menu opens. */
  documents: Pick<Documents, 'artifacts' | 'openArtifact' | 'openFile'>;
  /** The work item opened last, whose `hello` brings its artifacts and kept tabs, after which Open report's draft opens. */
  opened: Pick<OpenedSlice, 'item' | 'subscribe'>;
  /** History, which a row's menu opens once its work item shows. */
  history: { openWithTabs(): void };
  /** The question cards a row's waiting questions go to. */
  cards: Pick<CardLinks, 'forRow'>;
  /** Shows why a control failed. */
  toast: Pick<Toast, 'show' | 'clear' | 'working'>;
  /** Settings, Server and the worktree browser, the main views (mainView.ts) the icon strip shows and leaves; F8 leaves Settings alone. */
  settings: Pick<Settings, 'isOpen' | 'open' | 'requestClose'>;
  held: Pick<HeldSessions, 'isOpen' | 'open' | 'close'>;
  worktrees: Pick<WorktreeBrowser, 'isOpen' | 'open' | 'close' | 'get'>;
  /** The plugins' apps, whose buttons the strip draws after the status groups. */
  apps: Pick<PluginApps, 'apps' | 'shown' | 'open' | 'close'>;
  /**
   * The drafts in the conversation's place: the list header's New session draft, its row, which shows it, and a pool ticket's start draft, by its
   * row's key, which its row's click opens with its ticket, at `url` for one of its links.
   */
  newSession?: { isNew(): boolean; open(): void; end(): void; pool(): string | null; openPool(key: string, url: string | null): void; mayLeave(go: () => void): boolean };
}

/** The list as the page composes it, with what the page runs of it. */
export function listFeature(ports: ListPorts, owners: ListOwners) {
  const { store, root, list, signal, now } = ports;
  const { list: listed, starting, session, connection, selection, rowControl, search, layout, links, selecting, documents, opened, history, cards, toast, settings, held, worktrees, apps, newSession } = owners;
  const groups = listGroups(store);
  const itemNumbers = store.own<'showItemNumbers', boolean>('showItemNumbers', device.read(ITEM_NUMBERS_KEY) === '1');
  const projectBadges = store.own<'showProjectBadges', boolean>('showProjectBadges', device.read(PROJECT_BADGES_KEY) !== '0');
  const rowAction = rowActions(store, ports, { row: () => listed.row(), rowByKey: (key) => rowOf(key) }, session, toast, () => isPhone() && layout.listChosen());
  let acted = false;

  rowAction.subscribe(() => {
    if (acted && !rowAction.acting()) search.refresh();
    acted = rowAction.acting();
  });

  // A worktree shown takes the main column as a work item does, so an unpinned list, the worktree browser's then, is a drawer beside it.
  const views = mainViews({ settings, held, worktrees, apps });
  const drawer = listDrawer(store, ports, signal, layout, () => layout.workItemOpen() || (worktrees.isOpen() && worktrees.get().selected !== null));
  let listFocus: string | null = null;
  /** A row by its key: the list's, else an older Done row, which names its environment too. */
  const rowOf = (key: string): ListRow | null => listed.rowByKey(key) ?? search.get().older.find((row) => rowKey(row) === key) ?? null;
  /** The row of a work item in the environment shown, older Done rows included. */
  const openRow = (id: number | null): ListRow | null =>
    id === null ? null : ([...listed.get().groups.flatMap((group): readonly ListRow[] => group.rows), ...search.get().older].find((one) => one.workItemId === id && (one.environment ?? null) === selection.wantedEnvironment()) ?? null);
  /** The key of the row of the work item open, or opening, in its environment; null with none or while the list lacks it. */
  const openRowKey = (): string | null => {
    const row = openRow(selection.pending() ?? session.scope()?.workItemId ?? null);

    return row === null ? null : rowKey(row);
  };
  /** A row's menu closes when its `closeOn` changes (menu.tsx): `all` counts what closed every row's menu, `rows` what closed one row's. */
  const menuCloses = store.own<'rowMenuCloses', { readonly all: number; readonly rows: ReadonlyMap<string, number> }>('rowMenuCloses', { all: 0, rows: new Map() });
  const menuCloseOn = (key: string): string => `${menuCloses.get().all}:${menuCloses.get().rows.get(key) ?? 0}`;
  // Each row's card, from the row as the list holds it and the header of the environment that supplied it.
  const card = rowCards({
    card: ports.rowCard,
    list,
    side: ports.drawer,
    rowOf: (key) => rowOf(key),
    context: (row) => ({ icons: listed.iconsOf(row), harnesses: listed.harnessesOf(row), repos: listed.reposOf(row), now: now() }),
    phone: isPhone,
    openLink: (key, which, external) => openLink(key, which, external),
    signal,
  });
  const listRowElement = (key: string): HTMLElement | undefined => [...list.querySelectorAll<HTMLElement>('.row')].find((one) => one.dataset['row'] === key);
  /**
   * Links clipped onto line 2's hidden wrap are not keyboard stops, nor are links outside the list's Tab stop row (setListTabStop). Of the
   * numbered links and their icon-only copy (list.css), the set out of view is hidden from screen readers too.
   */
  const fitListLinks = (): void => {
    for (const links of list.querySelectorAll<HTMLElement>('.row-links')) {
      const box = links.getBoundingClientRect();
      if (box.height === 0) continue;
      const full = links.querySelector<HTMLElement>(':scope > .row-links-full');
      if (full !== null) {
        const wrapped = full.getBoundingClientRect().top >= box.bottom - 0.5;
        for (const one of full.querySelectorAll<HTMLElement>(':scope > .row-link')) {
          if (wrapped) one.setAttribute('aria-hidden', 'true');
          else one.removeAttribute('aria-hidden');
        }
        full.querySelector<HTMLElement>(':scope > .row-links-compact')?.setAttribute('aria-hidden', String(!wrapped));
      }
      const stop = links.closest<HTMLElement>('.row')?.tabIndex === 0;
      for (const link of links.querySelectorAll<HTMLElement>('[data-link]')) {
        const rect = link.getBoundingClientRect();
        const index = stop && rect.top >= box.top - 0.5 && rect.bottom <= box.bottom + 0.5 && rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5 ? 0 : -1;
        if (link.tabIndex !== index) link.tabIndex = index;
        if (link.tabIndex === -1 && document.activeElement === link) link.closest<HTMLElement>('.row')?.focus({ preventScroll: true });
      }
    }
  };
  /** The list's one Tab stop, by `row:<key>`, `group:<key>` or `band:<key>`: the row or heading the focus was last on in the list. */
  let listStop: string | null = null;
  const stopId = (one: Element): string => (one.matches('.row') ? `row:${(one as HTMLElement).dataset['row']}` : one.matches('.group-head') ? `group:${(one as HTMLElement).dataset['group']}` : `band:${(one as HTMLElement).dataset['band']}`);
  /**
   * Makes one row or heading the list's Tab stop, so Tab passes the list in one press plus that row's links: the one the focus was last on, else the selected row, else the first. Moves no focus.
   */
  const setListTabStop = (): void => {
    const stops = [...list.querySelectorAll<HTMLElement>('.row, .group-head, .band-head')];
    const stop = stops.find((one) => stopId(one) === listStop) ?? stops.find((one) => one.matches('.row.selected')) ?? stops[0];
    // Set only where it changes, so a redraw that changes nothing writes nothing.
    const set = (one: HTMLElement, index: number): void => { if (one.tabIndex !== index) one.tabIndex = index; };
    for (const one of stops) set(one, one === stop ? 0 : -1);
    for (const control of list.querySelectorAll<HTMLElement>('[data-link], .row-details .questions')) set(control, control.closest('.row') === stop ? 0 : -1);
    fitListLinks();
  };
  window.addEventListener('resize', fitListLinks, { signal });
  // A web font that loads after a draw changes which pills fit, as icons or whole.
  document.fonts?.addEventListener('loadingdone', fitListLinks, { signal });
  const listResized = typeof ResizeObserver === 'function' ? new ResizeObserver(fitListLinks) : null;
  listResized?.observe(list);
  signal.addEventListener('abort', () => listResized?.disconnect());
  /**
   * Places each open row menu at its row again and fits it to the viewport there (`placeAtRow`), as after a draw, a resize or a scroll that moved
   * its row, so its direction and height follow the row's new place whatever runs after.
   */
  const placeRowMenus = (): void => {
    for (const anchor of list.querySelectorAll<HTMLElement>('.row-menu-anchor')) placeAtRow(anchor.parentElement!);
  };

  window.addEventListener('resize', placeRowMenus, { signal });
  // A menu's own scrolling leaves its row where it is.
  document.addEventListener(
    'scroll',
    (event) => {
      if (!(event.target instanceof Element) || event.target.closest('.menu') === null) placeRowMenus();
    },
    { capture: true, signal },
  );
  /**
   * Scope-bound menu controls select their row only when chosen, and wait for the server's matching scope before running, since the server runs a work
   * item's controls only on the page's selected one. `opens` for a control that shows the work item (History, Open report, a link in its Browser
   * tab); any other acts in place, selecting the row behind a phone's list or a drawer, which stay shown. `dropped` runs in place of a `run` that
   * waited and was dropped. Gives what `run` gave where it ran at once.
   */
  const forRow = (key: string, run: () => unknown, opens = false, dropped?: () => void): unknown => {
    const row = rowOf(key);
    if (row === null) return;
    const wanted = selection.wanted();
    // The environment that holds the row: its work item is the one shown only in the shown environment.
    const at = row.environment ?? null;
    if (row.workItemId === null || (row.workItemId === session.scope()?.workItemId && at === selection.wantedEnvironment() && (wanted === null || wanted === row.workItemId))) {
      // The shown work item behind a phone's list comes forward for a control that shows it. The list chosen now, not as last drawn.
      if (opens && row.workItemId !== null && isPhone() && layout.listChosen()) {
        if (selecting.select(row.workItemId, null, false, at)) run();
        return;
      }
      return run();
    }
    rowControl.wait(key, run, dropped);
    void selecting.select(row.workItemId, null, !opens, at);
  };
  // The worktree browser draws its own groups in the list's column; they keep their own Tab order.
  list.addEventListener('focusin', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('.work-list') === null) return;
    const stop = target.closest('.row, .group-head, .band-head');
    if (stop !== null && stopId(stop) !== listStop) {
      listStop = stopId(stop);
      setListTabStop();
    }
    if (!target.matches('.row') || listFocus === target.dataset['row']) return;
    // The focus is not the selection: only the open work item's row is drawn selected (list.tsx), so a focus needs no redraw.
    listFocus = target.dataset['row']!;
    target.scrollIntoView?.({ block: 'nearest' });
  }, { signal });
  list.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || target.closest('.work-list') === null) return;
    if (target.matches('[data-link], .row-details .questions') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      target.click();
      return;
    }
    if (!target.matches('.row, .group-head, .band-head')) return;
    const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (plain && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const stops = [...list.querySelectorAll<HTMLElement>('.row, .group-head, .band-head')];
      const next = stops[stops.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next === undefined) return;
      if (next.matches('.row')) listFocus = next.dataset['row']!;
      next.focus({ preventScroll: true });
      next.scrollIntoView?.({ block: 'nearest' });
    } else if (plain && target.matches('.row') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      target.click();
    }
  }, { signal });
  // A control waiting for its work item takes Escape before any part of the page, a menu reopened meanwhile included, so Escape always cancels it.
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && rowControl.drop()) event.preventDefault();
  }, { capture: true, signal });
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'F8' || event.ctrlKey || event.metaKey || event.altKey || !connection.connected() || rowAction.dialog() !== null || settings.isOpen() || root.querySelector('.dialog-backdrop') !== null) return;
    event.preventDefault();
    // In the list's order: the Pinned group's rows, then each status group's others, each with the status group it is in.
    const all = search.shown(listed.get().groups);
    const rows = [...pinnedEntries(all), ...all.flatMap((group) => unpinnedRows(group).map((row) => ({ group, row })))];
    const current = listFocus ?? openRowKey();
    const at = rows.findIndex(({ row }) => rowKey(row) === current);
    const start = at < 0 ? (event.shiftKey ? rows.length : -1) : at;
    for (let step = 1; step <= rows.length; step++) {
      const entry = rows[((start + (event.shiftKey ? -step : step)) % rows.length + rows.length) % rows.length]!;
      // A stripe is the server's operator-turn signal.
      if (!['blocked', 'review'].includes(entry.group.key) || entry.row.stripe === null || entry.row.workItemId === null) continue;
      const key = rowKey(entry.row);
      listFocus = key;
      const hidden = !search.filtered(listed.get().groups).groups.some((group) => group.rows.some((row) => rowKey(row) === key));
      if (hidden) search.clear();
      // The group and band it is listed in open: a pinned work item is listed only in the Pinned group, which has no bands.
      if (isPinned(entry.row)) groups.show('pinned', null);
      else groups.show(entry.group.key, entry.row.band);
      void selecting.select(entry.row.workItemId, null, false, (entry.row as ListRow).environment ?? null);
      // Its row, drawn with its group open and no filter, takes the focus.
      ports.focusAfterDraw(() => {
        const target = listRowElement(key);

        target?.scrollIntoView?.({ block: 'nearest' });
        return target ?? null;
      });
      break;
    }
  }, { signal });
  /** The server's request fields that name a row: a work item's ID, or a pool ticket's. */
  const rowTarget = (row: PageRow): { workItemId: number } | { ticketId: number } => (row.workItemId !== null ? { workItemId: row.workItemId } : { ticketId: row.ticketId ?? -1 });
  /** Opens a row's link in this computer's default browser, or shows why not. */
  const openOnComputer = (row: ListRow, url: string): void =>
    void (ports.clientOf?.(row.environment ?? null) ?? ports).callRoute(ROW_OPEN, { opId: ports.newOp(), url, ...rowTarget(row) }).then((answer) => 'value' in answer || toast.show(String(answer.failed.body['error'] ?? t('list.row.linkFailed.error', { status: String(answer.failed.status) }))));
  /** Shows a pool ticket's start draft in the conversation's place, with its ticket, at `url` for one of its links; the list's focus moves to its row. */
  const showPool = (key: string, url: string | null = null): void => {
    // A typed message in a New session draft goes only once the operator discards it, which shows the pool ticket again.
    if (newSession === undefined || rowOf(key) === null || !newSession.mayLeave(() => showPool(key, url))) return;

    listFocus = key;
    newSession.openPool(key, url);
  };
  /**
   * Opens a web link in its work item's embedded tab when enabled. Modified clicks use the default browser locally or an outside tab remotely.
   * Ordinary clicks a link tab does not take use the extension's tab group while embedding is on in its host, else the installed app's
   * default browser or a new tab.
   */
  const openLink = (key: string, which: string, external = false): void => {
    const row = rowOf(key);
    const url = row === null ? null : rowLink(row, which);
    const target = url === null ? null : tabUrl(url);

    if (row === null || url === null || target === null) {
      return;
    }

    if (external) {
      // Only the page's own environment's computer opens a link for it; another environment's runs elsewhere.
      if (connection.local() && (row as ListRow).environment === undefined) {
        openOnComputer(row, url);
      } else ports.openNewTab(target);
      return;
    }

    // A pool ticket's link shows in its own tab, with the ticket.
    if (links.pool.embeds(row)) {
      showPool(key, target);
      return;
    }

    links.openRowLink(key, row, target);
  };
  /**
   * Opens a row's web link, `target` as `openRowLink` took it, where neither its link tab nor the extension's tab group takes it: in the installed
   * app on this computer, in the default browser, which the server opens for the row's link as the row gives it; else in a new browser tab.
   */
  const openOutside = (row: PageRow, target: string): void => {
    const url = [row.url, ...row.links.map((link) => link.url)].find((one) => one !== '' && tabUrl(one) === target);

    if (ports.standalone() && connection.local() && (row as ListRow).environment === undefined && url !== undefined) {
      openOnComputer(row, url);
    } else {
      ports.openNewTab(target);
    }
  };
  /**
   * The row the list draws selected: the pool ticket whose start draft shows, else none while New session's draft shows, else the work
   * item opening or open.
   */
  const listSelected = (): number | string | null => newSession?.pool() ?? (newSession?.isNew() === true ? null : openRowKey());

  type Draft = Parameters<RowMenuActions['report']>[1];
  /**
   * Open report's draft: its artifact's tab, or, for an artifact the work item no longer lists, as after its file was deleted, its file in a file
   * tab, which says the file is gone.
   */
  const openDraft = (draft: Draft): void => {
    const file = draft.file;

    if ('artifact' in draft && (file === undefined || documents.artifacts().some((one) => one.path === draft.artifact))) {
      documents.openArtifact(draft.artifact);
    } else if (file !== undefined) {
      documents.openFile(file);
    }
  };
  /** The draft Open report chose for a work item whose `hello` has not come: its `scope` comes first, with the work item before's artifacts. */
  let draftWaiting: { workItemId: number; draft: Draft } | null = null;

  // The draft opens once its work item's artifacts and kept tabs are back, after the page's own `opened` listener puts its tabs out.
  signal.addEventListener(
    'abort',
    opened.subscribe((item) => {
      const waiting = draftWaiting;

      draftWaiting = null;

      if (waiting !== null && waiting.workItemId === item) {
        soon(() => session.scope()?.workItemId === item && openDraft(waiting.draft));
      }
    }),
  );

  /** The key a row's start draft is kept by; null without a start draft. */
  const draftKey = (row: ListRow | null): string | null => (row === null || starting === undefined ? null : starting.keyOf(row));
  /**
   * Whether Start on a row shows its start draft instead of starting: no press starts a draft the operator cannot see, so it shows when the draft
   * differs from a press of Start alone, or holds an ad-hoc work item's prompt to review, and is not in view; the list's own Start of an ad-hoc
   * work item always shows its prompt (operator decisions 2026-12-12).
   */
  const startOpens = (row: ListRow, key: string, list = false): boolean =>
    (list && row.adhocPrompt !== undefined) || (!starting!.draft.inView(key) && (row.adhocPrompt !== undefined || starting!.draft.changed(key, row.adhocPrompt)));
  /** What a row menu's items do, in the list and in the header (header.tsx `menuRows`). */
  const rowMenuActions: RowMenuActions = {
    act: (key, id, list = false) => {
      const row = rowOf(key);
      const item = draftKey(row);

      // Start goes through the row's start draft, decided at the press, before the row is selected; an untouched pool ticket's starts from its row.
      if (id === 'change-start' && starting?.changeStart !== undefined) {
        // Change start…, on a queued work item, is a composer draft: the row's work item shows, its composer focused; it takes the conversation's
        // place from a draft there, once a typed message in it is discarded.
        if (newSession?.mayLeave(() => rowMenuActions.act(key, id, list)) === false) return;
        newSession?.end();
        forRow(key, () => starting.changeStart!(), true);
      } else if (id === 'start' && item !== null && (row!.workItemId !== null || starting!.draft.inView(item) || startOpens(row!, item, list))) {
        const opens = startOpens(row!, item, list);

        if (opens && row!.workItemId === null) {
          showPool(key);
          starting!.draft.show();
          return;
        }

        // A draft over the work item gives way to the work item's own, which is what starts.
        if (row!.workItemId !== null) {
          if (newSession?.mayLeave(() => rowMenuActions.act(key, id, list)) === false) return;
          newSession?.end();
        }

        const card = opens ? null : rowAction.card(key, id);
        const start = async (): Promise<void> => {
          const outcome = await starting!.draft.send(item);

          if (outcome === null) card?.close();
          else if ('done' in outcome) card?.done();
          else card?.failed('refused' in outcome ? outcome.refused : outcome.unknown);
        };

        return forRow(key, () => (opens ? starting!.draft.show() : start()), opens, () => card?.close());
      } else {
        const card = rowAction.card(key, id);

        return forRow(key, () => rowAction.choose(key, id, card), false, () => card?.close());
      }
    },
    startLabel: (key, list = false) => {
      const row = rowOf(key);
      const item = draftKey(row);

      if (item === null) return t('common.start.label');

      // Start names the machine it starts in when that is not the row's own environment.
      const machine = starting!.draft.machine(item, row!);

      const opens = startOpens(row!, item, list);

      return machine === null ? t(opens ? 'list.startOpen.label' : 'common.start.label') : t(opens ? 'list.startInOpen.label' : 'list.startIn.label', { environment: machine });
    },
    startOpens: (key) => {
      const row = rowOf(key);
      const item = draftKey(row);

      return item !== null && startOpens(row!, item);
    },
    startPending: (key) => {
      const item = draftKey(rowOf(key));

      return item !== null && starting!.draft.pending(item);
    },
    command: (key) => {
      const card = rowAction.commandCard(key);

      forRow(key, () => void rowAction.runCommand(card), false, () => card?.close());
    },
    report: (key, draft) =>
      forRow(
        key,
        () => {
          const workItemId = session.scope()?.workItemId ?? null;

          if (workItemId !== null && workItemId !== opened.item()) {
            draftWaiting = { workItemId, draft };
          } else {
            openDraft(draft);
          }
        },
        true,
      ),
    // History opens once its work item shows, after the work item's kept tabs are back.
    history: (key) => forRow(key, () => history.openWithTabs(), true),
    openLink: (key, which, external) => openLink(key, which, external),
  };
  /** What the list's rows, headings and pills do (list.tsx). */
  const listActions: ListActions = {
    open: (key, workItemId) => {
      const row = rowOf(key);

      listFocus = key;
      // A maximized column would cover the start draft of the row already shown.
      if (selecting.select(workItemId, null, false, row?.environment ?? null) && row?.main === 'start') layout.maximize(false);
    },
    // A row's waiting questions open its work item at its oldest open card, within a few seconds of its conversation coming; in the background
    // session whose prompt they wait in, when the row names one whose prompt the current conversation does not have.
    questions: (key, workItemId) => {
      listFocus = key;
      const row = rowOf(key);
      const background = row?.questionsInCurrent === true ? null : (row?.questionSession ?? null);

      if (selecting.select(workItemId, background, false, row?.environment ?? null)) cards.forRow(workItemId, background);
    },
    poolRow: (key) => showPool(key),
    menu: (key) => {
      listFocus = key;
    },
    openLink: (key, which, external) => openLink(key, which, external),
    group: groups.toggleGroup,
    band: groups.toggleBand,
  };
  const dialogActions: DialogActions = { current: () => ({ dialog: rowAction.dialog(), acting: rowAction.acting() }), cancel: rowAction.cancel, go: rowAction.go, enter: rowAction.enter, pick: rowAction.pick };
  /**
   * Navigates to a status group: clears any active search, expands the group if collapsed, opens the drawer while the list is one, and scrolls
   * its heading into view. `afterDraw` while Settings or the worktree browser closes: the list's column, and whether the list is a drawer (the
   * maximized column comes back with the work item), are known only once that draw is done.
   */
  const openGroup = (key: string, afterDraw = false): void => {
    if (afterDraw) {
      // The focus slot's callback runs inside the draw, where a drawer that opens could not name its own focus.
      ports.focusAfterDraw(() => {
        soon(() => openGroup(key), 'Opening a status group');
        return null;
      });
      return;
    }

    let changed = false;

    if (search.get().query !== '' || search.get().filter !== '') {
      search.clear();
      changed = true;
    }

    if (groups.get().collapsed.has(key)) {
      groups.show(key, null);
      changed = true;
    }

    if (drawer.mode()) {
      drawer.open('open');
      changed = true;
    }

    const focusHeading = (): HTMLElement | null => {
      const section = list.querySelector<HTMLElement>(`.group[data-group="${key}"]`);

      section?.scrollIntoView?.({ block: 'start' });
      return section?.querySelector<HTMLElement>('.group-head') ?? null;
    };

    if (changed) {
      ports.focusAfterDraw(focusHeading);
    } else {
      focusHeading()?.focus();
    }
  };

  /**
   * In the page's tree, after the root's classes are set: pills that a draw left clipped onto line 2's hidden wrap stop being keyboard stops. The
   * column's classes, which the page sets after the list draws, change which fit.
   */
  const Fit = (): null => {
    useLayoutEffect(() => {
      fitListLinks();
      drawer.draw();
    });
    return null;
  };

  /**
   * The list's rows, drawn into the list's column by the page's tree. The focus in the list, read before the draw, goes back to its row, its
   * group's heading or its pill where the draw moved or replaced it, so the focus fell to the page; focus another part of the page moved it to
   * in the same draw, as the drawer's Back, stays there. Then the open row menus take their rows' places, the drawer its classes, and the page
   * its title. It is drawn after the root's classes are set, which lay out the list.
   */
  const Rows = (): ComponentChild => {
    const title = listed.title();
    const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
    const focusedRow = focused?.closest<HTMLElement>('.list-row')?.querySelector<HTMLElement>('.row')?.dataset['row'];
    const focusLink = focused?.matches('[data-link]') ? focused.dataset['link'] : undefined;
    // A search shows only the rows that match, in every group, open.
    const shown = search.filtered(listed.get().groups);
    const { collapsed, bands } = groups.get();
    const menuState = rowMenuState(rowAction.acting(), dotView(connection.view(), now()));

    if (listFocus !== null && listed.rowByKey(listFocus) === null) listFocus = null;
    useLayoutEffect(() => {
      if (focusedRow !== undefined && document.activeElement !== focused && (document.activeElement === null || document.activeElement === document.body)) {
        // The group the row is listed in: a pinned work item's is the Pinned group.
        const from = listed.get().groups.find((one) => one.rows.some((row) => rowKey(row) === focusedRow));
        const found = from?.rows.find((row) => rowKey(row) === focusedRow);
        const group = found !== undefined && isPinned(found) ? 'pinned' : from?.key;
        const row = listRowElement(focusedRow);
        const heading = group === undefined ? null : [...list.querySelectorAll<HTMLElement>('.group-head')].find((one) => one.dataset['group'] === group);
        let target = row ?? heading;
        if (group !== undefined && collapsed.has(group) && !shown.filtering) target = heading;
        else if (focusLink !== undefined) target = row?.querySelector<HTMLElement>(`[data-link="${focusLink}"]`) ?? row;
        target?.focus({ preventScroll: true });
        target?.scrollIntoView?.({ block: 'nearest' });
      }
      setListTabStop();
      placeRowMenus();
      card.refresh();
      // After the rows gave the focus back to a row they moved, so a drawer that goes hands it on to Back.
      drawer.draw();
    });
    useLayoutEffect(() => {
      // A tab window is titled by its tab (pageTree.tsx).
      if (!inTabWindow()) document.title = title;
    }, [title]);
    // The Pinned group heads the list on every layout.
    const pinned = pinnedGroup(shown.groups);
    const listedGroups = pinned === null ? shown.groups : [pinned, ...shown.groups];

    const empty = shown.groups.every((group) => group.rows.length === 0);
    // An empty list before the page first connected says it connects, not that there are no work items.
    const rows = empty && !shown.filtering && connection.view().lastLiveAt === null ? renderConnecting() : renderList(listedGroups, listSelected(), collapsed, shown.filtering, menuState, bands, true, listed.iconsOf, menuCloseOn, itemNumbers.get(), listed.harnessesOf, projectBadges.get());

    return rowControls(h(ListActionsContext.Provider, { value: listActions }, renderListPane(rows, h(SearchEnd, { search, empty }))));
  };
  /** The left vertical icon strip, drawn into its host by the page's tree; it shows the pinned work items' icons whether or not the list is pinned. */
  const IconStrip = ({ meters }: { meters?: readonly { readonly id: string; readonly strip: ComponentChild }[] }): ComponentChild => {
    const strip = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('.icon-strip') : null;

    // A pinned icon that had the focus and went, as the column restores, gives it to the strip's first button, so it does not fall to the page.
    useLayoutEffect(() => {
      if (strip !== null && (document.activeElement === null || document.activeElement === document.body)) {
        strip.querySelector<HTMLElement>('.icon-strip-button')?.focus();
      }
    });
    return h(StatusIconStrip, {
      groups: search.shown(listed.get().groups),
      icons: listed.iconsOf,
      openWorkItem: openRowKey(),
      // A pinned icon opens its work item, leaving the main view, and its menu opens Customize.
      onOpenPinned: (key) =>
        views.show(null, () => {
          drawer.close();
          listActions.open(key, rowOf(key)?.workItemId ?? -1);
        }),
      onCustomize: (key) => rowMenuActions.act(key, 'customize'),
      // A group button scrolls the list beside the page to the group, or opens the drawer at it; Settings, Server and the worktree browser, which
      // take the list's column, close first.
      onOpen: (key) => {
        const away = views.shown();

        views.show(null, () => openGroup(key, away !== null));
      },
      shown: views.shown(),
      apps: apps.apps(),
      meters,
      onToggle: (view) => {
        drawer.close();
        views.toggle(view);
      },
    });
  };
  /** A row control's form, drawn into the page's dialog host by the page's tree. */
  const Form = (): ComponentChild => renderDialog(rowAction.dialog(), rowAction.acting(), dialogActions);

  /** A tree whose row menus run the list's row controls, and whose heads read whether a control runs. */
  const rowControls = (tree: ComponentChild): ComponentChild =>
    h(RowMenuActionsContext.Provider, { value: rowMenuActions }, h(ListShownContext.Provider, { value: { acting: rowAction.acting() } }, tree));

  return {
    drawer,
    views,
    rowControls,
    Fit,
    Rows,
    IconStrip,
    Form,
    forRow,
    /** The VS Code control on the selected work item, which History's Open folder runs. */
    runCommand: rowAction.runCommand,
    openOutside,
    /** The list's focus moves to a row, without drawing. */
    focusRow: (key: string | null): void => {
      listFocus = key;
    },
    /** Whether a control waiting for its work item waits for the row the list's focus is on. */
    waitsForFocus: (): boolean => rowControl.waitsFor(listFocus),
    /** Closes every row's menu, or with `key` that row's. */
    closeRowMenus: (key?: string): void => {
      const { all, rows } = menuCloses.get();

      menuCloses.set(key === undefined ? { all: all + 1, rows } : { all, rows: new Map(rows).set(key, (rows.get(key) ?? 0) + 1) });
    },
    /** Closes the row control's form, as another work item is chosen. */
    cancelDialog: rowAction.cancel,
    /** Whether the list shows ticket and link numbers on this device. */
    showItemNumbers: (): boolean => itemNumbers.get(),
    /** Toggles whether the list shows ticket and link numbers, keeping the choice on this device. */
    toggleItemNumbers: (): void => {
      const next = !itemNumbers.get();

      if (next) device.write(ITEM_NUMBERS_KEY, '1');
      else device.remove(ITEM_NUMBERS_KEY);
      itemNumbers.set(next);
    },
    /** Whether the list's rows show their projects' tiles on this device, while several projects are checked. */
    showProjectBadges: (): boolean => projectBadges.get(),
    /** Toggles whether the list's rows show their projects' tiles, keeping the choice on this device. */
    toggleProjectBadges: (): void => {
      const next = !projectBadges.get();

      if (next) device.remove(PROJECT_BADGES_KEY);
      else device.write(PROJECT_BADGES_KEY, '0');
      projectBadges.set(next);
    },
  };
}

export type List = ReturnType<typeof listFeature>;
