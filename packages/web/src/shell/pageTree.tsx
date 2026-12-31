// The page's one Preact tree: what it draws into the regions' hosts for the state, drawn again at most
// once a frame after a change of any slice but the composer's own; the composer, Settings and the toast draw into hosts of their own. What a
// part does once drawn is its own component's layout effect; the tree orders only two: the root's classes first, which lay out what the
// others measure, and the focus a command named before the panes, so a pane that focuses what it drew has the last word.
import { t } from '../language/pageTexts.js';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { Post } from '../connection/call.js';
import type { ConnectionScreen } from '../connection/connectionScreen.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { credentialsOf, environmentUrl } from '../connection/environment.js';
import { EnvironmentPicker, EnvironmentsPicker } from '../connection/dialogEnvironment.js';
import type { ProjectsMenuProps } from '../list/projectsMenu.js';
import type { DialogEnvironment } from '../connection/dialogEnvironment.js';
import type { ConsoleFeature } from '../console/consoleFeature.js';
import { ServerHead, ServerNav, ServerPane, ServerSideHead } from '../console/heldSessions.js';
import type { WorktreeBrowser } from '../worktrees/worktreeBrowser.js';
import type { CardLinks } from '../conversation/cardLinks.js';
import { renderSessionNote, renderSubagentNote } from '../conversation/composer.js';
import type { Subagents } from '../conversation/subagents.js';
import type { SessionNoteActions } from '../conversation/composer.js';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import { HeaderActionsContext, renderHeader, renderNewSessionHead, renderPoolHead } from '../conversation/header.js';
import type { SubagentMenu } from '../conversation/header.js';
import type { HeaderActions } from '../conversation/header.js';
import type { HoldToTalk } from '../conversation/holdToTalk.js';
import type { SessionStop } from '../conversation/sessionStop.js';
import type { SeenMarks } from '../conversation/seenMarks.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { HeaderDialog } from '../list/headerDialog.js';
import { HeaderDialogs } from '../list/headerDialogs.js';
import type { SetupDialog } from '../setup/setupDialog.js';
import type { PluginBuildDialog } from '../setup/pluginBuildDialog.js';
import { AppHead, AppPane } from '../plugins/pluginApps.js';
import type { PluginApps } from '../plugins/pluginApps.js';
import { gaugeParts, serverPageParts } from '../plugins/pluginPages.js';
import type { GaugeParts, PluginPages } from '../plugins/pluginPages.js';
import { appOf } from './mainView.js';
import { PhoneNavBar } from '../list/iconStrip.js';
import { ListHeader } from '../list/listHeader.js';
import type { ListHeaderProps } from '../list/listHeader.js';
import type { List } from '../list/listFeature.js';
import type { ListSlice } from '../list/listSlice.js';
import { rowKey } from '../list/listState.js';
import { DiagramsContext } from '../markdown/diagrams.js';
import type { Diagrams } from '../markdown/diagrams.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
import type { Settings } from '../settings/settings.js';
import type { Links, Pool } from '../tabs/linksFeature.js';
import { renderMaximize, renderSideSwitch, renderTabs } from '../tabs/strip.js';
import type { TabChoice } from '../tabs/tabChoice.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import { stripTabs } from '../tabs/tabs.js';
import type { TabPlaces } from '../tabs/tabPlaces.js';
import { inTabWindow } from './tabWindow.js';
import type { FittingSlice, TabKind, TabView } from '../tabs/tabs.js';
import type { BrowserHistory } from './browserHistory.js';
import { renderNoWorkItem } from './emptyState.js';
import { LaunchStage } from './launchStage.js';
import { NewSessionStage } from '../list/newSessionChips.js';
import type { FocusSlot } from './focusSlot.js';
import { nextFrame, perFrame } from './frame.js';
import { mount, unmount } from './island.js';
import { isPhone } from './layout.js';
import type { PageLayers } from './layers.js';
import { PlaceMenus } from './menu.js';
import { renderOpening, renderOpeningHead, renderOpeningSide, renderOpeningTabs } from './opening.js';
import type { Opening, OpeningActions } from './opening.js';
import type { Target } from './selection.js';
import type { PageLayoutSlice } from './pageLayout.js';
import { Panes } from './panes.js';
import { scrollScope } from './route.js';
import type { PaneShown } from './panes.js';
import { barFrame } from './shell.js';
import type { Frame } from './shell.js';
import { useSlice } from './store.js';
import type { Store } from './store.js';
import type { WorkItemTabs } from './workItemTabs.js';
import { createPortal, Fragment, h } from 'preact';
import type { ComponentChild, VNode } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import { HiddenWork } from '../list/pageNotices.js';
import type { PageNotices } from '../list/pageNotices.js';
import type { EnvironmentsDialog } from '../list/environmentsDialog.js';
import type { PageEnvironments } from '../connection/environments.js';

/** The hosts the tree draws into through portals. */
export type PageTreeHosts = Pick<Frame, 'sideHead' | 'iconStrip' | 'phoneBar' | 'listDialog' | 'list' | 'dialog' | 'head' | 'detailHead' | 'note' | 'panel' | 'detailBody' | 'composer' | 'holdTalk' | 'sheetDialog'>;

