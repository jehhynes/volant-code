// Which of the work item's tabs are not in the strip: those closed that have no close state of their own, kept for the work item on this device,
// and those this page moved to a window (tabWindow.ts), which stands in for the tab until it closes. Only this module writes its slice.
import type { DeviceStorage } from '../shell/deviceStorage.js';
import type { Store } from '../shell/store.js';
import { inTabWindow, TAB_WINDOW } from '../shell/tabWindow.js';

/** Where this device keeps each work item's closed tabs, by its place (`itemPlace`). */
export const CLOSED_TABS = 'volant.closedTabs';
/** How many work items' closed tabs it keeps, the latest. */
const ITEMS_KEPT = 100;
/** How often the page looks whether a tab's window has closed, which no event tells it. */
const WATCH_MS = 500;
/** The channel on which a page that loads asks the tab windows for the ones it opened. */
const CHANNEL = 'volant.tabWindows';

/** What a page does with a tab's window: a browser's `Window`, as far as it is used. */
export type TabWindow = Pick<Window, 'closed' | 'focus'> & { readonly location: Pick<Location, 'hash' | 'href'> };

/** Whether a window still is a tab window: open, and at a tab window's address or on its way to one. */
function standsIn(window: TabWindow): boolean {
  if (window.closed) return false;

  try {
    const { href } = window.location;

    return href === 'about:blank' || new URL(href).searchParams.has(TAB_WINDOW);
  } catch {
    // Another site's, whose address the page cannot read.
    return false;
  }
}

/** A tab's place across pages: its work item's, and its own in it, which for the Console names its session. */
interface Place {
  readonly item: string;
  readonly tab: string;
}

interface Places {
  readonly closed: Readonly<Record<string, readonly string[]>>;
  readonly away: ReadonlyArray<Place & { readonly window: TabWindow }>;
}

export interface TabPlacesPorts {
  readonly store: Store;
  readonly storage: Pick<DeviceStorage, 'readJson' | 'writeJson'>;
  /** The shown work item's place (`itemPlace`), null with none, and its session shown. */
  item(): string | null;
  session(): string;
  readonly signal: AbortSignal;
}

const closedFrom = (kept: unknown): Record<string, readonly string[]> =>
  kept === null || typeof kept !== 'object' ? {} : Object.fromEntries(Object.entries(kept).filter((one): one is [string, string[]] => Array.isArray(one[1]) && one[1].every((id) => typeof id === 'string')));

export function tabPlaces({ store, storage, item, session, signal }: TabPlacesPorts) {
  const read = (): Record<string, readonly string[]> => closedFrom(storage.readJson(CLOSED_TABS));
  const slice = store.own<'tabPlaces', Places>('tabPlaces', { closed: read(), away: [] });
  const update = (change: Partial<Places>): void => slice.set({ ...slice.get(), ...change });
  const placeOf = (id: string): string => (id === 'console' ? `console ${session()}` : id); // not UI text: a key
  const awayAt = (id: string) => slice.get().away.find((one) => one.item === item() && one.tab === placeOf(id));
  const closed = (id: string): boolean => slice.get().closed[item() ?? '']?.includes(id) === true;
  /** What runs once tabs of the shown work item are back from their windows, with whether a tab is one of them. */
  let returned: (back: (id: string) => boolean) => void = () => undefined;
  /** While a work item's tabs are put back, choosing one is no act of the operator's. */
  let held = false;
  let watch: ReturnType<typeof setInterval> | undefined;

  const setClosed = (id: string, on: boolean): void => {
    const at = item();

    if (at === null || closed(id) === on) return;

    // Read again, as another page of this device may have closed one since.
    const { [at]: ids = [], ...rest } = read();
    const next = on ? [...ids.filter((one) => one !== id), id] : ids.filter((one) => one !== id);
    const all = Object.fromEntries([...Object.entries(rest), ...(next.length === 0 ? [] : [[at, next] as const])].slice(-ITEMS_KEPT));

    storage.writeJson(CLOSED_TABS, all);
    update({ closed: all });
  };
  /** Looks after the windows while there are any. A window that reloads is not closed. */
  const look = (): void => {
    const { away } = slice.get();
    const open = away.filter((one) => standsIn(one.window));

    if (open.length < away.length) {
      const back = away.filter((one) => !open.includes(one) && one.item === item());

      update({ away: open });
      if (back.length > 0) returned((id) => back.some((one) => one.tab === placeOf(id)));
    }

    if (open.length === 0) {
      clearInterval(watch);
      watch = undefined;
    }
  };
  const put = (place: Place, window: TabWindow): void => {
    const { away } = slice.get();
    const had = away.find((one) => one.window === window);

    if (had?.item !== place.item || had.tab !== place.tab) update({ away: [...away.filter((one) => one !== had), { ...place, window }] });
    watch ??= setInterval(look, WATCH_MS);
  };

  /** Whether this page opened a window of its own origin, which is a tab window. */
  const openedHere = (from: Window): boolean => from.opener === window && standsIn(from);
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;

  signal.addEventListener('abort', () => {
    clearInterval(watch);
    channel?.close();
  });

  if (!inTabWindow()) {
    window.addEventListener('storage', (event) => event.key === CLOSED_TABS && update({ closed: read() }), { signal });
    // A tab window says which tab it is to the page that opened it alone, so a page loaded again has its windows back.
    window.addEventListener('message', (event) => {
      const said = (event.data as { tabWindow?: Partial<Place> } | null)?.tabWindow;

      if (event.origin === location.origin && event.source !== null && typeof said?.item === 'string' && typeof said.tab === 'string' && openedHere(event.source as Window)) put({ item: said.item, tab: said.tab }, event.source as Window);
    }, { signal });
    channel?.postMessage('who');
  }

  return {
    /** Whether a tab of the shown work item is not in the strip: closed, or in a window. A tab window shows its tab whatever the page's strip has. */
    out: (id: string): boolean => !inTabWindow() && (closed(id) || awayAt(id) !== undefined),
    close: (id: string): void => setClosed(id, true),
    /** A tab the operator moved to `window`. */
    move: (id: string, window: TabWindow): void => {
      const at = item();

      if (at !== null) put({ item: at, tab: placeOf(id) }, window);
    },
    /**
     * The operator chooses a tab: one in a window has the window brought forward, at `hash` when given, and answers true, so the page changes
     * nothing; a closed one is open again.
     */
    take: (id: string, hash?: string): boolean => {
      if (held || inTabWindow()) return false;

      const window = awayAt(id)?.window;

      if (window === undefined || !standsIn(window)) {
        setClosed(id, false);
        return false;
      }

      if (hash !== undefined) window.location.hash = hash;
      window.focus();
      return true;
    },
    /** Runs `change`, which puts a work item's tabs back, with no closed tab opened and no window brought forward. */
    hold(change: () => void): void {
      held = true;

      try {
        change();
      } finally {
        held = false;
      }
    },
    onReturn: (run: (back: (id: string) => boolean) => void): void => void (returned = run),
    /** In a tab window: says which tab it is to the page that opened it, now and each time a page that loads asks. */
    say: (id: string): (() => void) => {
      const at = item();
      const tell = (): void => {
        if (at !== null) (window.opener as Window | null)?.postMessage({ tabWindow: { item: at, tab: placeOf(id) } }, location.origin);
      };

      tell();
      channel?.addEventListener('message', tell);
      return () => channel?.removeEventListener('message', tell);
    },
  };
}

export type TabPlaces = ReturnType<typeof tabPlaces>;
