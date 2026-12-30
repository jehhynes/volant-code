// The link tabs: the work item's embedded link tabs and their Browser pane, a pool ticket's link tabs
// beside its start draft, the bridge to the browser extension (its host's messages, its Volant Code tab group) and the website frame's
// place under the page's layers. Its state is the link tabs' slice (linksSlice.ts); it reads the page through the owners' selectors and acts
// through their commands, and the page reaches it through what it returns and draws on the slice's changes.
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { h } from 'preact';
import type { ComponentType } from 'preact';
import { BROWSER_EXTENSION_ID } from '@volant/shared/folders/serverRecord';
import type { LinkKinds } from '@volant/domain/links/linkKinds';
import { t } from '../language/pageTexts.js';
import type { PageMoments } from '../shell/moments.js';
import type { PageLayers } from '../shell/layers.js';
import type { TabSetPart } from './tabSets.js';
import { useAfterDraw } from '../shell/frame.js';
import type { Store } from '../shell/store.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { ListSlice } from '../list/listSlice.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { NewSessionCover } from '../list/newSession.js';
import type { SeenMarks } from '../conversation/seenMarks.js';
import type { WebSettingsSlice } from '../settings/webSettings.js';
import type { TabCommands } from './tabCommands.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import { canInstallExtension, frameCover, IframeBrowser, IFRAME_EXTENSION_ID, IFRAME_RENEW_MS, postToHost } from './iframeBrowser.js';
import type { BrowserIdentity, FrameCover } from './iframeBrowser.js';
import { hostMessage } from '@volant/shared/routes/embedding';
import { frameLinks, frameUrl, isLinkSet } from './linkTab.js';
import { poolRowKey } from '../list/listState.js';
import type { LinkSet } from './linkTab.js';
import { linksSlice } from './linksSlice.js';
import { lightScheme } from '../shell/scheme.js';
import { linksKind, linksStrip } from './linkTabs.js';
import { BrowserPane } from './browserPane.js';
import type { StripKind, TabKind, TabView } from './tabs.js';

/** How long the page waits for the browser extension to say it opened a link before opening a tab itself, within a click's activation. */
export const LINK_ANSWER_MS = 2_000;
/** How much sooner the extension stops starting a link the page asked for than the page stops waiting. */
const LINK_MARGIN_MS = 500;
/** How often the website frame's place is sent again, so a host that missed one catches up. */
const PLACE_MS = 5_000;

/** What the link tabs take from the browser and the page's shell. */
export interface LinksPorts {
  /** The page's store, which the link tabs' slice is added to. */
  store: Store;
  /** The link kinds that name the link tabs. */
  linkKinds: LinkKinds;
  /** The page's layers, which the website frame lies over. */
  layers: PageLayers;
  /** Ends the link tabs' listeners, timers and frame with the page. */
  signal: AbortSignal;
  /** Sends a message to the Chrome extension with that ID, answering null without one; `chrome.runtime.sendMessage` when left out. */
  toExtension?(extensionId: string, message: Record<string, unknown>): Promise<unknown>;
  /** Whether this browser can install the extension; read from `navigator` (`canInstallExtension`) when left out. */
  installable?(): boolean;
  /** Opens a link in a new browser tab. */
  openNewTab(url: string): void;
  now(): number;
  /** Whether the page has the phone's layout. */
  phone(): boolean;
  /** The pane hosts the website frame's slot lies in, whose size moves it. */
  readonly panes: readonly HTMLElement[];
  /** The page's moment the link tabs follow: each stream event once all its slices are written. */
  readonly moments: Pick<PageMoments, 'event'>;
}