/** The list header's parts, each a slice of its own, which the header and its dialogs draw. */
export type HeaderParts = Pick<ListHeaderProps, 'search' | 'newSession' | 'held' | 'restart' | 'update' | 'toast'> & {
  readonly dialogs: HeaderDialog;
  readonly setup: SetupDialog;
  readonly pluginBuild: PluginBuildDialog;
  readonly environmentsDialog: EnvironmentsDialog;
  readonly pageNotices: PageNotices;
  readonly environments: PageEnvironments;
  /** The commands of a project's managing environment, on its sources and auto-start. */
  postOf(project: string): Post;
  /** The connection of the environment whose header the list shows first. */
  headerLink(): Pick<ConnectionSlice, 'local' | 'connected' | 'view'>;
  /** The environment Server, the worktree browser and New session show, and its switcher's choices. */
  readonly dialogEnvironment: DialogEnvironment;
  /** Checks or unchecks a project, leaving a work item of a project no longer checked. */
  toggleProject(key: string): void;
  readonly settings: Pick<Settings, 'open' | 'requestClose' | 'isOpen' | 'drill' | 'SideHead' | 'SideNav' | 'MainHead' | 'MainBody'>;
  /** The worktree browser, in the list's column and the conversation's place while open. */
  readonly worktrees: Pick<WorktreeBrowser, 'isOpen' | 'open' | 'close' | 'get' | 'back' | 'SideHead' | 'List' | 'MainBody'>;
  /** The plugins' apps, whose view takes the page beside the icon strip. */
  readonly apps: PluginApps;
};

/** The owners whose selectors the tree draws and whose commands its controls and its effects call. */
export interface PageTreeOwners {
  readonly store: Pick<Store, 'changes'>;
  readonly link: Pick<ConnectionSlice, 'offline' | 'connected' | 'local' | 'id'>;
  readonly listed: Pick<ListSlice, 'get' | 'row' | 'rowByKey' | 'headerOf' | 'shownHeader' | 'notices' | 'projects' | 'checked' | 'shownEnvironments' | 'projectNotices' | 'autoStart' | 'nameOf' | 'lookOf' | 'sourcesOf'>;
  readonly list: Pick<List, 'drawer' | 'views' | 'rowControls' | 'focusRow' | 'Rows' | 'IconStrip' | 'Form' | 'Fit' | 'showItemNumbers' | 'toggleItemNumbers' | 'showProjectBadges' | 'toggleProjectBadges'>;
  readonly header: HeaderParts;
  readonly session: Pick<SessionSlice, 'scope' | 'session' | 'items'>;
  readonly selecting: { select(workItemId: number, sessionId?: string | null, behind?: boolean, environment?: string | null): boolean; openSession(workItemId: number, sessionId: string | null): void };
  readonly layout: Pick<PageLayoutSlice, 'wide' | 'listing' | 'workItemOpen' | 'maximized' | 'maximize'>;
  readonly choice: Pick<TabChoice, 'home' | 'main' | 'side' | 'showHome'>;
  readonly kinds: readonly TabKind[];
  readonly tabFit: Pick<FittingSlice, 'fit' | 'measure'>;
  readonly tabs: Pick<TabCommands, 'pickNamed' | 'closeTabs' | 'routeOf' | 'toWindow' | 'out'>;
  readonly composer: Pick<ComposerFeature, 'Shows' | 'LeaveAsk' | 'newSession' | 'draftNote' | 'drafts' | 'keyOf' | 'hidden' | 'subscribe' | 'start'>;
  readonly holdTalk: Pick<HoldToTalk, 'Button' | 'present' | 'boxed' | 'enabledOnTouch' | 'subscribe'>;
  readonly stopping: SessionStop;
  readonly pool: Pick<Pool, 'row' | 'carried' | 'covers' | 'strip' | 'closeTabs' | 'Pane' | 'frames'>;
  /** The draft in the conversation's place (newSession.ts): the list header's New session, or a pool ticket's start, by its row's key. */
  readonly cover: { shown(): boolean; pool(): string | null; showAgent(): void };
  readonly links: Pick<Links, 'Place' | 'hostLaunch' | 'external'>;
  readonly layers: Pick<PageLayers, 'Sync' | 'sync'>;
  readonly consoles: Pick<ConsoleFeature, 'Covered'>;
  readonly seen: Pick<SeenMarks, 'Check'>;
  readonly cards: Pick<CardLinks, 'open' | 'Waiting' | 'Wanted'>;
  readonly workTabs: Pick<WorkItemTabs, 'Keep'>;
  readonly browsing: Pick<BrowserHistory, 'back' | 'showList' | 'Route'>;
  readonly connection: ConnectionScreen;
  readonly focus: Pick<FocusSlot, 'after' | 'Take'>;
  /** The opening the page draws; null with none. */
  opening(): Opening | null;
  /** The session of the shown work item opening in the conversation's place (selection.ts); null with none. */
  sessionOpening(): Target | null;
  /** A failed open's controls. */
  readonly openingActions: OpeningActions;
  /** Mermaid's diagrams in Markdown output, none without Mermaid, and what a link in Markdown output opens. */
  readonly diagrams: Diagrams | null;
  readonly markdownLinks: MarkdownLinks;
  /** The plugins' page modules: an app's view, and the gauge on the icon strip, Server's load line and its picker's notes. */
  readonly plugins: PluginPages;
  /** The shown work item's subagents: the dropdown's lists and the subagent shown in its session's place. */
  /** Opens an address in a window of its own (tabWindow.ts). */
  openOwnWindow(url: string): unknown;
  readonly places: Pick<TabPlaces, 'say'>;
  readonly subagents: Pick<Subagents, 'capable' | 'get' | 'shown' | 'readLists' | 'choose' | 'close' | 'back' | 'retry' | 'navigated'>;
}

