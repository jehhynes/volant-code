// The link tabs' slice: the followed row's link tabs and each work item's as left, what the browser
// extension answered and what the extension's host asked to show. Only this module writes it.
import { FRAME_ZOOMS } from '@volant/shared/routes/embedding';
import type { FrameControls } from '@volant/shared/routes/embedding';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { LinkKinds } from '@volant/domain/links/linkKinds';
import { t } from '../language/pageTexts.js';
import { device } from '../shell/deviceStorage.js';
import type { Store } from '../shell/store.js';
import { frameItem, frameLink, frameLinks, frameUrl } from './linkTab.js';
import type { FrameLink, LinkOwner, LinkSet } from './linkTab.js';

/** How many work items' link tabs one page keeps. */
const LINK_SETS_KEPT = 30;
/** How long the extension's host keeps the frames of a work item left, and of how many, the latest left (operator decision 2026-12-29). */
export const PAGES_KEPT_MS = 30 * 60_000;
export const PAGES_KEPT = 10;
/** Each site's page zoom, by host, on this device; none for 100%. */
const ZOOMS_KEY = 'volant.linkZooms';

/** A work item, and the link of it, the extension's host asked the page to show (`volant-iframe-select`). */
export interface HostSelection {
  readonly workItemId: number;
  /** The link tab to show. */
  readonly url: string;
}

/** Where a link tab's frame is now, as the extension's host last said (`volant-iframe-location`). */
export interface FrameLocation {
  /** The page the frame shows, or with `refused` the page that did not load. */
  readonly at: string;
  readonly refused: boolean;
  /** The browser's code for why it did not load, and what the frame can do; null from an extension before 0.0.3, which says neither. */
  readonly error: string | null;
  readonly controls: FrameControls | null;
}

/** The followed row's link tabs. */
interface Followed {
  /** Whose tabs they are (`frameItem`); null for none. */
  readonly item: LinkOwner | null;
  /**
   * The number the extension's host knows their frames by: the work item's ID, or for a pool ticket one no work item has, which the work item
   * started from it keeps (`carry`), so its frames stay as they are.
   */
  readonly frames: number;
  readonly links: readonly FrameLink[];
  readonly closed: ReadonlySet<string>;
  /** The link tab selected; empty for none. */
  readonly selected: string;
  /** A link opened for a work item, which its pane selects when it draws for that work item (`IframeBrowser.draw`). */
  readonly opened: { readonly item: LinkOwner | null; readonly url: string } | null;
  /** Where each open tab's frame is now, by its link; none before the host says, as an older extension never does. */
  readonly locations: ReadonlyMap<string, FrameLocation>;
}

/** What the browser extension answered for the website frame. */
interface Extension {
  /** It embeds the link tabs' sites now. */
  readonly ready: boolean;
  /** A link opens in its tab: it answered, though it may be taking a new site's rules (`ready` false meanwhile). */
  readonly available: boolean;
  /** What the Browser pane says while it is not ready. */
  readonly note: string;
  /** The Browser tab setting changed since the page loaded, which takes a reload. */
  readonly reload: boolean;
}

/** A work item left with frames loaded, which the extension's host keeps. */
interface Left {
  readonly at: number;
  readonly frames: number;
  readonly locations: Followed['locations'];
  /** Its link tabs, which `kept` can drop sooner. */
  readonly set: LinkSet;
}

