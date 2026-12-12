// The Environments dialog (docs/multi-environment.md § The web UI): the environments this page reaches, each with its state, adding one by its
// address and a pairing code from it, and removing one. It sits outside Settings, so a paired device reaches it.
import type { ConnectionView } from '../connection/connectionView.js';
import { environmentAddress, keepEnvironments, pairEnvironment } from '../connection/deviceEnvironments.js';
import type { EnvironmentStorage } from '../connection/deviceEnvironments.js';
import type { PageEnvironments } from '../connection/environments.js';
import type { RequestDeps } from '../connection/request.js';
import type { Store } from '../shell/store.js';
import type { HeaderDialog } from './headerDialog.js';
import { ListDialogFrame as Frame } from './listDialogFrame.js';

interface EnvironmentsForm {
  readonly address: string;
  readonly code: string;
  readonly busy: boolean;
  readonly error: string | null;
}

const EMPTY: EnvironmentsForm = { address: '', code: '', busy: false, error: null };

/** What an environment's connection says to the operator, with what fixes it. */
export function environmentState(view: ConnectionView): string {
  switch (view.state) {
    case 'live':
      return 'Connected';
    case 'connecting':
    case 'reconnecting':
      return 'Connecting…';
    case 'offline':
      return 'Not reachable: check that the computer is on and Volant Code runs there.';
    case 'signedOut':
      return view.deviceOff === true ? 'Turned off: turn this device on in Settings › Devices on that computer.' : 'Not signed in: remove it and add it again with a new code.';
    case 'incompatible':
      return view.outdated === 'page' ? 'Runs a newer Volant Code: update Volant Code on this computer.' : 'Runs an older Volant Code: update Volant Code on that computer.';
    case 'otherEnvironment':
      return 'Another environment answers at this address: remove it and add the one there with a new code.';
  }
}

/** Adds the `environmentsDialog` slice: the add form's address, code and pairing. */
export function environmentsDialog(store: Store, deps: { environments: PageEnvironments; storage: EnvironmentStorage; requests: RequestDeps; dialogs: HeaderDialog; removed?: (address: string) => void }) {
  const slice = store.own<'environmentsDialog', EnvironmentsForm>('environmentsDialog', EMPTY);
  const keep = (): void => keepEnvironments(deps.storage, deps.environments.all().map((one) => one.environment));

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    open: (): void => {
      slice.set(EMPTY);
      deps.dialogs.open('environments');
    },
    close: (): void => deps.dialogs.close(),
    type: (field: 'address' | 'code', value: string): void => slice.set({ ...slice.get(), [field]: value, error: null }),
    /** Pairs with the environment at the typed address by the typed code, and reaches it from now on. */
    add: async (): Promise<void> => {
      const { address: typed, code, busy } = slice.get();
      const address = environmentAddress(typed);

      if (busy) {
        return;
      }

      if (address === null) {
        slice.set({ ...slice.get(), error: 'Type the environment\'s page address, such as https://laptop.example.ts.net.' });
        return;
      }

      if (deps.environments.of(address) !== null) {
        slice.set({ ...slice.get(), error: `This page already reaches ${address}.` });
        return;
      }

      slice.set({ ...slice.get(), busy: true, error: null });

      const paired = await pairEnvironment(deps.requests, address, code);

      if ('error' in paired) {
        slice.set({ ...slice.get(), busy: false, error: paired.error });
        return;
      }

      // One environment shows once: one that answers at a second address, or the page's own, is not added again.
      const known = paired.environment.id === null ? null : deps.environments.byId(paired.environment.id);

      if (known !== null) {
        slice.set({ ...slice.get(), busy: false, error: known.environment.own ? `${address} is the environment that served this page.` : `${address} is ${known.environment.address}, which this page already reaches.` });
        return;
      }

      deps.environments.add(paired.environment);
      keep();
      slice.set(EMPTY);
    },
    /** Stops reaching an environment and forgets it on this device; it works while the environment is off. */
    remove: (address: string): void => {
      deps.environments.remove(address);
      deps.removed?.(address);
      keep();
    },
  };
}

export type EnvironmentsDialog = ReturnType<typeof environmentsDialog>;

export function EnvironmentsDialogView({ dialog, environments }: { dialog: EnvironmentsDialog; environments: PageEnvironments }) {
  const { address, code, busy, error } = dialog.get();

  return (
    <Frame
      title="Environments"
      dismiss={dialog.close}
      focus="[data-field='environment-address']"
      buttons={
        <>
          <button type="button" class="dialog-button secondary" data-action="list-dialog-cancel" data-dismiss disabled={busy} onClick={dialog.close}>
            Close
          </button>
          <button type="button" class="dialog-button primary" data-action="environment-add" disabled={busy || address.trim() === '' || code.trim() === ''} onClick={() => void dialog.add()}>
            Add
          </button>
        </>
      }
    >
      <ul class="environment-list">
        {environments.all().map(({ environment, link }) => (
          <li class="environment" data-environment={environment.address} key={environment.address}>
            <span class="environment-address">{environment.address}{environment.own ? ' (this page)' : ''}</span>
            <span class="dialog-note environment-state">{environmentState(link.view())}</span>
            {environment.own ? null : (
              <button type="button" class="dialog-button secondary" data-action="environment-remove" onClick={() => dialog.remove(environment.address)}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      <p class="dialog-detail">To add an environment, take a code from Pair a device on that computer's own page, then give its address and the code here.</p>
      <label class="dialog-field">
        <span class="dialog-label">Address</span>
        <input class="dialog-select" data-field="environment-address" type="url" placeholder="https://laptop.example.ts.net" value={address} disabled={busy} onInput={(event) => dialog.type('address', event.currentTarget.value)} />
      </label>
      <label class="dialog-field">
        <span class="dialog-label">Pairing code</span>
        <input class="dialog-select" data-field="environment-code" autocomplete="one-time-code" placeholder="ABCD-EFGH" value={code} disabled={busy} onInput={(event) => dialog.type('code', event.currentTarget.value)} />
      </label>
      {error === null ? null : <p class="dialog-error" role="alert">{error}</p>}
    </Frame>
  );
}

/** The list's notice for each added environment that is not live: its address, that its work items are hidden, what is wrong and what fixes it; none while all are. */
export function EnvironmentNotices({ environments, open }: { environments: Pick<PageEnvironments, 'all'>; open(): void }) {
  const failing = environments.all().filter(({ environment, link }) => !environment.own && !['live', 'connecting', 'reconnecting'].includes(link.view().state));

  return failing.length === 0 ? null : (
    <ul class="environment-notices" aria-label="Environments">
      {failing.map(({ environment, link }) => (
        <li class="environment-notice" data-environment={environment.address} key={environment.address}>
          <button type="button" class="link" data-action="environment-notice" onClick={open}>
            {environment.address}
          </button>
          : its work items are not shown. {environmentState(link.view())}
        </li>
      ))}
    </ul>
  );
}