/** What the tree reads of the page's environment. */
export interface PageTreePorts {
  now(): number;
  /** Reads the server log. */
  fetch: typeof fetch;
  /** Runs the tree's draw before the next repaint; frame.ts `nextFrame` when left out. */
  frame?: ((run: () => void) => void) | undefined;
  readonly signal: AbortSignal;
}

export interface PageTree {
  /** Maximizes the History and Artifacts column over the page beside the icon strip, or restores it. */
  maximizePanel(on: boolean): void;
  /** Draws the tree into its hosts, then again after each change of the state it draws. */
  mount(): void;
  close(): void;
}

export function pageTree(root: HTMLElement, hosts: PageTreeHosts, owners: PageTreeOwners, ports: PageTreePorts): PageTree {
  const { store, link, listed, list, header, session, selecting, layout, choice, kinds, tabFit, tabs, composer, stopping, pool, layers, consoles, seen, cards, workTabs, browsing, connection, focus } = owners;
  const { signal } = ports;
  const wide = (): boolean => layout.wide();
  /**
   * Maximizes the History and Artifacts column over the page beside the icon strip, list and conversation too, for a wide artifact or diff, or
   * restores it; the list is a drawer meanwhile, which the strip's group buttons open over the column. Until
   * restored, the column folds into tabs or the page reloads. Kept nowhere. The focus stays on the button, which the draw moves with the strip.
   */
  const maximizePanel = (on: boolean): void => {
    layout.maximize(on && wide());
    focus.after(() => hosts.detailHead.querySelector<HTMLElement>('.panel-max'));
  };
  /** Whether the maximized column covers the page beside the icon strip, the list a drawer meanwhile: the column shows and is maximized. */
  const covered = (): boolean => layout.maximized() && shownNow().side;
  /** Reads the server log, one function for every draw, so a draw does not start the log's read again. */
  /** Reads the server log of the environment Server shows. */
  const readLog: typeof fetch = (input, init) => {
    const environment = header.dialogEnvironment.client().environment;

    return ports.fetch(environmentUrl(environment, String(input)), { ...init, credentials: credentialsOf(environment) });
  };
  // The gauges' three places: every plugin's strip widget, and the first plugin that provides Server's load line or picker note.
  const gauges = (): Array<{ id: string; parts: GaugeParts }> => owners.plugins.gauges().map((found) => ({ id: found.plugin, parts: gaugeParts(found, owners.plugins) }));
  const gaugeLine = (address: string): ComponentChild => {
    for (const { parts } of gauges()) {
      const drawn = parts.line(address);

      if (drawn !== null) return drawn;
    }

    return null;
  };
  const gaugeNote = (address: string): VNode | undefined => {
    for (const { parts } of gauges()) {
      const drawn = parts.note(address);

      if (drawn !== undefined) return drawn;
    }

    return undefined;
  };
  const switcher = (): ComponentChild => h(EnvironmentPicker, { choice: header.dialogEnvironment, note: gaugeNote });
  /** The list header's dialogs: New session in the environment its switcher shows, the holder's restart in the header's. */
  const headerDialogs = (): ComponentChild => {
    return h(HeaderDialogs, {
      dialogs: header.dialogs,
      newSession: header.newSession,
      restart: header.restart,
      update: header.update,
      setup: header.setup,
      pluginBuild: header.pluginBuild,
      // The holder's question is that of the environment whose notice opened it.
      header: ((address) => (address === null ? null : listed.headerOf(address)) ?? listed.get().header)(header.restart.get().address),
      local: header.headerLink().local(),
      environmentsDialog: header.environmentsDialog,
      environments: header.environments,
      newLocal: ((form) => (form === null ? undefined : header.environments.of(header.newSession.addressOf(form))?.link.local()))(header.newSession.get()),
    });
  };
  // The list's and the server log's filter sheets on a phone, over the page in the sheets' host, which History's filter sheet also uses.
  const filterSheet = { host: hosts.sheetDialog, sync: () => layers.sync() };
  /** The filter's projects. */
  const projectsMenu = (): ProjectsMenuProps => ({
    // An environment whose settings name no project stands for one of its own (`projectOf`), listed beside others so the operator can
    // switch to and from it; alone, the menu is not drawn.
    choices: listed.projects(),
    checked: listed.checked(),
    toggle: header.toggleProject,
  });
  /** The list's header and its dialogs for the server's latest header and list. */
  const listHeaderTree = (): ComponentChild[] => [
    createPortal(
      h(Fragment, null, h(ListHeader, {
        projectsMenu: projectsMenu(),
        filterSheet,
        list: listed,
        connection: header.headerLink(),
        now: ports.now(),
        // The pin shows only where it changes the list: with no work item open the list is a column either way, and under the maximized
        // column a drawer either way.
        pinned: list.drawer.pinWorks() && !covered() ? list.drawer.pinned() : undefined,
        togglePin: () => list.drawer.pin(!list.drawer.pinned()),
        showItemNumbers: list.showItemNumbers(),
        toggleItemNumbers: list.toggleItemNumbers,
        showProjectBadges: list.showProjectBadges(),
        toggleProjectBadges: list.toggleProjectBadges,
        search: header.search,
        newSession: header.newSession,
        held: header.held,
        restart: header.restart,
        update: header.update,
        postOf: header.postOf,
        postAt: (address) => header.environments.of(address)?.post ?? header.postOf(listed.checked()[0] ?? ''),
        showEnvironment: header.dialogEnvironment.choose,
        toast: header.toast,
        settings: header.settings,
        openInExtension: owners.links.hostLaunch() ?? undefined,
        openEnvironments: header.environmentsDialog.open,
        local: { notices: header.pageNotices.notices, act: header.pageNotices.act, asked: header.pageNotices.asked, unreached: header.environmentsDialog.unreached },
      }),
      // Whose work items the list leaves out, under the list header (pageNotices.tsx).
      h(HiddenWork, { notices: header.pageNotices, unreached: header.environmentsDialog.unreached })),
      hosts.sideHead,
    ),
    createPortal(headerDialogs(), hosts.listDialog),
  ];
  /**
   * Shows a work item's current session: the dropdown's row or the note's button of the shown work item shows it in place, from an earlier
   * session; another work item opens.
   */
  const openWorkItem = (workItemId: number): void => {
    list.focusRow(null);

    if (session.scope()?.workItemId === workItemId && session.scope()!.earlier === true) {
      void selecting.openSession(workItemId, null);
    } else {
      void selecting.select(workItemId);
    }
  };
  const headerActions: HeaderActions = {
    back: () => browsing.back(),
    open: (workItemId) => openWorkItem(workItemId),
    // An earlier session of the shown work item.
    openSession: selecting.openSession,
    readSubagents: () => void owners.subagents.readLists(),
    // A subagent shows on the Agent tab, in its session's place.
    openSubagent: (sessionId, id) => {
      choice.showHome();
      owners.subagents.choose(sessionId, id);
    },
    // New session in this work item… opens on the Agent tab, in place of a subagent shown.
    newSession: () => {
      owners.subagents.navigated();
      if (session.scope()?.workItemId != null) {
        choice.showHome();
      }

      composer.newSession();
    },
  };
  /** A head drawn with the header's controls and the open work item's row menu. */
  const headControls = (tree: ComponentChild): ComponentChild => h(HeaderActionsContext.Provider, { value: headerActions }, list.rowControls(tree));
  /** What the dropdown shows of the work item's subagents; none where the shown environment has none to show. */
  const subagentMenu = (): SubagentMenu | null => {
    if (!owners.subagents.capable()) return null;

    const { lists, shown } = owners.subagents.get();

    return { lists: lists.bySession, shown: shown === null ? null : { sessionId: shown.key.sessionId, id: shown.key.id, subagent: shown.subagent } };
  };
  /** Whether New session in this work item…'s draft shows in the shown work item, in place of its current session. */
  const drafting = (): boolean => {
    const shown = session.scope()?.workItemId ?? null;

    return composer.drafts.drafting(shown === null ? null : composer.keyOf(shown), 'new-session');
  };
  /** The earlier session's note's Show current session and Stop session. */
  const noteActions: SessionNoteActions = { showCurrent: (workItemId) => openWorkItem(workItemId), stop: (sessionId) => stopping.stop(sessionId) };
  /** The note above the composer: New session in this work item…'s draft, or the work item's issue or earlier session's note. */
  const noteTree = (): ComponentChild => {
    const scope = session.scope();
    const selected = scope !== null && owners.opening() === null && !owners.cover.shown() ? listed.row() : null;
    const issue = selected !== null && selected.workItemId === scope!.workItemId ? (selected.issue ?? null) : null;

    // The note sits just above the composer, so it shows only where the composer does.
    const subagent = owners.subagents.shown();

    // A subagent shown takes no message: the way back to its session stands in the composer's place.
    if (subagent !== null) {
      return createPortal(
        renderSubagentNote(session.session(), (subagent.subagent?.parent ?? null) !== null, { back: () => owners.subagents.back(), session: () => owners.subagents.close(), retry: () => owners.subagents.retry() }, subagent.error),
        hosts.note,
      );
    }

    return createPortal(composer.draftNote() ?? renderSessionNote(session.session(), noteActions, scope?.earlier === true ? (scope.workItemId ?? null) : null, issue), hosts.note);
  };
  /** Each pane host's occupant; each pane's Markdown output runs its links through the page and draws its diagrams (`MarkdownBody`). */
  const panesTree = (main: PaneShown | null, side: PaneShown | null): ComponentChild =>
    h(DiagramsContext.Provider, { value: owners.diagrams }, h(MarkdownLinksContext.Provider, { value: owners.markdownLinks }, h(Panes, { hosts: [[hosts.panel, main], [hosts.detailBody, side]], scope: scrollScope(link) })));
  /** A kind's pane for the work item shown, as a pane host shows it. */
  const kindShown = (kind: TabKind, workItemId: number | null): PaneShown => ({ id: `${kind.id} ${(kind.id === 'browser' ? pool.frames() : null) ?? workItemId ?? ''}`, classes: kind.pane.classes?.() ?? [], content: h(kind.pane.Pane, { workItemId }) });
  /** The link tabs a pool ticket's draft has beside it, and its work item while it opens, and their pane. */
  const poolColumn = (row: PageRow) => ({
    strip: { fit: tabFit.fit, row: rowKey(row), kinds: [pool.strip], pick: () => owners.cover.showAgent(), close: pool.closeTabs, browse: owners.links.external, openWindow: siteWindow },
    website: { id: `browser ${pool.frames() ?? ''}`, classes: ['browser-pane'], content: h(pool.Pane, {}) }, // not UI text: a pane's ID
  });
  /** What the page shows: the main view, the pool ticket's link tabs beside its draft, the work item opening, whether the column has its own place, and the scope. */
  const shownNow = () => {
    const view = list.views.shown();
    const scope = session.scope();
    // Beside a pool ticket's draft, the column holds its link tabs alone.
    const poolRow = owners.cover.shown() ? pool.row() : null;
    // From the wide layout History, Artifacts, Console and Browser are a column of their own; embedded tabs covers the Browser tab's area.
    // While another work item opens, the columns keep their widths and the conversation's composer its place (opening.css), so nothing moves when it comes.
    // While Settings or Server is open, the right-hand detail panel hides so it gets full main area width.
    const pending = owners.opening();

    // A draft in the conversation's place has no column beside it but a pool ticket's link tabs.
    const covering = owners.cover.shown();

    const switching = pending === null && !covering ? owners.sessionOpening() : null;

    return { view, scope, pool: poolRow, pending, switching, covering, side: view === null && wide() && (inTabWindow() || (covering ? poolRow !== null : scope !== null || pending !== null)) };
  };
  /** A link tab's website in a window of its own, as the website shows in a tab only in the extension's page; null for another tab. */
  const siteWindow = (tab: TabView): (() => void) | null => {
    const { web } = tab;

    return web === undefined ? null : () => void owners.openOwnWindow(web);
  };
  const tabWindow = (tab: TabView): (() => void) | null => {
    return siteWindow(tab) ?? (tabs.routeOf(tab.id) === null ? null : () => tabs.toWindow(tab.id));
  };
  /** Titles a tab window by its tab and work item, and says which tab it is to the page that opened it. */
  const WindowTitle = ({ title, id, at }: { title: string; id: string; at: string }): null => {
    useLayoutEffect(() => void (document.title = title), [title]);
    useLayoutEffect(() => owners.places.say(id), [id, at]);
    return null;
  };
  /** What the page draws into its hosts for the state. Preact changes only what differs, so the focus, a selection, the scroll position and open menus stay. */
  const regions = (): ComponentChild[] => {
    const { view, scope, pool: poolRow, pending, switching, covering, side } = shownNow();
    /** The regions with this head, column head and panes; the note goes before the panes, so the conversation is scrolled against its final height. */
    const tree = (headTree: ComponentChild, sideHead: ComponentChild, main: PaneShown | null, sidePane: PaneShown | null): ComponentChild[] => [
      ...listHeaderTree(),
      createPortal(headTree, hosts.head),
      createPortal(side ? sideHead : null, hosts.detailHead),
      noteTree(),
      panesTree(main, sidePane),
    ];

    if (view === 'settings') {
      return [
        createPortal(barFrame(header.settings.SideHead()), hosts.sideHead),
        createPortal(headerDialogs(), hosts.listDialog),
        createPortal(barFrame(header.settings.MainHead()), hosts.head),
        createPortal(null, hosts.detailHead),
        createPortal(null, hosts.note),
        panesTree({ id: 'settings', classes: ['settings-pane'], content: header.settings.MainBody() }, null),
      ];
    }

    if (view === 'worktrees') {
      // The browser's list in the list's column, the worktree chosen in the conversation's place; on a phone each is a view of its own.
      return [
        createPortal(barFrame(h(header.worktrees.SideHead, null) as VNode), hosts.sideHead),
        createPortal(null, hosts.head),
        createPortal(null, hosts.detailHead),
        createPortal(null, hosts.note),
        // Where the list is a drawer, the worktree's strip opens it, as the icon strip's group buttons do over a work item.
        panesTree({ id: 'worktrees', classes: ['worktrees-pane'], content: h(header.worktrees.MainBody, { phone: isPhone(), openList: !isPhone() && list.drawer.mode() ? () => list.drawer.open() : undefined }) }, null),
      ];
    }

    if (appOf(view) !== null) {
      return [
        ...listHeaderTree(),
        createPortal(barFrame(h(AppHead, { apps: header.apps }) as VNode), hosts.head),
        createPortal(null, hosts.detailHead),
        createPortal(null, hosts.note),
        panesTree({ id: `app:${appOf(view)}`, classes: ['plugin-app-pane'], content: h(AppPane, { apps: header.apps, pages: owners.plugins, projects: listed.checked() }) }, null),
      ];
    }

    if (view === 'task-manager') {
      const address = header.dialogEnvironment.client().environment.address;

      // Server's head and navigation in the list's column, as Settings'; its page in the conversation's place.
      return [
        createPortal(barFrame(h(ServerSideHead, null) as VNode), hosts.sideHead),
        createPortal(headerDialogs(), hosts.listDialog),
        createPortal(barFrame(h(ServerHead, { held: header.held, plugins: serverPageParts(owners.plugins), pickers: { sessions: h(EnvironmentsPicker, { choices: header.dialogEnvironment.choices(), shown: header.held.shown().map((one) => one.address), toggle: header.held.toggleEnvironment, note: gaugeNote }), log: switcher() } }) as VNode), hosts.head),
        createPortal(null, hosts.detailHead),
        createPortal(null, hosts.note),
        panesTree({ id: 'task-manager', classes: ['task-manager-pane'], content: h(ServerPane, { load: gaugeLine, held: header.held, plugins: serverPageParts(owners.plugins), address, fetch: readLog, onOpenWorkItem: (workItemId, at) => void selecting.select(workItemId, null, false, header.environments.of(at)?.environment.own === false ? at : null), phone: isPhone(), sheet: filterSheet }) }, null),
      ];
    }

    const ticket = !covering || owners.cover.pool() === null ? null : listed.rowByKey(owners.cover.pool()!);

    if (ticket !== null) {
      // As a not-started work item: its head, its draft's stage over the note and the composer, and its link tabs in the column, or on a narrow
      // page in one strip after Agent.
      const { strip, website: pane } = poolColumn(ticket);
      const website = poolRow === null ? null : pane;
      const stage = { id: `pool-start:${rowKey(ticket)}`, classes: [], content: h(LaunchStage, { title: t('common.workItem.notStarted.status') }) };

      return tree(
        [headControls(barFrame(renderPoolHead(ticket, link.offline()))), side || website === null ? null : renderTabs(pool.covers() ? 'browser' : choice.home.id, { ...strip, kinds: [choice.home, pool.strip] })],
        renderSideSwitch('browser', strip, renderMaximize(layout.maximized(), () => maximizePanel(!layout.maximized()))),
        website !== null && pool.covers() ? website : stage,
        side ? website : null,
      );
    }

    if (covering) {
      // Its head and a line of what it is for; the note and the composer below are its draft's.
      return tree(headControls(barFrame(renderNewSessionHead())), null, { id: 'new-session', classes: [], content: h(NewSessionStage, { session: header.newSession, lookOf: (project) => listed.lookOf(project) }) }, null);
    }

    // A tab window says in its one pane that no work item shows, or why it did not open.
    if (inTabWindow() && (pending === null ? scope === null : pending.error !== null)) {
      return [panesTree(null, pending === null ? { id: 'no-work-item', classes: [], content: renderNoWorkItem(link.connected()) } : { id: 'opening', classes: [], content: renderOpening(pending, owners.openingActions) })];
    }

    if (scope === null || pending !== null) {
      // The link tabs of the pool ticket the work item started from stay as they are.
      const carried = pool.carried();
      const column = carried === null || !side ? null : poolColumn(carried);

      return tree(
        pending === null ? null : [headControls(barFrame(renderOpeningHead(pending))), side ? null : renderOpeningTabs(false)],
        column !== null ? renderSideSwitch('browser', column.strip, renderMaximize(layout.maximized(), () => maximizePanel(!layout.maximized()))) : pending === null ? null : renderOpeningTabs(true),
        pending === null
          ? { id: 'no-work-item', classes: [], content: renderNoWorkItem(link.connected()) }
          : { id: 'opening', classes: [], content: renderOpening(pending, owners.openingActions) },
        column !== null ? column.website : side && pending !== null ? { id: 'opening-side', classes: [], content: renderOpeningSide(pending) } : null,
      );
    }

    const strip = { fit: tabFit.fit, row: rowKey({ workItemId: scope.workItemId, ticketId: null }), kinds, pick: tabs.pickNamed, out: tabs.out, close: tabs.closeTabs, browse: owners.links.external, openWindow: tabWindow };

    // A session of the work item opening: the head names it at once, and the placeholder takes the conversation's place alone.
    const { earlier: _shown, ...current } = scope;
    const headed =
      switching === null
        ? { scope, session: session.session() }
        : { scope: switching.sessionId === null ? { ...current, sessionId: scope.workItem?.sessionId ?? null } : { ...current, sessionId: switching.sessionId, earlier: true as const }, session: null };
    const main = choice.main();
    const tab = inTabWindow() ? stripTabs({ shown: choice.side().id, layout: 'wide', pick: tabs.pickNamed }, kinds).find((one) => one.selected) : undefined;

    return [
      tab === undefined ? null : h(WindowTitle, { title: `${tab.label} · ${scope.title}`, id: tab.id, at: `${scope.workItemId ?? ''} ${scope.sessionId ?? ''}` }),
      ...tree(
        [headControls(barFrame(renderHeader({ ...headed, header: listed.shownHeader(), row: listed.row(), offline: link.offline(), subagents: subagentMenu() }, ports.now(), drafting()))), side ? null : renderTabs(main.id, strip)],
        renderSideSwitch(choice.side().id, strip, renderMaximize(layout.maximized(), () => maximizePanel(!layout.maximized()))),
        switching !== null && main.id === 'conversation' ? { id: 'opening', classes: [], content: renderOpening({ workItemId: switching.workItemId, title: scope.title, error: null }, owners.openingActions) } : kindShown(main, scope.workItemId),
        side ? kindShown(choice.side(), scope.workItemId) : null,
      ),
      // What is seen, whether the newest card is in view, and the card a link wants.
      h(seen.Check, null),
      h(cards.Waiting, null),
      h(cards.Wanted, null),
    ];
  };
  /**
   * The changes the page's tree draws again on, at most once a frame: every slice but the composer's own, which it draws itself, and the
   * hold-to-talk button's, which draws itself again on its own; of the composer's, only dictation's, the end of a stopped dictation's live words
   * and the messages on their way, which the conversation shows.
   */
  const pageDraws = perFrame(
    [
      store.changes(['composer', 'composerList', 'attachments', 'holdToTalk']).subscribe,
      // The root's class for the hold-to-talk button follows a touch screen coming or going, and the screen turning.
      (run) => owners.holdTalk.subscribe((next, before) => (next.touch !== before.touch || next.portrait !== before.portrait) && run()),
      // The hold-to-talk button shows again once the last words of the composer's stopped dictation are in, and the composer's mic is no longer held.
      (run) => composer.subscribe((next, before) => (next.dictation !== before.dictation || next.micHold !== before.micHold || (next.dictation === 'off' && next.live === '' && before.live !== '') || next.pending !== before.pending) && run()),
    ],
    ports.frame ?? nextFrame,
  );
  /**
   * The root's classes, which the stylesheets lay the page out by, as the tree's first child, so the list's rows and the panes take their places
   * in that layout: on a narrow screen the list and the conversation are each a full-width view (shell.css), the list showing until a work item
   * is opened; where the tabs fold into the conversation's, the composer and the note show only on the Agent tab; a pool ticket's website on a narrow page has no
   * composer either (`hidden`). The toast shows at the top (`toast-top`, toast.css) while Hold to talk is on with a touch
   * screen, and in a window too narrow for the History and Artifacts column, whose bottom right corner is the composer's; while the button holds
   * the composer's mic, it keeps clear of the composer (`hold-talk-box`). On a phone, a work item open, with neither Settings nor Server over
   * it, takes the bottom bar's place (`work-item-open`). While questions are open, the conversation leaves room for their chip (`questions-open`).
   */
  const RootClasses = (): null => {
    const { view, scope, pending, switching, covering, side } = shownNow();
    const listing = view === 'settings' ? header.settings.drill() === 'nav' : view === 'task-manager' ? header.held.get().drill === 'nav' : view === 'worktrees' ? header.worktrees.get().selected === null : !layout.workItemOpen() && view === null;
    const classes: ReadonlyArray<[string, boolean]> = [
      ['listing', listing],
      ['settings-open', view === 'settings'],
      ['server-open', view === 'task-manager'],
      ['wide', side],
      // The conversation shows the logo, for want of a session or of messages, so the column beside it shows none (emptyState.css).
      ['empty-conversation', side && !layout.maximized() && !covering && pending === null && scope !== null && (session.session() === null ? composer.start.summary() === null : session.items().length === 0 && session.session()?.gone !== true)],
      ['item-opening', pending !== null || switching !== null],
      ['worktrees-open', view === 'worktrees'],
      ['app-open', appOf(view) !== null],
      ['off-conversation', view !== null || composer.hidden()],
      ['subagent-shown', owners.subagents.shown() !== null],
      ['toast-top', owners.holdTalk.enabledOnTouch() || !layout.wide()],
      ['hold-talk-box', owners.holdTalk.boxed()],
      ['questions-open', cards.open()],
      ['work-item-open', view === null && layout.workItemOpen()],
      // New session, a pool ticket's start and a not-started work item's Agent tab draw the New session screen (newSession.css).
      ['launch-open', view === null && ((owners.cover.shown() && !pool.covers()) || (pending === null && choice.main().id === 'conversation' && !composer.hidden() && composer.start?.summary() != null))],
    ];

    useLayoutEffect(() => {
      for (const [name, on] of classes) root.classList.toggle(name, on);
    }, classes.flat());
    return null;
  };
  /** Why the hold-to-talk button is dimmed while a work item or session opening covers the conversation shown; null with none. */
  const holdCovered = (): string | null => (owners.opening() !== null || owners.sessionOpening() !== null ? t('conversation.hold.opening.note') : null);
  /** The mobile sticky bottom navigation bar, drawn into its host by the page's tree. */
  const PhoneBar = (): ComponentChild => {
    const { views } = list;

    return h(PhoneNavBar, {
      active: views.shown() ?? 'work',
      app: header.apps.apps()[0] ?? null,
      onWorkItems: () => {
        const away = views.shown();

        views.show(null, () => ((away !== null && away !== 'worktrees') || !layout.listing()) && browsing.showList());
      },
      // Worktrees again from a worktree goes back to the list.
      onShow: (view) => (view === 'worktrees' && views.shown() === 'worktrees' ? header.worktrees.back() : views.show(view)),
    });
  };
  /**
   * The worktree browser's list in the list's column, then the drawer's classes, as the work items' rows set them: before the page's focus slot,
   * so a drawer opened on the list shows before the focus goes into it.
   */
  const WorktreeList = (): ComponentChild => {
    useLayoutEffect(() => list.drawer.draw());
    return h(header.worktrees.List, null);
  };
  /** The page's tree: each region drawn into its host, drawn again after each change of the state it draws. */
  const Page = (): ComponentChild => {
    useSlice(pageDraws);
    const { view, covering } = shownNow();

    return [
      h(RootClasses, null),
      createPortal(view === 'settings' ? header.settings.SideNav() : view === 'task-manager' ? h(ServerNav, { held: header.held, plugins: serverPageParts(owners.plugins) }) : view === 'worktrees' ? h(WorktreeList, null) : h(list.Rows, null), hosts.list),
      createPortal(h(list.IconStrip, { meters: gauges().map(({ id, parts }) => ({ id, strip: parts.strip })) }), hosts.iconStrip),
      createPortal(h(PhoneBar, null), hosts.phoneBar),
      h(composer.Shows, null),
      createPortal(h(owners.holdTalk.Button, { covered: holdCovered() }), hosts.holdTalk),
      // Before the panes, so a pane that focuses what it drew has the last word.
      h(focus.Take, null),
      // A row's form, or the question before a choice discards New session in this work item…'s message.
      createPortal(h(Fragment, null, h(list.Form, null), h(composer.LeaveAsk, null)), hosts.dialog),
      ...regions(),
      h(consoles.Covered, null),
      h(workTabs.Keep, null),
      h(StripFit, null),
      h(list.Fit, null),
      h(owners.links.Place, null),
      h(PlaceMenus, { root }),
      h(connection.Screen, { workItem: view === null && !covering }),
      h(browsing.Route, null),
      h(layers.Sync, null),
    ];
  };
  /** The shown strip's room for its tabs (tabs.ts), measured after a draw; true when it changed, so the page draws again. */
  const stripHost = (): HTMLElement => (wide() ? hosts.detailHead : hosts.head);
  const fitStripTabs = (): boolean => tabFit.measure(stripHost().querySelector<HTMLElement>('.tabs'));
  /** Fits the shown strip's tabs to their room after each draw, and again as a strip widens or narrows. */
  const StripFit = (): null => {
    useLayoutEffect(() => void fitStripTabs());
    useLayoutEffect(() => {
      let stripWidth = -1;
      const strips = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
        const width = stripHost().getBoundingClientRect().width;

        if (width !== stripWidth) {
          stripWidth = width;
          fitStripTabs();
        }
      }) : null;

      strips?.observe(hosts.detailHead);
      strips?.observe(hosts.head);
      return () => strips?.disconnect();
    }, []);
    return null;
  };

  // On a phone a message an action shows scrolls clear of the bottom navigation bar, whatever its height, and 0 while a work item hides it (shell.css).
  const phoneBarSized = typeof ResizeObserver === 'function' ? new ResizeObserver(() => root.style.setProperty('--vc-phone-bar-height', `${hosts.phoneBar.offsetHeight}px`)) : null;

  phoneBarSized?.observe(hosts.phoneBar);
  signal.addEventListener('abort', () => phoneBarSized?.disconnect());
  // Escape restores the maximized column, after the parts under the page's root, the drawer last (drawer.ts), have had it; a console typing into
  // its session stops its keys first (console.ts), so its Escape stays the session's.
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && layout.maximized() && !inTabWindow() && event.target instanceof Node && root.contains(event.target)) {
      event.preventDefault();
      maximizePanel(false);
    }
  }, { signal });

  /** The tree's own element, which draws each region into its host through a portal; it is in no host itself. */
  const appRoot = document.createElement('div');

  return {
    maximizePanel,
    mount: () => mount(appRoot, h(Page, null)),
    close: () => {
      pageDraws.stop();
      // The page's components end with it, and with them their listeners and observers; the tab strips' More menus listen on the document while open.
      unmount(appRoot);
    },
  };
}
