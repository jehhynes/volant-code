// The connections slice: the page's connection to each environment it reaches, each owning its stream (connection.ts), kept by the
// environment's address, and what others read of each: its state as the page draws it, the page key the stream's `hello` gave, whether
// commands can go now, and whether the page is on the environment's computer. Only this module writes it, after each change a connection reports.
import { Connection } from './connection.js';
import type { ConnectionDeps, ConnectionState } from './connection.js';
import { dotView } from './connectionView.js';
import type { ConnectionView, DotView } from './connectionView.js';
import type { Environment, PageKey } from './environment.js';
import { environmentIcon } from '@volant/shared/routes/pageRoutes';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import type { PluginSlots } from '@volant/shared/routes/pluginRoutes';
import type { Store } from '../shell/store.js';

interface PageConnection {
  /** The connection's state, its times and whether the server runs another build, as of its last change. */
  readonly view: ConnectionView;
  /** Whether commands can go: from each `hello`, and while the connection is live or lost only within its grace period. */
  readonly connected: boolean;
  /** The page key the environment gave in `hello`, which every command to it names; null before the first. */
  readonly key: PageKey | null;
  /** The environment's ID as its `hello` names it, else as the device paired with it; null before either. */
  readonly id: string | null;
  /** The capabilities its protocol named at the last ping, such as `start-elsewhere`; none before one. */
  readonly capabilities: readonly string[];
  /** Its icon, from its last ping or `hello`; the default before either. */
  readonly icon: EnvironmentIcon;
  /** The plugins its last `hello` listed; none before one. */
  readonly plugins: readonly PluginSlots[];
  /** The build its last `hello` named; null before one, and from an older server. */
  readonly build: string | null;
}

export interface ConnectionSliceDeps extends Omit<ConnectionDeps, 'changed' | 'environment' | 'open' | 'event'> {
  /** Opens the environment's conversation stream. */
  open(environment: Environment): ReturnType<ConnectionDeps['open']>;
  /** Each event of an environment's stream; false for one the page could not read. */
  event(environment: Environment, type: string, data: string): boolean | void;
  /** Reloads the page. */
  reload(): void;
  /** Ends the window listeners with the page. */
  readonly signal: AbortSignal;
}

const viewOf = (connection: Connection): ConnectionView => ({ state: connection.state, since: connection.since, lastLiveAt: connection.lastLiveAt, nextAt: connection.nextAt, update: connection.update, outdated: connection.outdated, local: connection.local, deviceOff: connection.deviceOff });

/**
 * Adds the connections slice to the store: a connection for each environment the page adds, kept by its address until it is removed, each
 * with its selectors and operations.
 */