/** The owners whose selectors the link tabs read and whose commands they call, each as its module exports them. */
export interface LinksOwners {
  /** Whether embedded link tabs are enabled (`web.iframeBrowser`). */
  settings: Pick<WebSettingsSlice, 'iframeBrowser' | 'subscribe'>;
  connection: Pick<ConnectionSlice, 'connected'>;
  /** The open work item's row, whether it is in Ready for review, the source kinds' logos and any row by its key. */
  list: Pick<ListSlice, 'row' | 'itemRow' | 'review' | 'done' | 'icons' | 'iconsOf' | 'rowByKey' | 'subscribe'>;
  session: Pick<SessionSlice, 'scope' | 'session' | 'state' | 'subscribe'>;
  /** The work item asked for and the one opening under its placeholder. */
  selection: Pick<SelectionSlice, 'wanted' | 'wantedEnvironment' | 'placeholder' | 'subscribe'>;
  /** Opens a work item, as a row's click does (selectCommands.ts); typed here, since the selection's commands take the link tabs. */
  selecting: { select(workItemId: number, sessionId?: string | null, behind?: boolean, environment?: string | null): unknown };
  tabs: Pick<TabCommands, 'shown' | 'choose' | 'show' | 'saveTab' | 'closeTab' | 'ready'>;
  /** The extension's host says whether it has the focus, for the page's seen marks. */
  seen: Pick<SeenMarks, 'hostFocus'>;
  /** Opens the browser extension download in Settings. */
  openExtension(): void;
  /** Whether the phone's list shows in the conversation's place, where no website frame shows, and whether the column has its own place or is maximized. */
  layout: Pick<PageLayoutSlice, 'listing' | 'wide' | 'maximized'>;
  /** The draft in the conversation's place, whose pool ticket the link tabs follow; and a narrow page's choice between the two. */
  cover: Pick<NewSessionCover, 'shown' | 'pool' | 'agent' | 'showAgent' | 'end' | 'subscribe'>;
  /** History's tab kind: a work item with links opens on Browser while History is closed. */
  history: { readonly kind: Pick<TabKind, 'shows'> };
  /**
   * The list, which runs a row's control once its work item shows (listFeature.ts `forRow`) and opens a row's link outside the page where no tab
   * takes it (`openOutside`); built after the link tabs and typed here, since it opens their pool ticket's links.
   */
  rows(): { forRow(key: string, run: () => void, opens: boolean): void; openOutside(row: PageRow, url: string): void };
}

/** The link tabs of the pool ticket whose start draft shows in the conversation's place (newSession.ts), beside that draft. */
export interface Pool {
  /** The row key of the pool ticket that covers the work item, with link tabs or without; null with none. */
  shown(): string | null;
  /** The row of the pool ticket shown while it has link tabs open here; null else, when its draft has the page alone. */
  row(): PageRow | null;
  /** Whether its website stands in the draft's place: on a narrow page, while its Agent tab is not chosen. */
  covers(): boolean;
  /** Whether its website hides its draft: there, or in the column maximized over the page. */
  hides(): boolean;
  /** The row of the work item opening with the link tabs of the pool ticket it started from, which stay while it opens; null with none. */
  carried(): PageRow | null;
  /** Whether this page can show `row`'s links beside its draft: a pool ticket's with a web link, in the extension's host. */
  embeds(row: PageRow): boolean;
  /** Selects the shown pool ticket's link tab for `url`, else the one it last showed, opening it again if closed; nothing where the page embeds none. */
  open(url?: string | null): void;
  /** A tab of the work item under it was chosen: the work item shows again. */
  end(): void;
  /** The pool ticket's link tabs. */
  readonly strip: StripKind;
  /** Closes some of them, and chooses `keep` where that closed the one shown. */
  closeTabs(ids: readonly string[], keep: TabView | null): void;
  /** The Browser pane, the work item's too, so it stays as it is while the ticket's work item takes its place. */
  readonly Pane: ComponentType;
  /** What the Browser pane is of (`frames` in linksSlice.ts), the same for a pool ticket and the work item started from it. */
  frames(): number | null;
}

