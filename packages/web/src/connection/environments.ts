// The page's environments (docs/multi-environment.md § The page and its environments): for each, its connection, which owns its stream
// (connectionSlice.ts), and its commands (pageCommands.ts), so every request about a work item goes to the environment that holds it.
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

/** The page's environments, the page's own first: a connection and commands for each. */
export function pageEnvironments(store: Store, environments: readonly Environment[], deps: EnvironmentsDeps) {
  const links = connectionSlices(store, environments, {
    ...deps,
    open: (environment) => new deps.EventSource(environmentUrl(environment, deps.installed() ? `${EVENTS_PATH}&installed=1` : EVENTS_PATH), streamInit(environment)),
  });
  const clients: readonly EnvironmentClient[] = links.map((link) => ({ environment: link.environment, link, ...pageCommands(deps.requests, link, () => deps.now()) }));
  const own = clients.find((client) => client.environment.own);

  if (own === undefined) {
    throw new Error("The page's own environment is missing.");
  }

  return {
    /** The environment that served the page. */
    own,
    all: (): readonly EnvironmentClient[] => clients,
    /** The environment at `address`, or null when the page does not reach it. */
    of: (address: string): EnvironmentClient | null => clients.find((client) => client.environment.address === address) ?? null,
    start: (): void => clients.forEach((client) => client.link.start()),
    close: (): void => clients.forEach((client) => client.link.close()),
  };
}