export function connectionSlices(store: Store, deps: ConnectionSliceDeps) {
  const slice = store.own<'connections', ReadonlyMap<string, PageConnection>>('connections', new Map());

  /** The connection to one environment, kept in the slice under its address. */
  const connectionOf = (environment: Environment) => {
    const update = (change: (before: PageConnection) => PageConnection): void => {
      const before = slice.get().get(environment.address);

      // A removed connection changes nothing.
      if (before !== undefined) {
        slice.set(new Map(slice.get()).set(environment.address, change(before)));
      }
    };
    const connection: Connection = new Connection({
      ...deps,
      environment,
      expectedId: environment.id,
      open: () => deps.open(environment),
      event: (type, data) => deps.event(environment, type, data),
      changed: () => {
        // Commands may go through the grace period, so the composer stays as it was until the page is offline.
        update((before) => ({ ...before, view: viewOf(connection), connected: connection.usable, capabilities: connection.capabilities, icon: connection.icon }));
      },
    });
    // A removed connection is closed, so only a caller holding it reads its last state.
    let last: PageConnection | undefined;
    const own = (): PageConnection => (last = slice.get().get(environment.address) ?? last)!;

    slice.set(new Map(slice.get()).set(environment.address, { view: viewOf(connection), connected: false, key: null, id: environment.id, capabilities: [], icon: connection.icon, plugins: [], build: null }));

    // Brought back to the front, online again or out of the back-forward cache, the page checks its stream at once rather than wait for the
    // watchdog: in a task of its own, so the commands the page's other listeners send for the same event go first, with the page key of the
    // stream a wake may close.
    const wake = (): void => void deps.setTimeout(() => connection.wake(), 0);
    // The listeners go with the connection when it is closed, as when its environment is removed, or with the page.
    const listening = new AbortController();

    deps.signal.addEventListener('abort', () => listening.abort(), { once: true, signal: listening.signal });

    for (const type of ['online', 'focus', 'pageshow'] as const) {
      window.addEventListener(type, wake, { signal: listening.signal });
    }

    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && wake(), { signal: listening.signal });

    return {
      /** The environment this connection reaches. */
      environment,

      // ---- Selectors ----
      state: (): ConnectionState => own().view.state,
      /** The connection as the page draws it. */
      view: (): ConnectionView => own().view,
      /** The connection's dot beside the list's title and in the conversation's head; none before the page first connected. */
      dot: (): DotView | null => dotView(own().view, deps.now()),
      connected: (): boolean => own().connected,
      /** The page key the environment gave, with the environment, so whatever is built from it reaches that environment. */
      key: (): PageKey | null => own().key,
      /** The environment's ID: from its `hello`, else the one the device paired with; null before either. */
      id: (): string | null => own().id,
      /** The capabilities the environment's protocol names, such as `start-elsewhere`, which the page offers a feature by. */
      capabilities: (): readonly string[] => own().capabilities,
      /** The icon the environment shows for itself, beside its name. */
      icon: (): EnvironmentIcon => own().icon,
      /** The plugins the environment loaded, as its last `hello` listed them. */
      plugins: (): readonly PluginSlots[] => own().plugins,
      /** The build the environment's server runs, in words, as its last `hello` named it; null before one, and from an older server. */
      build: (): string | null => own().build,
      /** Whether the page is the environment's own page on its computer, which may pair devices and open VS Code: as its server last said, else by the page's address. */
      local: (): boolean => own().view.local ?? environment.local,
      /** Runs `listener` after each change of this connection, its page key or whether commands can go. */
      subscribe: (listener: () => void): (() => void) =>
        slice.subscribe((next, before) => {
          if (next.get(environment.address) !== before.get(environment.address)) listener();
        }),

      // ---- Operations ----
      /** The stream's `hello` came: its page key, the environment's ID and its icon, when it names them, and commands can go. */
      hello: (key: string | undefined, id?: string, icon?: string, plugins?: readonly PluginSlots[], build?: string): void => {
        // A later ping keeps the icon `hello` gave.
        connection.icon = icon === undefined ? connection.icon : environmentIcon(icon);
        update((before) => ({ ...before, key: key === undefined || key === before.key?.value ? before.key : { environment, value: key }, id: id ?? before.id, icon: connection.icon, connected: true, plugins: plugins ?? before.plugins, build: build ?? null }));
      },
      /** Shows the icon this page just chose for the environment, before its next ping or `hello` names it. */
      iconChosen: (icon: EnvironmentIcon): void => {
        connection.icon = icon;
        update((before) => ({ ...before, icon }));
      },
      /** The environment's plugins after a reload of its settings.json. */
      pluginsChanged: (plugins: readonly PluginSlots[]): void => update((before) => ({ ...before, plugins })),
      /** A command answered 401: the sign-in may have gone with the stream still open, so the connection asks the server. */
      check: (): void => connection.check(),
      start: (): void => connection.start(),
      /** Tries at once, as Retry and Try now ask. */
      retryNow: (): void => connection.retryNow(),
      /** Resolves true once the connection is live within `ms`, false otherwise. */
      whenLive: (ms: number): Promise<boolean> => connection.whenLive(ms),
      /** Reloads the page, as Update ready's Reload, Try again and Pair again ask. */
      reload: (): void => deps.reload(),
      close: (): void => {
        listening.abort();
        connection.close();
      },
    };
  };

  return {
    /** A connection to `environment`, not started. */
    add: (environment: Environment) => connectionOf(environment),
    /** Forgets a closed connection's entry. */
    remove: (environment: Environment): void => {
      const next = new Map(slice.get());

      next.delete(environment.address);
      slice.set(next);
    },
    /** Runs `listener` after each change of any connection, and when one is added or removed. */
    subscribe: (listener: () => void): (() => void) => slice.subscribe(() => listener()),
  };
}

export type ConnectionSlice = ReturnType<ReturnType<typeof connectionSlices>['add']>;
