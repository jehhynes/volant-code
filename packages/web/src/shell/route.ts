// Where the page is: the open work item, its tab and what the tab shows, in the
// address's hash and in local storage, so a reload, and an installed app the system ended and started again at its start URL with no hash,
// comes back to it.
import { MAIN_VIEWS } from './mainView.js';
import type { MainView } from './mainView.js';
import type { Store } from './store.js';

/**
 * The open work item, its tab `t`, null for its Agent tab, and what the tab shows (`with`), each as the tab's kind names them, writing them
 * (`TabKind.route`) and reading them (`TabKind.open`). `list` is the phone's list (`#list`), which names no work item.
 */
export interface Route {
  readonly w: number | null;
  /** The ID of another environment that holds the work item (`e=`); null or left out for the page's own. */
  readonly e?: string | null;
  readonly t: string | null;
  /** The address's other parameters, in its order, without empty ones: what the tab shows, as a file and its line or a link's URL. */
  readonly with?: Readonly<Record<string, string>>;
  readonly list?: boolean;
  /**
   * The worktree browser (`#worktrees`), with the worktree it shows (`p`), null for its list alone, and the environment it shows (`e`), by its
   * route ID, absent or null for the page's own; it names no work item.
   */
  readonly worktrees?: { readonly path: string | null; readonly environment?: string | null };
  /** A plugin's app (`#app=<id>`), by its plugin's ID, and the environment it shows by its route ID (`e`), absent or null for the first that runs it. */
  readonly app?: { readonly id: string; readonly environment?: string | null };
}

/** The routing slice: the route whose tab shows once its work item has come with its kept tabs (`applyRoute` in browserHistory.ts). Only this module writes it. */
export function routing(store: Store) {
  const slice = store.own<'routing', Route | null>('routing', null);

  return {
    /** The work item of the route waiting; null with none. */
    waiting: (): number | null => slice.get()?.w ?? null,
    /** The ID of the environment of the route waiting, null for the page's own or with none. */
    waitingEnvironment: (): string | null => slice.get()?.e ?? null,
    /** Waits with the route until its work item comes; a later route replaces it. */
    wait: (route: Route): void => slice.set(route),
    /** The route waiting, which stops waiting; null with none. */
    take: (): Route | null => {
      const route = slice.get();

      slice.set(null);
      return route;
    },
  };
}

export type RoutingSlice = ReturnType<typeof routing>;

/** The phone's list, an address of its own, so a reload after Back to the list shows the list. */
export const LIST_HASH = '#list';
/** The mark on the history entry a phone's conversation adds over the list, so the browser's back returns to the list. */
export const CONVERSATION_ENTRY = 'volantConversation';
/** The worktree browser's address; `&p=` adds the worktree it shows. */
export const WORKTREES_HASH = '#worktrees';
/** The address the tray's Open settings opens the page at, which opens Settings once and leaves the address. */
export const SETTINGS_HASH = '#settings';
/** A plugin app's address's start; its plugin's ID follows, and `&e=` adds the environment it shows. */
export const APP_HASH = '#app=';
/**
 * The mark on the history entry a phone's main view (mainView.ts) adds over the list or conversation, its value the view, so the browser's back
 * closes it. The worktree browser adds one for its list and one over it for the worktree it shows, with `path`, null on the list's, and the
 * environment it shows, so the browser's back steps out of the worktree, then closes the browser.
 */
export const VIEW_ENTRY = 'volantView';

/** An app's view, by its plugin's ID. */
const APP_VIEW = /^app:[a-z0-9][a-z0-9-]*$/;

/** The main view whose mark a history entry's state carries (`VIEW_ENTRY`); null for any other. */
export function viewEntry(state: unknown): MainView | null {
  const view = typeof state === 'object' && state !== null ? (state as Record<string, unknown>)[VIEW_ENTRY] : undefined;

  return typeof view === 'string' && ((MAIN_VIEWS as readonly string[]).includes(view) || APP_VIEW.test(view)) ? (view as MainView) : null;
}

/** A history entry's state for `view`; the worktree browser's names the worktree and environment it shows. */
export function viewState(view: MainView, worktree?: { readonly path: string | null; readonly environment: string | null }): Record<string, unknown> {
  return { [VIEW_ENTRY]: view, ...(worktree === undefined ? {} : { path: worktree.path, ...(worktree.environment === null ? {} : { environment: worktree.environment }) }) };
}

/** The worktree browser's entry a history entry's state carries; null for any other. */
export function worktreesEntry(state: unknown): { readonly path: string | null; readonly environment?: string } | null {
  if (viewEntry(state) !== 'worktrees') return null;

  const { path, environment } = state as Record<string, unknown>;

  return typeof path === 'string' || path === null ? { path, ...(typeof environment === 'string' ? { environment } : {}) } : null;
}

/** Whether a history entry's state carries the conversation's mark (`CONVERSATION_ENTRY`). */
export function conversationEntry(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)[CONVERSATION_ENTRY] === true;
}

/** Where this device keeps the route for a start with no hash. */
export const ROUTE_KEY = 'volant.route';
/** Where this tab keeps each work item's and tab's scroll place for a reload. */
export const SCROLL_KEY = 'volant.scroll';
/** How many places it keeps, the latest. */
export const SCROLLS_KEPT = 40;

/** A whole number of a route, as a work item's ID or a line; null for none or any other value. */
export const whole = (value: string | null | undefined): number | null => {
  const number = Number(value);

  return value != null && Number.isSafeInteger(number) && number > 0 ? number : null;
};

