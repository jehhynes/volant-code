// The page's environments (docs/multi-environment.md § The page and its environments): for each, its connection, which owns its stream
// (connectionSlice.ts), and its commands (pageCommands.ts), so every request about a work item goes to the environment that holds it. The page's
// own environment is always first; the device adds and removes others (deviceEnvironments.ts).
import { connectionSlices } from './connectionSlice.js';
import type { ConnectionSlice, ConnectionSliceDeps } from './connectionSlice.js';
import { environmentUrl, streamInit } from './environment.js';
import type { Environment } from './environment.js';
import { pageCommands } from './pageCommands.js';
import type { RequestDeps } from './request.js';
import type { Store } from '../shell/store.js';

/** The page's conversation stream, with `installed=1` for the installed app. */
const EVENTS_PATH = '/v1/conversation/events?page=1';

/** One environment as the page reaches it: its connection and its commands. */
export interface EnvironmentClient extends ReturnType<typeof pageCommands> {
  readonly environment: Environment;
  readonly link: ConnectionSlice;
}

export interface EnvironmentsDeps extends Omit<ConnectionSliceDeps, 'open'> {
  EventSource: new (url: string, init?: EventSourceInit) => EventSource;
  /** Whether the page runs as the installed app, which its streams say, since `alerts.surface: auto` raises alerts only there. */
  installed(): boolean;
  /** The timers and `fetch` commands run with. */
  requests: RequestDeps;
}

/** The page's environments: its own, given first, and those added. */
export function pageEnvironments(store: Store, [ownEnvironment, ...others]: readonly [Environment, ...Environment[]], deps: EnvironmentsDeps) {
  const slices = connectionSlices(store, {
    ...deps,
    open: (environment) => new deps.EventSource(environmentUrl(environment, deps.installed() ? `${EVENTS_PATH}&installed=1` : EVENTS_PATH), streamInit(environment)),
  });
  const clientOf = (environment: Environment): EnvironmentClient => {
    const link = slices.add(environment);

    return { environment, link, ...pageCommands(deps.requests, link, () => deps.now()) };
  };
  const own = clientOf(ownEnvironment);
  const clients: EnvironmentClient[] = [own, ...others.map(clientOf)];
  let started = false;

  return {
    /** The environment that served the page. */
    own,
    /** Every environment, the page's own first. */
    all: (): readonly EnvironmentClient[] => [...clients],
    /** The environment at `address`, or null when the page does not reach it. */
    of: (address: string): EnvironmentClient | null => clients.find((client) => client.environment.address === address) ?? null,
    /** Reaches another environment from now on, started when the page is. */
    add: (environment: Environment): EnvironmentClient => {
      const client = clientOf(environment);

      clients.push(client);
      if (started) client.link.start();
      return client;
    },
    /** Stops reaching another environment: its stream, timers and page key end. The page's own cannot be removed. */
    remove: (address: string): void => {
      const at = clients.findIndex((client) => client.environment.address === address && !client.environment.own);

      if (at !== -1) {
        const [client] = clients.splice(at, 1);

        client!.link.close();
        slices.remove(client!.environment);
      }
    },
    /** Runs `listener` after each change of any environment's connection, and when one is added or removed. */
    subscribe: slices.subscribe,
    start: (): void => {
      started = true;
      clients.forEach((client) => client.link.start());
    },
    close: (): void => clients.forEach((client) => client.link.close()),
  };
}

export type PageEnvironments = ReturnType<typeof pageEnvironments>;
