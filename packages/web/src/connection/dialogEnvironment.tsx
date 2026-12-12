// The environment the dialogs of one environment show (docs/multi-environment.md § The web UI): Task Manager's Open sessions and server log, the
// worktree browser and New session each read from and act on one environment, chosen in an environment switcher they share, which shows while
// the page reaches more than one environment it can send commands to. The page's own until the operator chooses another.
import type { VNode } from 'preact';
import { environmentName } from './environment.js';
import type { EnvironmentClient, PageEnvironments } from './environments.js';
import type { Store } from '../shell/store.js';

/** An environment a switcher offers: its address and its name. */
export interface EnvironmentChoice {
  readonly address: string;
  readonly name: string;
}

/** Adds the `dialogEnvironment` slice: the address of the environment chosen, null for the page's own. */
export function dialogEnvironment(store: Store, environments: Pick<PageEnvironments, 'own' | 'of' | 'all'>, project: () => readonly string[] = () => environments.all().map((one) => one.environment.address)) {
  const slice = store.own<'dialogEnvironment', string | null>('dialogEnvironment', null);
  /**
   * The environment chosen, while the page reaches it, else the page's own. One that commands cannot reach stays chosen, so its commands fail
   * and say so rather than go to another environment.
   */
  const client = (): EnvironmentClient => (slice.get() === null ? null : environments.of(slice.get()!)) ?? environments.own;

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    client,
    /** The address of the environment the dialogs show, null for the page's own. */
    address: (): string | null => (client().environment.own ? null : client().environment.address),
    /** The environments a switcher offers: the page's own, then each other one of the open project commands can go to, and the one chosen. */
    choices: (): readonly EnvironmentChoice[] =>
      environments
        .all()
        .filter((one) => one.environment.own || one.environment.address === slice.get() || (one.link.connected() && project().includes(one.environment.address)))
        .map((one) => ({ address: one.environment.address, name: environmentName(one.environment) })),
    /** Shows the environment at `address` in the dialogs. */
    choose: (address: string): void => slice.set(environments.of(address)?.environment.own === false ? address : null),
  };
}

export type DialogEnvironment = ReturnType<typeof dialogEnvironment>;

/** The switcher of the environment a dialog shows; nothing while the page reaches one environment. */
export function EnvironmentSwitcher({ choice, disabled = false }: { choice: Pick<DialogEnvironment, 'choices' | 'client' | 'choose'>; disabled?: boolean }): VNode | null {
  const choices = choice.choices();

  if (choices.length < 2) {
    return null;
  }

  return (
    <label class="environment-switcher">
      <span class="environment-switcher-label">Environment</span>
      <select data-action="environment-switch" disabled={disabled} value={choice.client().environment.address} onChange={(event) => choice.choose((event.currentTarget as HTMLSelectElement).value)}>
        {choices.map((one) => (
          <option key={one.address} value={one.address}>
            {one.name}
          </option>
        ))}
      </select>
    </label>
  );
}