/** The parameters of a route's own, which `with` leaves out. */
const OWN = new Set(['w', 'e', 't']);

/** The route a hash names, as `#w=12&t=changes&f=src%2Fa.ts`, or another environment's `#w=12&e=<ID>&t=changes`; no work item for any other. */
export function parseRoute(hash: string): Route {
  if (hash === LIST_HASH) {
    return { w: null, t: null, with: {}, list: true };
  }

  if (hash.startsWith(APP_HASH)) {
    const params = new URLSearchParams(hash.slice(1));
    const id = params.get('app') ?? '';
    const environment = params.get('e') || null;

    return APP_VIEW.test(`app:${id}`) ? { w: null, t: null, with: {}, app: { id, ...(environment === null ? {} : { environment }) } } : { w: null, t: null, with: {} };
  }

  if (hash === WORKTREES_HASH || hash.startsWith(`${WORKTREES_HASH}&`)) {
    const params = new URLSearchParams(hash.slice(WORKTREES_HASH.length + 1));

    const environment = params.get('e') || null;

    return { w: null, t: null, with: {}, worktrees: { path: params.get('p') || null, ...(environment === null ? {} : { environment }) } };
  }

  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const w = whole(params.get('w'));
  const named = new Map<string, string>();

  // A name given twice counts the first time, empty or not, as `get` reads it.
  for (const [name, value] of params) {
    if (w !== null && !OWN.has(name) && !named.has(name)) {
      named.set(name, value);
    }
  }

  const e = w === null ? null : params.get('e') || null;

  return { w, ...(e === null ? {} : { e }), t: w === null ? null : params.get('t') || null, with: Object.fromEntries([...named].filter(([, value]) => value !== '')) };
}

/** What a tab shows, as a route's `with`: each value given, as text. */
export function routeWith(values: Readonly<Record<string, string | number | null | undefined>>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).flatMap(([name, value]) => (value == null || value === '' ? [] : [[name, String(value)]])));
}

export function routeHash(route: Route): string {
  if (route.list === true) {
    return LIST_HASH;
  }

  if (route.app !== undefined) {
    return `${APP_HASH}${encodeURIComponent(route.app.id)}${route.app.environment == null ? '' : `&e=${encodeURIComponent(route.app.environment)}`}`;
  }

  if (route.worktrees !== undefined) {
    const { path, environment } = route.worktrees;

    return `${WORKTREES_HASH}${path === null ? '' : `&p=${encodeURIComponent(path)}`}${environment == null ? '' : `&e=${encodeURIComponent(environment)}`}`;
  }

  const params: Array<[string, string]> = [];

  if (route.w !== null) {
    params.push(['w', String(route.w)]);

    if (route.e != null) {
      params.push(['e', route.e]);
    }

    if (route.t !== null) {
      params.push(['t', route.t], ...Object.entries(route.with ?? {}).filter(([name]) => !OWN.has(name)));
    }
  }

  return params.length === 0 ? '#' : `#${params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')}`;
}

/** A work item's place in the page's memory: the ID its environment's routes name it by (null for the page's own) and its ID. */
export function itemPlace(environmentId: string | null, workItemId: number): string {
  return `${environmentId ?? ''}/${workItemId}`;
}

/** The address of a work item's conversation: `#w=<id>`, with `&e=<ID>` for another environment's (`environmentId`, null for the page's own). */
export function workHash(workItemId: number, environmentId: string | null): string {
  return routeHash({ w: workItemId, e: environmentId, t: null });
}

/** The route to start on: the address's, the list for `#list`, the worktree browser for `#worktrees`, an app for `#app=`, or with none there, the one this device kept. */
export function startRoute(hash: string, kept: string | null): Route {
  const own = parseRoute(hash);

  return own.w !== null || own.list === true || own.worktrees !== undefined || own.app !== undefined || kept === null ? own : parseRoute(kept);
}

/**
 * A pane's scroll place: for the conversation, the first item in view, how far below the pane's top it starts and whether it followed the end;
 * for another tab, its scroll top.
 */
export interface ScrollPlace {
  id: string | null;
  offset: number;
  pinned: boolean;
  top: number;
}

/** What a scroll place's key starts with for the environment `link` reaches: its ID and a slash, none before it names one. */
export function scrollScope(link: { id(): string | null }): string {
  const id = link.id();

  return id === null ? '' : `${id}/`;
}

/** The places kept, by `<environment ID>/<work item> <tab>`; none from a malformed value. */
export function parseScrolls(raw: string | null): Record<string, ScrollPlace> {
  try {
    const kept = JSON.parse(raw ?? '{}') as unknown;

    if (kept === null || typeof kept !== 'object' || Array.isArray(kept)) {
      return {};
    }

    return Object.fromEntries(
      Object.entries(kept as Record<string, Partial<ScrollPlace>>).filter(
        ([, place]) => place !== null && typeof place === 'object' && (typeof place.id === 'string' || place.id === null) && typeof place.offset === 'number' && typeof place.pinned === 'boolean' && typeof place.top === 'number',
      ),
    ) as Record<string, ScrollPlace>;
  } catch {
    return {};
  }
}

/** The places with one more, the latest {@link SCROLLS_KEPT}. */
export function withScroll(places: Record<string, ScrollPlace>, key: string, place: ScrollPlace): Record<string, ScrollPlace> {
  const rest = Object.entries(places).filter(([one]) => one !== key);

  return Object.fromEntries([...rest, [key, place] as const].slice(-SCROLLS_KEPT));
}
