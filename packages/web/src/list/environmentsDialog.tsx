// The Environments dialog (docs/multi-environment.md § The web UI): the environments this page reaches, each with its state, adding one by its
// address and a pairing code from it, typed or read from its Pair a device's QR code, and removing one. It sits outside Settings, so a paired
// device reaches it.
import type { ConnectionView } from '../connection/connectionView.js';
import { environmentAddress, keepEnvironments, pairEnvironment, pairingLink } from '../connection/deviceEnvironments.js';
import type { EnvironmentStorage } from '../connection/deviceEnvironments.js';
import type { PageEnvironments } from '../connection/environments.js';
import type { RequestDeps } from '../connection/request.js';
import type { Store } from '../shell/store.js';
import type { HeaderDialog } from './headerDialog.js';
import { ListDialogFrame as Frame } from './listDialogFrame.js';
import { cameraError, ScanIcon, ScanView } from './qrScan.js';
import type { Camera } from './qrScan.js';

interface EnvironmentsForm {
  readonly address: string;
  readonly code: string;
  readonly busy: boolean;
  readonly error: string | null;
  /** Whether the page can use a camera, which Scan QR code… needs. */
  readonly camera: boolean;
  /** Whether the camera's picture shows in place of the form. */
  readonly scanning: boolean;
  /** Whether the address and code came from a QR code just read. */
  readonly scanned: boolean;
}

const EMPTY: EnvironmentsForm = { address: '', code: '', busy: false, error: null, camera: false, scanning: false, scanned: false };

/** Why a QR code read is not taken. */
export const NOT_PAIRING = 'This QR code is not a pairing code from Volant Code. Scan the one in Pair a device.';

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

/** Adds the `environmentsDialog` slice: the add form's address, code and pairing, and its scan. */
export function environmentsDialog(store: Store, deps: { environments: PageEnvironments; storage: EnvironmentStorage; requests: RequestDeps; dialogs: HeaderDialog; camera: Camera; removed?: (address: string) => void }) {
  const slice = store.own<'environmentsDialog', EnvironmentsForm>('environmentsDialog', EMPTY);
  const keep = (): void => keepEnvironments(deps.storage, deps.environments.all().map((one) => one.environment));

  /** Pairs with the environment at the address in the form by its code, and reaches it from now on. */
  const add = async (): Promise<void> => {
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
    slice.set({ ...EMPTY, camera: slice.get().camera });
  };

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    camera: deps.camera,
    /** Opens the dialog with an empty form, and shows Scan QR code… once the page finds a camera. */
    open: (): void => {
      slice.set(EMPTY);
      deps.dialogs.open('environments');
      void deps.camera.present().then((camera) => {
        if (camera) {
          slice.set({ ...slice.get(), camera });
        }
      });
    },
    close: (): void => deps.dialogs.close(),
    type: (field: 'address' | 'code', value: string): void => slice.set({ ...slice.get(), [field]: value, error: null, scanned: false }),
    add,
    /** Shows the camera's picture in place of the form. */
    scan: (): void => {
      if (!slice.get().busy) {
        slice.set({ ...slice.get(), scanning: true, error: null, scanned: false });
      }
    },
    /** Goes back to the form, which stops the camera. */
    cancelScan: (): void => slice.set({ ...slice.get(), scanning: false }),
    /** Back on the form with why the camera did not start. */
    scanFailed: (error: unknown): void => slice.set({ ...slice.get(), scanning: false, error: cameraError(error) }),
    /** Fills the form from a pairing link read and adds its environment, as Add does; any other code read is refused. */
    scanned: async (text: string): Promise<void> => {
      const link = pairingLink(text);

      if (link === null) {
        slice.set({ ...slice.get(), scanning: false, error: NOT_PAIRING });
        return;
      }

      slice.set({ ...slice.get(), ...link, scanning: false, scanned: true, error: null });
      await add();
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
  const { address, code, busy, error, camera, scanning, scanned } = dialog.get();
  // While scanning, Escape and the backdrop go back to the form.
  const dismiss = scanning ? dialog.cancelScan : dialog.close;

  return (
    <Frame
      title="Environments"
      dismiss={dismiss}
      focus={scanning ? "[data-action='environment-scan-cancel']" : "[data-field='environment-address']"}
      buttons={
        scanning ? (
          <button type="button" class="dialog-button" data-action="environment-scan-cancel" data-dismiss onClick={dialog.cancelScan}>
            Cancel
          </button>
        ) : (
          <>
            <button type="button" class="dialog-button" data-action="list-dialog-cancel" data-dismiss disabled={busy} onClick={dialog.close}>
              Close
            </button>
            <button type="button" class="dialog-button primary" data-action="environment-add" disabled={busy || address.trim() === '' || code.trim() === ''} onClick={() => void dialog.add()}>
              Add
            </button>
          </>
        )
      }
    >
      {scanning ? (
        <ScanView camera={dialog.camera} read={(text) => void dialog.scanned(text)} failed={dialog.scanFailed} />
      ) : (
        <>
          <ul class="environment-list">
            {environments.all().map(({ environment, link }) => (
              <li class="environment" data-environment={environment.address} key={environment.address}>
                <span class="environment-address">{environment.address}{environment.own ? ' (this page)' : ''}</span>
                <span class="dialog-note environment-state">{environmentState(link.view())}</span>
                {environment.own ? null : (
                  <button type="button" class="dialog-button danger" data-action="environment-remove" onClick={() => dialog.remove(environment.address)}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p class="dialog-detail">
            {camera ? "To add an environment, open Pair a device on that computer's own page, then scan its QR code, or give its address and code here." : "To add an environment, take a code from Pair a device on that computer's own page, then give its address and the code here."}
          </p>
          {camera ? (
            <button type="button" class="dialog-button emphasis scan-button" data-action="environment-scan" disabled={busy} onClick={dialog.scan}>
              <ScanIcon />
              Scan QR code…
            </button>
          ) : null}
          <label class="dialog-field">
            <span class="dialog-label">Address</span>
            <input class="dialog-select" data-field="environment-address" type="url" placeholder="https://laptop.example.ts.net" value={address} disabled={busy} onInput={(event) => dialog.type('address', event.currentTarget.value)} />
          </label>
          <label class="dialog-field">
            <span class="dialog-label">Pairing code</span>
            <input class="dialog-select" data-field="environment-code" autocomplete="one-time-code" placeholder="ABCD-EFGH" value={code} disabled={busy} onInput={(event) => dialog.type('code', event.currentTarget.value)} />
          </label>
          {busy && scanned ? (
            <p class="dialog-note scan-read" role="status">
              Read the QR code. Adding {address}…
            </p>
          ) : null}
          {error === null ? null : <p class="dialog-error" role="alert">{error}</p>}
        </>
      )}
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