/** The link tabs as the page composes them: their tab kind and what the page asks of them by name. */
export interface Links {
  readonly kind: TabKind;
  /** In the page's tree, after every other part: the frame's place, measured from what the page drew, goes to the host. */
  readonly Place: ComponentType;
  /** `links` in a work item's kept tabs: its link tabs as left (`LinkSet`). */
  readonly tabs: TabSetPart;
  readonly pool: Pool;
  /** Opens a web link's tab, named `name` when the work item has none for it, or selects the tab it has; without `chosen`, as for a route, never in a browser tab. */
  openLink(url: string, name?: string, chosen?: boolean): void;
  /**
   * Opens a row's web link: in its work item's link tab, else in the extension's tab group while embedded link tabs are on in the extension's
   * host, else outside the page (the list's `openOutside`); a pool ticket's shows with `pool.open`.
   */
  openRowLink(key: string, row: PageRow, url: string): void;
  /**
   * Opens a web link in Markdown text that would open in a new tab, as a reply's: in its own embedded tab, else in the extension's tab group when
   * it answers and embedded link tabs are on in the extension's host; false when neither can, so the browser opens it.
   */
  openTextLink(url: string, name: string): boolean;
  /**
   * More actions' Open in the extension: on an ordinary page, with embedded link tabs enabled and the extension answering, asks the extension
   * to open Volant Code in its host and resolves to why it could not, or null. Null where More actions does not offer it.
   */
  hostLaunch(): (() => Promise<string | null>) | null;
  /** Opens a link in a normal browser tab. */
  external(url: string): void;
  /** The page shows another environment's work items: no link tabs of the one before follow. */
  environmentChanged(): void;
  /** A work item was chosen: what the extension's host asked to show for another waits no more. */
  selected(workItemId: number): void;
  /** The work item's select was refused: what the extension's host asked to show for it waits no more. */
  refused(workItemId: number): void;
  /** Runs `listener` after each change of the link tabs' state, until the returned function is called. */
  subscribe(listener: () => void): () => void;
}

/** Reads the extension through `chrome.runtime.sendMessage`, which `externally_connectable` allows; null without one. */
const sendMessage = (extensionId: string, message: Record<string, unknown>): Promise<unknown> => {
  const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?(id: string, message: unknown, callback: (answer: unknown) => void): void; lastError?: unknown } } }).chrome?.runtime;

  if (runtime?.sendMessage === undefined) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => runtime.sendMessage!(extensionId, message, (answer) => resolve(runtime.lastError === undefined ? (answer ?? null) : null)));
};