interface Links {
  readonly followed: Followed;
  /** The work items left whose frames the host keeps, oldest first (`retire`). */
  readonly left: ReadonlyMap<number, Left>;
  /** Each work item's link tabs as left, for when it is followed again; the latest {@link LINK_SETS_KEPT}, oldest first. */
  readonly kept: ReadonlyMap<LinkOwner, LinkSet>;
  readonly extension: Extension;
  /** Whether the extension is being asked now, on Retry or by the page itself. */
  readonly asking: boolean;
  /** Each site's page zoom, by host (`ZOOMS_KEY`). */
  readonly zooms: Readonly<Record<string, number>>;
  /** Whether the extension embedded the link tabs when it last answered or closed a tab. */
  readonly embedded: boolean;
  /** Whether this browser's extension answered that it opens the page's links in its Volant Code tab group. */
  readonly tabGroup: boolean;
  /** Whether that answer said the extension opens its host with no link, which an older copy refuses. */
  readonly hostLaunch: boolean;
  /** Whether embedded link tabs were enabled at the page's first `hello`; null before it. A change of the setting since takes a reload. */
  readonly atLoad: boolean | null;
  /** The work item links were last opened in from the conversation or kept tabs, whose Browser tab shows even when its row has no links. */
  readonly linkItem: number | null;
  /** What the extension's host asked to show, until its work item shows with the frame ready, another is chosen or its select is refused. */
  readonly host: HostSelection | null;
}

const NONE: Followed = { item: null, frames: 0, links: [], closed: new Set(), selected: '', opened: null, locations: new Map() };

/** The open tabs of `followed`. */
const openTabs = (followed: Followed): readonly FrameLink[] => followed.links.filter((link) => !followed.closed.has(link.url));

/** The tabs of `followed` as a kept set. */
const keptSet = (followed: Followed): LinkSet => ({ open: openTabs(followed).map((link) => ({ url: link.url, name: link.name })), closed: [...followed.closed], selected: followed.selected });

/** `kept` with `set` as the latest for `item`, the oldest dropped past {@link LINK_SETS_KEPT}. */
const keep = (kept: ReadonlyMap<LinkOwner, LinkSet>, item: LinkOwner, set: LinkSet): ReadonlyMap<LinkOwner, LinkSet> => {
  const next = new Map(kept);

  next.delete(item);
  next.set(item, set);

  for (const old of next.keys()) {
    if (next.size <= LINK_SETS_KEPT) break;
    next.delete(old);
  }

  return next;
};

/** The zooms kept on this device, those of {@link FRAME_ZOOMS}. */
const keptZooms = (): Readonly<Record<string, number>> => {
  const kept = device.readJson(ZOOMS_KEY);

  return typeof kept === 'object' && kept !== null ? Object.fromEntries(Object.entries(kept).filter(([, zoom]) => (FRAME_ZOOMS as readonly unknown[]).includes(zoom))) : {};
};

/** Adds `link` to the tabs unless one has its URL. */
const withLink = (links: readonly FrameLink[], link: FrameLink): readonly FrameLink[] => (links.some((one) => one.url === link.url) ? links : [...links, link]);

