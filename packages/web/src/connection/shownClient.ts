// The client of the shown environment (docs/multi-environment.md § The page and its environments): the environment that holds the work item
// the page opens, else the page's own. The features about the open work item (its conversation, tabs, files, History, Console and commands)
// take this one client, so each of their requests goes to the environment that holds the work item, and a change of environment reads to them
// as a new stream: another page key.
import type { ConnectionSlice } from './connectionSlice.js';
import type { EnvironmentClient, PageEnvironments } from './environments.js';
import { itemKey } from './environment.js';
import type { Environment } from './environment.js';

/** A client that follows the shown environment. */
export interface ShownClient extends Omit<EnvironmentClient, 'environment'> {
  readonly environment: Environment;
  /** The client the requests go to now. */
  current(): EnvironmentClient;
  /**
   * The key of a work item or session of the shown environment in what the device keeps (`itemKey`): with the ID its `hello` named; its own ID
   * as text before an environment names one, as an older server's does.
   */
  keyOf(id: number | string): string;
}

/**
 * The shown environment's client: `address` names the environment, null for the page's own; one the page no longer reaches gives the page's
 * own. `subscribe` runs its listener when the address may have changed.
 */
export function shownClient(environments: Pick<PageEnvironments, 'own' | 'of' | 'subscribe'>, address: () => string | null, subscribe: (listener: () => void) => () => void): ShownClient {
  const current = (): EnvironmentClient => {
    const named = address();

    // An environment removed while chosen: the selection forgets it (pageFeatures.ts); meanwhile the page's own answers, whose commands name
    // no work item of the one removed, since its session was cleared with the choice.
    return (named === null ? null : environments.of(named)) ?? environments.own;
  };
  const link: ConnectionSlice = {
    get environment() {
      return current().environment;
    },
    state: () => current().link.state(),
    view: () => current().link.view(),
    offline: () => current().link.offline(),
    connected: () => current().link.connected(),
    key: () => current().link.key(),
    id: () => current().link.id(),
    capabilities: () => current().link.capabilities(),
    plugins: () => current().link.plugins(),
    build: () => current().link.build(),
    pluginsChanged: (plugins) => current().link.pluginsChanged(plugins),
    local: () => current().link.local(),
    subscribe: (listener) => {
      const ends = [environments.subscribe(listener), subscribe(listener)];

      return () => ends.forEach((end) => end());
    },
    icon: () => current().link.icon(),
    iconChosen: (icon) => current().link.iconChosen(icon),
    hello: (key, id, icon, plugins, build) => current().link.hello(key, id, icon, plugins, build),
    check: () => current().link.check(),
    start: () => current().link.start(),
    retryNow: () => current().link.retryNow(),
    whenLive: (ms) => current().link.whenLive(ms),
    reload: () => current().link.reload(),
    close: () => current().link.close(),
  };

  return {
    get environment() {
      return current().environment;
    },
    current,
    keyOf: (id) => itemKey(current().link.id(), id),
    link,
    post: (...args) => current().post(...args),
    newOp: () => current().newOp(),
    callRoute: (route, input) => current().callRoute(route, input),
    callRetrying: (route, build, retryFor) => current().callRetrying(route, build, retryFor),
  };
}