export function linksFeature(ports: LinksPorts, owners: LinksOwners): Links {
  const { signal, layers } = ports;
  /** Whether another work item is opening under its placeholder. */
  const opening = (): boolean => owners.selection.placeholder() !== null;
  const toExtension = ports.toExtension ?? sendMessage;
  /** Whether this browser can install the extension embedded link tabs need, as desktop Chrome and Edge can, and a phone's or Safari's cannot. */
  const installable =
    ports.installable?.() ??
    canInstallExtension({
      userAgent: navigator.userAgent,
      userAgentData: (navigator as Navigator & BrowserIdentity).userAgentData,
      ...(typeof window.matchMedia === 'function' ? { finePointer: window.matchMedia('(any-pointer: fine)').matches } : {}), // not UI text: a media query
    });
  const tabs = linksSlice(ports.store, ports.linkKinds);
  /** Whether the extension's host shows this page: only its frame may frame the page, and only while embedded link tabs are enabled (`frame-ancestors`). */
  const hosted = window.parent !== window;
  /**
   * Whether embedded link tabs are on for this page: enabled, and the page shows in the extension's host, the only place they work. Elsewhere, as
   * in a browser tab, the installed app or on a phone, links open as with them off.
   */
  const embedding = (): boolean => owners.settings.iframeBrowser() && hosted;
  /**
   * Whether this page shows embedded link tabs: they are on (`embedding`), and this browser can install the extension or has it answering. Where
   * it can do neither, the page makes no Browser tabs; its links open as ordinary links do.
   */
  const browserTab = (): boolean => embedding() && (installable || tabs.embedded());
  /**
   * Whether a link opens in the extension's Volant Code tab group: the extension answered that it opens them, and embedded link tabs are on
   * (`embedding`). Otherwise links open in ordinary browser tabs.
   */
  const tabGroup = (): boolean => embedding() && tabs.tabGroup();
  /**
   * Opens a web link in the extension's Volant Code tab group, one tab per kind, while `tabGroup` holds and no embedded link tab shows the links;
   * runs `otherwise` without it, or when the extension does not open it.
   */
  const openTab = (url: string, otherwise: () => void): void => {
    if (!tabGroup()) {
      otherwise();
      return;
    }

    // Chrome keeps a click's activation for about five seconds, so `otherwise` waits at most LINK_ANSWER_MS for the answer and can still open
    // a tab. An extension that does not answer in time is not asked again until it answers the next `links` probe.
    let settled = false;
    const fallBack = (): void => {
      // A page that has ended opens nothing.
      if (!settled && !signal.aborted) {
        settled = true;
        otherwise();
      }
    };
    const late = setTimeout(() => {
      tabs.tabGroupAnswered(false);
      fallBack();
    }, LINK_ANSWER_MS);

    signal.addEventListener('abort', () => clearTimeout(late), { once: true });

    // The extension refuses a link whose turn comes after `until`, on the same computer's clock, so a slow open seldom lands beside the page's own tab.
    void toExtension(BROWSER_EXTENSION_ID, { type: 'open', url, until: ports.now() + LINK_ANSWER_MS - LINK_MARGIN_MS }).then((answer) => {
      clearTimeout(late);

      if ((answer as { opened?: unknown } | null)?.opened === true) {
        settled = true;
      } else {
        fallBack();
      }
    });
  };
  const workItemId = (): number | null => owners.session.scope()?.workItemId ?? null;
  const itemLinks = (): boolean => frameLinks(ports.linkKinds, owners.list.row()).length > 0 || (tabs.linkItem() !== null && tabs.linkItem() === owners.session.scope()?.workItemId);
  /** Whether the Browser tab shows: embedded tabs enabled for this page, and links of the open work item to show; the operator's History or Browser choice stays. */
  const showBrowser = (): boolean => browserTab() && itemLinks();
  /** Whether this page can show a pool ticket's links: in the extension's host, for a ticket with a web link. */
  const poolEmbeds = (row: PageRow): boolean => row.workItemId === null && row.ticketId !== null && !ports.phone() && browserTab() && iframe.available && frameLinks(ports.linkKinds, row).length > 0;
  /**
   * The pool ticket whose link tabs the page follows, while its start draft shows. It has no work item, so the server is told nothing and keeps
   * the page's work item, which shows again when its row is chosen.
   */
  const poolTicket = (): PageRow | null => {
    const key = owners.cover.pool();
    const row = key === null ? null : owners.list.rowByKey(key);

    // Not `browserTab`, which a host's wait for a tab's site rules can turn off for a moment.
    return row === null || row.workItemId !== null || ports.phone() || !embedding() || frameLinks(ports.linkKinds, row).length === 0 ? null : row;
  };
  /** The pool ticket while it has a link tab open, so its website shows. */
  const poolRow = (): PageRow | null => (iframe.tabs.length === 0 ? null : poolTicket());
  /** The row of the work item opening that takes over the followed pool ticket's tabs, or took them over; null with none. */
  const taking = (): PageRow | null => {
    const id = owners.selection.placeholder()?.workItemId ?? null;
    const row = id === null ? null : owners.list.itemRow(id);
    const item = tabs.item();

    // A pool ticket still listed did not start: the work item is an earlier one of its ticket.
    return row !== null && (tabs.carried(id) || (typeof item === 'string' && poolRowKey(row) === item && owners.list.rowByKey(item) === null)) ? row : null;
  };
  /** That row once the work item has the tabs, while one is open. */
  const carriedRow = (): PageRow | null => (typeof tabs.item() === 'number' && browserTab() && iframe.tabs.length > 0 ? taking() : null);
  const poolCovers = (): boolean => !owners.layout.wide() && !owners.cover.agent() && poolRow() !== null;
  const openPool = (url: string | null = null): void => {
    const row = poolTicket();

    if (row === null || !poolEmbeds(row)) return;

    iframe.follow(row);
    iframe.open(url ?? (iframe.selected !== '' ? iframe.selected : frameLinks(ports.linkKinds, row)[0]!.url));
    owners.cover.showAgent(false);
  };
  const browserReady = (): boolean => iframe.available && owners.session.scope() !== null;
  /** Opens a web link in its link tab, one named `name` when the work item has none for it (`frameLink`), else as `openTab` does. */
  const openBrowserLink = (url: string, name = ''): void => {
    iframe.follow(owners.list.row());
    if (iframe.open(url, workItemId(), name)) {
      tabs.linkedIn(workItemId());
      owners.tabs.show(kind);
      owners.tabs.saveTab();
    } else openTab(url, () => ports.openNewTab(url));
  };
  /** Opens a web link of the conversation or History: in a link tab while the extension shows them, else as `openTab` does. */
  const openWebLink = (url: string, name: string): void => {
    if (browserReady()) openBrowserLink(url, name);
    else openTab(url, () => ports.openNewTab(url));
  };
  /**
   * Opens a web link's tab, named `name` when the work item has none for it, or selects the tab it has. Without `chosen`, as for a route, it is
   * kept among the work item's link tabs and selected, with or without the extension, never opened in a browser tab.
   */
  const openLink = (url: string, name = '', chosen = true): void => {
    const w = workItemId();

    if (!chosen) {
      if (w !== null && browserTab() && frameUrl(url)) {
        const kept = iframe.kept(w) ?? { open: [], closed: [], selected: '' };

        iframe.restore(w, { ...kept, open: kept.open.some((one) => one.url === url) ? kept.open : [...kept.open, { url, name: '' }], selected: url });
        tabs.linkedIn(w);
        owners.tabs.choose(kind);
      }
    } else if (browserTab() && !iframe.available && iframe.select(url)) {
      // Without the extension a link tab selects all the same, and its pane offers the link in a browser tab.
      owners.tabs.show(kind);
    } else {
      openWebLink(url, name);
    }
  };
  /** Whether the work item's links can show in embedded tabs. */
  const browserUseful = (): boolean => browserTab() && iframe.ready && owners.list.row() !== null && itemLinks();
  /** Whether the link tabs shown are not the work item's the server has the page on: a pool ticket's, or its work item's while that opens. */
  const apart = (): boolean => poolRow() !== null || carriedRow() !== null;
  /** A link's tab or its More row chosen. */
  const showTab = (url: string): void => {
    if (apart()) {
      owners.cover.showAgent(false);
      // Without the extension, as after it stopped answering, the tab selects all the same, and its pane offers the link in a browser tab.
      if (!iframe.open(url)) {
        iframe.select(url);
      }
    } else {
      openLink(url);
    }
  };
  /** A link tab's close mark. */
  const closeTab = (url: string): void => {
    if (apart()) {
      iframe.close(url);
    } else {
      owners.tabs.closeTab(`link:${url}`);
    }
  };
  /** Opens a link the website frame cannot show in a browser tab. */
  const external = (url: string): void => {
    if (frameUrl(url)) ports.openNewTab(url);
  };
  /** Offers the extension's download in Settings, as the Browser pane does without the extension. */
  const getExtension = (): void => owners.openExtension();
  /** The logos of the environment that holds the work item. */
  const rowIcons = () => {
    const row = owners.list.row();

    return row === null ? owners.list.icons() : owners.list.iconsOf(row);
  };
  /** The logos of the environment that holds the row whose tabs show, a pool ticket's or a work item's. */
  const paneIcons = () => {
    const row = poolRow() ?? carriedRow();

    return row === null ? rowIcons() : owners.list.iconsOf(row);
  };
  const Pane = () => {
    const row = poolRow() ?? carriedRow();

    return h(BrowserPane, { iframe, links: tabs, row: row ?? owners.list.row(), review: row === null && owners.list.review(), external, getExtension, icons: paneIcons });
  };
  const shownAt = (url: string): string => tabs.location(url)?.at ?? url;
  const kind: TabKind = linksKind({
    open: showTab,
    close: closeTab,
    links: () => (browserTab() ? iframe.tabs : undefined),
    closed: () => (browserTab() ? tabs.closedLinks() : []),
    link: () => iframe.selected,
    browser: () => showBrowser(),
    icons: rowIcons,
    at: shownAt,
    iframe: () => iframe,
    Pane,
    openLink: (url) => openLink(url, '', false),
    choose: () => owners.tabs.choose(kind),
    useful: () => browserUseful(),
    // A work item with links opens on Browser, not only before any session: one with no state yet, or with History closed.
    ahead: () => owners.session.state() === null || !owners.history.kind.shows(),
    // One started from its pool ticket opens on Agent where the column folds, as Start was pressed there.
    first: () => browserUseful() && owners.session.session() === null && !tabs.carried(workItemId()),
  });
  /** Shows what the host asked for once its work item shows with the frame ready. */
  const applyHostSelection = (): void => {
    const request = tabs.waiting();
    if (request === null || owners.cover.shown() || !iframe.ready || owners.session.scope()?.workItemId !== request.workItemId || owners.selection.wanted() !== request.workItemId) return;
    tabs.drop();
    iframe.follow(owners.list.row());
    openBrowserLink(request.url);
  };
  const iframe = new IframeBrowser({
    tabs,
    send: (message) => toExtension(IFRAME_EXTENSION_ID, message),
    external: (url) => external(url),
    now: ports.now,
    done: () => owners.list.done(),
  });

  // What the extension answered changed: the work item opens on its opening tabs again the first time it embeds them since it stopped, and what
  // the host asked to show may show now.
  tabs.answers((becameReady) => {
    if (becameReady) owners.tabs.ready();
    applyHostSelection();
  });
  // The sibling frame draws over the page, so the host cuts each of the page's floating layers (layers.ts) that overlaps the frame out of it:
  // the layer shows and takes the pointer, and a modal backdrop darkens the frame and takes the pointer.
  const frameLayers = (): FrameCover | null => {
    const slot = iframe.slotRect();
    if (slot === null) return null;
    return frameCover(slot, layers.floating(), layers.backdrops(), layers.modal());
  };
  /** Tells the extension's host where the website frame shows, if it shows, and what of the page covers it. */
  const reportFrames = (): void => {
    if (signal.aborted) return;
    // With no Browser tab no frame shows, so the layers over one are not looked for: reportFrames runs at every draw.
    const shown = browserTab();
    iframe.place(shown && owners.connection.connected() && (carriedRow() !== null ? owners.layout.wide() : !opening() && (owners.cover.shown() ? poolRow() !== null && (owners.layout.wide() || poolCovers()) : showBrowser() && owners.tabs.shown() === kind)) && !owners.layout.listing() ? frameLayers() : null);
  };

  const iframeRenew = setInterval(() => void iframe.renew(), IFRAME_RENEW_MS);
  const resumeIframe = (): void => {
    if (embedding() && owners.connection.connected() && document.visibilityState !== 'hidden') { void iframe.renew(); reportFrames(); }
  };
  window.addEventListener('focus', resumeIframe, { signal });
  document.addEventListener('visibilitychange', resumeIframe, { signal });
  window.addEventListener('message', (event) => {
    if (window.parent === window || event.source !== window.parent || event.origin !== `chrome-extension://${IFRAME_EXTENSION_ID}`) return;
    const message = hostMessage(event.data, location.href);
    if (message?.type === 'volant-iframe-resume') resumeIframe();
    if (message?.type === 'volant-iframe-focus') owners.seen.hostFocus(message.focused);
    if (message?.type === 'volant-iframe-location') {
      if (message.back === undefined) iframe.located(message.url, message.at, message.refused, null, null, message.item);
      else iframe.located(message.url, message.at, message.refused, message.error ?? null, { back: message.back, forward: message.forward, loading: message.loading }, message.item);
    }
    if (message?.type === 'volant-iframe-select') {
      tabs.wait(message.workItemId, message.url);
      // The extension asks the page's own environment's server. A draft over the work item gives way as it does to a click on the work item's row.
      if (owners.cover.shown() || owners.session.scope()?.workItemId !== message.workItemId || owners.selection.wanted() !== message.workItemId || owners.selection.wantedEnvironment() !== null) owners.selecting.select(message.workItemId, null, false, null);
      applyHostSelection();
    }
  }, { signal });
  window.addEventListener('pagehide', () => iframe.configure(false), { signal });
  window.addEventListener('pageshow', () => { if (tabs.atLoad() === owners.settings.iframeBrowser()) iframe.configure(embedding()); }, { signal });
  /** Opens Volant Code in the extension's host; an older extension, which refuses a launch with no link, is not asked. */
  const launchHost = (): Promise<string | null> => (tabs.hostLaunch() ? iframe.launch() : Promise.resolve(t('tabs.extension.old.error')));
  const iframePlace = setInterval(() => reportFrames(), PLACE_MS);
  const browserResize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => reportFrames()) : null;

  for (const pane of ports.panes) {
    browserResize?.observe(pane);
  }

  // A layer opened, closed, resized or moved.
  layers.follow(() => reportFrames());
  // Frame visibility is reported again when the page comes back to the front or into view, and hidden when the page goes away, as on a reload.
  window.addEventListener('focus', () => reportFrames(), { signal });
  document.addEventListener('visibilitychange', () => reportFrames(), { signal });
  // A page back from the back/forward cache, which sent null as it went, shows the pane again if Browser is its tab.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      reportFrames();
    }
  }, { signal });
  window.addEventListener('resize', () => reportFrames(), { signal });
  // The host's frames take the page's color scheme (scheme.ts).
  lightScheme().addEventListener('change', () => reportFrames(), { signal });
  // A move to a monitor of another scale changes devicePixelRatio without a resize of the column in CSS pixels.
  const watchScale = (): void => {
    if (typeof window.matchMedia === 'function') {
      window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener?.(
        'change',
        () => {
          reportFrames();
          watchScale();
        },
        { once: true, signal },
      );
    }
  };

  watchScale();

  /** Asks the extension whether it opens the page's links, at the start and whenever the page shows again, as the extension can be added or removed. */
  const askLinks = (): void =>
    void toExtension(BROWSER_EXTENSION_ID, { type: 'links' }).then((answer) => {
      const said = answer as { links?: unknown; hostLaunch?: unknown } | null;

      tabs.linksAnswered(said?.links === true, said?.hostLaunch === true);
    });

  askLinks();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && askLinks(), { signal });
  signal.addEventListener('abort', () => {
    clearInterval(iframeRenew);
    clearInterval(iframePlace);
    iframe.dispose();
    browserResize?.disconnect();
  });

  const pool: Pool = {
    shown: () => owners.cover.pool(),
    row: poolRow,
    covers: poolCovers,
    hides: () => poolCovers() || (owners.layout.maximized() && poolRow() !== null),
    carried: carriedRow,
    embeds: poolEmbeds,
    open: openPool,
    end: () => {
      if (owners.cover.pool() !== null) owners.cover.end();
    },
    strip: linksStrip({ closed: () => tabs.closedLinks(), links: () => iframe.tabs, link: () => iframe.selected, browser: () => true, icons: paneIcons, at: shownAt, open: showTab, close: closeTab }),
    closeTabs: (ids, keep) => {
      const closing = iframe.tabs.filter((link) => ids.includes(`link:${link.url}`)).map((link) => link.url);
      const shown = closing.includes(iframe.selected);

      closing.forEach((url) => iframe.close(url));
      if (shown) keep?.choose();
    },
    Pane,
    frames: tabs.frames,
  };

  // The tabs follow the pool ticket shown, else the work item shown, none while another opens. They follow each slice as it changes, also in
  // the middle of a stream event's handling, and still see only the work item before the event or after it: the stream handler writes the
  // scope once (streamEvents.ts), the list's row is the scope's work item's whatever the list holds meanwhile (`row` in listSlice.ts), no event
  // sets a placeholder (`selection.hello` only clears one) or shows a pool ticket, and a pool ticket ends in the middle only on what still holds
  // after the event, each slice `poolTicket` reads being written once. So a reconnect's hellos for the same work item keep its website frame
  // (main.links.test.ts).
  const follow = (): void => {
    const pool = owners.cover.pool();

    // Its row left the list: its work item opens in its place or its draft leaves, in this same task (pageFeatures.ts).
    if (pool !== null && owners.list.rowByKey(pool) === null) return;

    const started = pool === null ? taking() : null;

    if (started !== null && typeof tabs.item() === 'string') tabs.carry(started.workItemId!);

    const row = started ?? poolTicket();

    if (row !== null) {
      iframe.follow(row);
    } else if (owners.session.scope() === null || opening()) {
      iframe.follow(null);
    } else {
      iframe.follow(owners.list.row(), owners.list.review());
    }
  };

  for (const stop of [tabs.subscribe(follow), owners.cover.subscribe(follow), owners.list.subscribe(follow), owners.session.subscribe(follow), owners.selection.subscribe(follow), owners.settings.subscribe(follow)]) {
    signal.addEventListener('abort', stop);
  }
  ports.moments.event.subscribe(({ type }) => {
    if (type === 'hello') tabs.loaded(owners.settings.iframeBrowser());
    if (type === 'hello' || type === 'settings') {
      if (tabs.atLoad() !== owners.settings.iframeBrowser()) iframe.requireReload();
      else iframe.configure(embedding());
      if (tabs.atLoad() === true && !owners.settings.iframeBrowser() && hosted) postToHost({ type: 'volant-iframe-disabled' });
    }

    if (type === 'hello' || type === 'scope') {
      // A new key or work item: the server reads the column, and the work item's tabs, again.
      setTimeout(reportFrames, 0);
    }

    applyHostSelection();
  });

  return {
    kind,
    Place: (): null => {
      useAfterDraw(reportFrames);
      return null;
    },
    tabs: {
      valid: (set) => set['links'] === undefined || isLinkSet(set['links']),
      keep: () => {
        const w = workItemId();
        const kept = w === null ? null : iframe.kept(w);

        return kept === null ? {} : { links: kept };
      },
      restore: (set, w) => {
        if (w === null || set['links'] === undefined) {
          return;
        }

        const links = set['links'] as LinkSet;

        iframe.restore(w, links);

        // Links added from the conversation are tabs of the work item's even when its row has none.
        if (links.open.length > 0) {
          tabs.linkedIn(w);
        }
      },
    },
    pool,
    external,
    openLink,
    openRowLink: (key, row, url) => {
      if (embedding() && iframe.available && row.workItemId !== null && frameUrl(url)) {
        owners.rows().forRow(key, () => openBrowserLink(url), true);
        return;
      }

      openTab(url, () => owners.rows().openOutside(row, url));
    },
    // The `links` probe's answer (`askLinks`) says the extension is installed and hears this page; a browser that cannot install it, as a
    // phone's, is left out whatever answers.
    hostLaunch: () => (owners.settings.iframeBrowser() && !hosted && installable && tabs.tabGroup() ? launchHost : null),
    /** The page shows another environment's work items: no link tabs of the one before follow (linksSlice.ts `forgetItems`). */
    environmentChanged: (): void => iframe.forgetItems(),
    selected: (id) => {
      if (tabs.waiting() !== null && tabs.waiting()!.workItemId !== id) tabs.drop();
    },
    refused: (id) => {
      if (tabs.waiting()?.workItemId === id) tabs.drop();
    },

    openTextLink: (url, name) => {
      if (!(browserReady() || tabGroup())) {
        return false;
      }

      openWebLink(url, name);
      return true;
    },
    subscribe: tabs.subscribe,
  };
}
