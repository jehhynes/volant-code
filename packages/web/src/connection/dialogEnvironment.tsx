// The environment the views of one environment show (docs/multi-environment.md § The web UI): Server's Open sessions and server log, and
// the worktree browser, each read from and act on one environment, chosen in an environment picker they share, which shows while two or more
// environments run a checked project. The page's own until the operator chooses another.
import type { VNode } from 'preact';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import { environmentName } from './environment.js';
import type { EnvironmentClient, PageEnvironments } from './environments.js';
import { MachineIcon } from './machineIcon.js';
import { MenuButton, MenuRow } from '../shell/menu.js';
import type { Store } from '../shell/store.js';

/** An environment a picker offers: its address, its name and icon, whether the page is on its computer, and whether commands can go to it now. */
export interface EnvironmentChoice {
  readonly address: string;
  readonly name: string;
  readonly icon: EnvironmentIcon;
  readonly local: boolean;
  readonly reached: boolean;
}

/**
 * Adds the `dialogEnvironment` slice: the address of the environment chosen, null for the page's own. `project` gives the addresses of the
 * environments whose last list named a checked project, reached now or not.
 */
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
    /** The environments a picker offers: the page's own, then each other one of a checked project, reached or not, and the one chosen. */
    choices: (): readonly EnvironmentChoice[] =>
      environments
        .all()
        .filter((one) => one.environment.own || one.environment.address === slice.get() || project().includes(one.environment.address))
        .map((one) => ({ address: one.environment.address, name: environmentName(one.environment), icon: one.link.icon(), local: one.link.local(), reached: one.environment.own || one.link.connected() })),
    /** Shows the environment at `address` in the dialogs. */
    choose: (address: string): void => slice.set(environments.of(address)?.environment.own === false ? address : null),
  };
}

export type DialogEnvironment = ReturnType<typeof dialogEnvironment>;

/**
 * The picker of the environment a view shows: its icon, its name and a chevron, with no label, opening a menu that marks this computer and
 * disables an environment the page does not reach, or with `note` notes each reached one. Nothing while it offers one environment.
 */
export function EnvironmentPicker({ choice, disabled = false, note }: { choice: Pick<DialogEnvironment, 'choices' | 'client' | 'choose'>; disabled?: boolean; note?: ((address: string) => VNode | undefined) | undefined }): VNode | null {
  const choices = choice.choices();
  const shown = choice.client().environment.address;
  const current = choices.find((one) => one.address === shown);

  if (choices.length < 2 || current === undefined) {
    return null;
  }

  return (
    <MenuButton as="span" anchor="menu-anchor environment-picker" look="bar" class="environment-picker-button" action="environment-switch" disabled={disabled} name={`Environment: ${current.name}`} title={`Environment: ${current.name}`} icon={<MachineIcon icon={current.icon} />} label={current.name} menu="environment-menu" menuName="Environment">
      {(close) =>
        choices.map((one) => (
          <MenuRow
            check="radio"
            checked={one.address === shown}
            data={{ 'data-value': one.address }}
            disabled={!one.reached}
            lead={<MachineIcon icon={one.icon} />}
            label={one.name}
            // A page at a loopback address already names its own environment "This computer".
            // Server's picker also notes each environment's load (the load meter's gauge, plugins/load-meter).
            note={!one.reached ? 'Not reached' : (note?.(one.address) ?? (one.local && one.name !== 'This computer' ? 'this computer' : undefined))}
            onClick={() => {
              close(true);
              choice.choose(one.address);
            }}
          />
        ))
      }
    </MenuButton>
  );
}