/** The link tabs' slice, its selectors and its commands. */
export function linksSlice(store: Store, linkKinds: LinkKinds) {
  const slice = store.own<'links', Links>('links', {
    followed: NONE,
    left: new Map(),
    kept: new Map(),
    extension: { ready: false, available: false, note: t('tabs.browser.connecting.status'), reload: false },
    asking: false,
    zooms: keptZooms(),
    embedded: false,
    tabGroup: false,
    hostLaunch: false,
    atLoad: null,
    linkItem: null,
    host: null,
  });
  const update = (change: Partial<Links>): void => slice.set({ ...slice.get(), ...change });
  /** The next pool ticket's `frames`, so two pool tickets never share frames. */
  let poolFrames = Number.MAX_SAFE_INTEGER;
  const followed = (): Followed => slice.get().followed;
  const answer = (change: Partial<Extension>): Extension => ({ ...slice.get().extension, ...change });
  /**
   * `set` applied to `to`: the kept links the row does not have, by the name each was opened by, and the closed ones closed, which a row's links
   * that come again do not open (`follow`); the kept selection holds only while its tab is open.
   */
  const apply = (to: Followed, set: LinkSet): Followed => {
    let links = to.links;

    for (const one of set.open) if (frameUrl(one.url)) links = withLink(links, frameLink(linkKinds, one.url, one.name));

    // A closed one keeps its row in More, by its address, as the set keeps no name for it.
    for (const url of set.closed) if (frameUrl(url)) links = withLink(links, frameLink(linkKinds, url, ''));

    const closed = new Set(set.closed);

    for (const one of set.open) closed.delete(one.url);

    const next = { ...to, links, closed };
    const open = openTabs(next);
    let selected = to.selected;

    if (open.some((link) => link.url === set.selected)) selected = set.selected;
    else if (closed.has(selected)) selected = open[0]?.url ?? '';

    return { ...next, selected };
  };

  return {
    // ---- Selectors ----
    /** Whose link tabs are followed (`frameItem`); null for none. */
    item: (): LinkOwner | null => followed().item,
    /** The number the extension's host knows the followed tabs' frames by (`Followed`); null for none followed. */
    frames: (): number | null => (followed().item === null ? null : followed().frames),
    /** Whether work item `item` is followed with the frames of the pool ticket it started from. */
    carried: (item: number | null): boolean => item !== null && followed().item === item && followed().frames !== item,
    /** The followed row's open link tabs. */
    tabs: (): readonly FrameLink[] => openTabs(followed()),
    /** The link tab selected; empty for none. */
    selected: (): string => followed().selected,
    /** The followed row's links whose tabs are closed. */
    closedLinks: (): readonly FrameLink[] => followed().links.filter((link) => followed().closed.has(link.url)),
    /** Where link tab `url`'s frame is now; null before the extension's host says. */
    location: (url: string): FrameLocation | null => followed().locations.get(url) ?? null,
    /** The page zoom of the site at `url`. */
    zoom: (url: string): number => slice.get().zooms[new URL(url).host] ?? 1,
    /** The link tabs of `item` as they are, or as left when it is not the one followed; null for one never followed. */
    kept: (item: number): LinkSet | null => (item === followed().item ? keptSet(followed()) : (slice.get().kept.get(item) ?? null)),
    /** Whether the extension embeds the link tabs' sites now. */
    ready: (): boolean => slice.get().extension.ready,
    /** Whether a link opens in its tab: the extension answered. */
    available: (): boolean => slice.get().extension.available,
    /** What the Browser pane says while the extension is not ready. */
    note: (): string => slice.get().extension.note,
    /** Whether the Browser tab setting changed since the page loaded, which takes a reload. */
    reload: (): boolean => slice.get().extension.reload,
    /** Whether the extension is being asked now. */
    asking: (): boolean => slice.get().asking,
    /** Whether the extension embedded the link tabs when it last answered or closed a tab. */
    embedded: (): boolean => slice.get().embedded,
    /** Whether the extension opens the page's links in its Volant Code tab group. */
    tabGroup: (): boolean => slice.get().tabGroup,
    /** Whether the extension opens its host with no link. */
    hostLaunch: (): boolean => slice.get().hostLaunch,
    /** Whether embedded link tabs were enabled at the page's first `hello`; null before it. */
    atLoad: (): boolean | null => slice.get().atLoad,
    /** The work item links were last opened in from the conversation or kept tabs. */
    linkItem: (): number | null => slice.get().linkItem,
    /** What the extension's host asked to show; null with nothing. */
    waiting: (): HostSelection | null => slice.get().host,
    /** Runs `listener` after each change of the slice; the page draws on it. */
    subscribe: (listener: () => void): (() => void) => slice.subscribe(() => listener()),
    /** Runs `listener` after each change of what the extension answered, with whether it came to embed the link tabs. */
    answers: (listener: (becameReady: boolean) => void): (() => void) =>
      slice.subscribe((next, before) => {
        if (next.extension !== before.extension) listener(next.extension.ready && !before.extension.ready);
      }),

    // ---- Commands: the link tabs ----
    /**
     * The page shows another environment's work items: the link tabs kept in this page by work item ID are the one before's, so they go, and
     * each work item's come back from what the device keeps (tabSets.ts), which names its environment. A followed pool ticket's, whose key names
     * its environment too, stay for the work item started from it.
     */
    forgetItems: (): void => slice.set({ ...slice.get(), followed: typeof followed().item === 'string' ? followed() : NONE, left: new Map(), kept: new Map() }),
    /** The followed pool ticket started as work item `item`, which takes its link tabs over as they are. */
    carry: (item: number): void => update({ followed: { ...followed(), item, opened: null } }),
    /**
     * Follows `row`'s link tabs: another row's keep the tabs left for when it is followed again, and take its own kept tabs; the same row's add
     * the links it gained. A new row's selection is its pull request's in Ready for review (`review`), else its first. True when it followed
     * another row. With `keepsAt`, the time now, the host keeps the frames of the row left (`retire`).
     */
    follow: (row: PageRow | null, review: boolean, keepsAt: number | null = null): boolean => {
      const now = followed();
      const item = frameItem(row);
      const fresh = frameLinks(linkKinds, row);

      if (item === now.item) {
        let links = now.links;

        for (const link of fresh) links = withLink(links, link);

        if (links !== now.links) update({ followed: { ...now, links } });
        return false;
      }

      const kept = now.item === null ? slice.get().kept : keep(slice.get().kept, now.item, keptSet(now));
      const selected = (review ? row?.links.find((link) => link.kind === 'pr' && frameUrl(link.url))?.url : undefined) ?? fresh[0]?.url ?? '';
      const left = new Map(slice.get().left);

      // Without `keepsAt` the host discards the frames of the row before, and with them where they were. A pool ticket's it always does.
      if (keepsAt !== null && typeof now.item === 'number' && now.locations.size > 0) left.set(now.item, { at: keepsAt, frames: now.frames, locations: now.locations, set: keptSet(now) });

      const back = typeof item === 'number' ? left.get(item) : undefined;
      const next: Followed = { item, frames: typeof item === 'string' ? poolFrames-- : (back?.frames ?? item ?? 0), links: fresh, closed: new Set(), selected, opened: now.opened, locations: back?.locations ?? new Map() };

      if (typeof item === 'number') left.delete(item);

      const set = item === null ? undefined : (kept.get(item) ?? back?.set);

      update({ kept, left, followed: set === undefined ? next : apply(next, set) });
      return true;
    },
    /** Lets go of the work items left longer than {@link PAGES_KEPT_MS} ago, past the latest {@link PAGES_KEPT} or in `done`; the `frames` of the others, which the host keeps. */
    retire: (now: number, done: () => ReadonlySet<number>): number[] => {
      const { left } = slice.get();

      if (left.size === 0) return [];

      const closed = done();
      const next = new Map([...left].filter(([item, one]) => now - one.at < PAGES_KEPT_MS && !closed.has(item)).slice(-PAGES_KEPT));

      if (next.size !== left.size) update({ left: next });
      return [...next.values()].map((one) => one.frames);
    },
    /** Lets go of the followed tabs, kept for when their row is followed again, as when every frame is discarded. */
    leave: (): void => {
      const now = followed();

      update({ kept: now.item === null ? slice.get().kept : keep(slice.get().kept, now.item, keptSet(now)), left: new Map(), followed: { ...now, item: null, selected: '', locations: new Map() } });
    },
    /** Selects a link tab of the followed row's, opening it again if closed; false for a link it has no tab for. */
    select: (url: string): boolean => {
      const now = followed();

      if (!now.links.some((link) => link.url === url)) return false;

      const closed = new Set(now.closed);

      closed.delete(url);
      update({ followed: { ...now, closed, selected: url } });
      return true;
    },
    /** Puts back a work item's link tabs: now for the one followed, else once it is followed. True when it applied them now. */
    restore: (item: number, set: LinkSet): boolean => {
      if (item === followed().item) {
        update({ followed: apply(followed(), set) });
        return true;
      }

      // A copy, so the caller's set cannot change the slice.
      update({ kept: keep(slice.get().kept, item, { open: set.open.map(({ url, name }) => ({ url, name })), closed: [...set.closed], selected: set.selected }) });
      return false;
    },
    /** Closes a link tab; when it was selected, the one after it is, or the one before it at the end. */
    close: (url: string): void => {
      const now = followed();
      const closed = new Set(now.closed).add(url);
      const locations = new Map(now.locations);

      // The host discards a closed tab's frame.
      locations.delete(url);
      const next = { ...now, closed, locations };
      const at = openTabs(now).findIndex((link) => link.url === url);
      const left = openTabs(next);

      update({ followed: url === now.selected ? { ...next, selected: (left[at] ?? left.at(-1))?.url ?? '' } : next });
    },
    /** Opens a link's tab for `item` and selects it, adding one named `name` (`frameLink`) when the followed row has none for it. */
    open: (url: string, item: LinkOwner | null, name: string): void => {
      const now = followed();
      const closed = new Set(now.closed);

      closed.delete(url);
      update({ followed: { ...now, links: withLink(now.links, frameLink(linkKinds, url, name)), closed, selected: url, opened: { item, url } } });
    },
    /** The extension's host said where link tab `url`'s frame is now; a link the followed row has no open tab for is not kept. */
    located: (url: string, at: string, refused: boolean, error: string | null = null, controls: FrameControls | null = null): void => {
      const now = followed();

      if (!openTabs(now).some((link) => link.url === url)) return;

      update({ followed: { ...now, locations: new Map(now.locations).set(url, { at, refused, error, controls }) } });
    },
    /** Sets the page zoom of the site at `url`, for every tab on it, and keeps it on this device. */
    zoomTo: (url: string, zoom: number): void => {
      const { [new URL(url).host]: _, ...others } = slice.get().zooms;
      const zooms = zoom === 1 ? others : { ...others, [new URL(url).host]: zoom };

      device.writeJson(ZOOMS_KEY, zooms);
      update({ zooms });
    },
    /** The followed row's pane draws: a link opened for its row is selected, and waits no more. */
    drawn: (): void => {
      const now = followed();

      if (now.opened === null) return;

      const url = now.opened.url;

      update({ followed: now.opened.item === now.item ? { ...now, links: withLink(now.links, frameLink(linkKinds, url, '')), selected: url, opened: null } : { ...now, opened: null } });
    },

    // ---- Commands: the extension ----
    /** Embedded tabs were turned on or off: the extension is asked again, and no reload waits. */
    connecting: (): void => update({ extension: answer({ ready: false, available: false, note: t('tabs.browser.connecting.status'), reload: false }) }),
    /** The link tabs' sites changed, so the extension takes their rules before it embeds them. */
    newSites: (): void => update({ extension: answer({ ready: false }) }),
    /** A tab was closed: whether the extension embeds the link tabs is taken as it is now, after any new site rules were asked for. */
    closed: (): void => update({ embedded: slice.get().extension.ready }),
    /** The extension is asked, or its answer or failure came. */
    asks: (asking: boolean): void => update({ asking }),
    /** The extension answered: it embeds the tabs, or why not. */
    answered: (ok: boolean, note: string): void => update({ extension: answer({ ready: ok, available: ok, note }), embedded: ok }),
    /** The Browser tab setting changed since the page loaded. */
    reloadNeeded: (): void => update({ extension: answer({ reload: true, note: t('tabs.browser.reloadNeeded.note') }) }),
    /** The extension answered whether it opens the page's links in its tab group. */
    tabGroupAnswered: (opens: boolean): void => update({ tabGroup: opens }),
    /** The extension answered the `links` probe: whether it opens the page's links in its tab group, and its host with no link. */
    linksAnswered: (opens: boolean, hostLaunch: boolean): void => update({ tabGroup: opens, hostLaunch }),
    /** The page's first `hello` came, with embedded link tabs enabled or not; later ones change nothing. */
    loaded: (enabled: boolean): void => {
      if (slice.get().atLoad === null) update({ atLoad: enabled });
    },

    // ---- Commands: the page ----
    /** Links were opened in the work item's tabs from the conversation or kept tabs. */
    linkedIn: (workItemId: number | null): void => update({ linkItem: workItemId }),
    /** Waits with what the host asked for; a later ask replaces it. */
    wait: (workItemId: number, url: string): void => update({ host: { workItemId, url } }),
    /** What the host asked for waits no more. */
    drop: (): void => {
      if (slice.get().host !== null) update({ host: null });
    },
  };
}

/** The link tabs' slice as the feature holds it. */
export type LinksSlice = ReturnType<typeof linksSlice>;
