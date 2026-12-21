// The Environments dialog (docs/multi-environment.md § The web UI): the environments this page reaches, each with its state, adding one by its
// address and a pairing code from it, typed or read from its Pair a device's QR code, and removing one. It sits outside Settings, so a paired
// device reaches it. It also reaches the environments the page's own environment lists as paired with it, and asks that environment for a
// pairing code from one it is not signed in to (multi-environment.md § Auto pairing).
import type { PairedEnvironment } from '@volant/shared/routes/pageEvents';
import { PAGE_PAIR_CODE } from '@volant/shared/routes/pageRoutes';
import { TAILNET_LINK } from '@volant/shared/routes/deviceRoutes';
import { REFUSAL } from '@volant/shared/routes/route';
import type { ConnectionView } from '../connection/connectionView.js';
import { environmentAddress, keepEnvironments, keptEnvironments, pairEnvironment, pairingLink } from '../connection/deviceEnvironments.js';
import type { EnvironmentStorage } from '../connection/deviceEnvironments.js';
import { environmentName, otherEnvironment } from '../connection/environment.js';
import type { EnvironmentClient, PageEnvironments } from '../connection/environments.js';
import type { RequestDeps } from '../connection/request.js';
import { useSlice } from '../shell/store.js';
import type { Store } from '../shell/store.js';
import type { HeaderDialog } from './headerDialog.js';
import { ListDialogFrame as Frame } from './listDialogFrame.js';
import { cameraError, ScanIcon, ScanView } from './qrScan.js';
import { HelpTip } from '../settings/helpTip.js';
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
  /** The environments the page's own environment lists as paired with it, from its last `hello`. */
  readonly listed: readonly PairedEnvironment[];
  /** Each listed environment's pairing through the page's own environment, by address, while it runs or once it failed. */
  readonly relays: Readonly<Record<string, Relay>>;
}

/** A pairing through the page's own environment: asking for its code, or why it failed, `off` when the environment has auto pairing off. */
export type Relay = { readonly asking: true } | { readonly error: string; readonly off: boolean };

/**
 * What the `127.0.0.1` page shows for the environments its own environment pairs with, which it does not reach: their names and the own
 * environment's page at its tailnet name, both as its last `hello` said; empty on any other page.
 */
export interface Unreached {
  readonly names: readonly string[];
  readonly page: string | null;
}

const NONE_UNREACHED: Unreached = { names: [], page: null };

const EMPTY: EnvironmentsForm = { address: '', code: '', busy: false, error: null, camera: false, scanning: false, scanned: false, listed: [], relays: {} };

/** Why a QR code read is not taken. */
export const NOT_PAIRING = 'This QR code is not a pairing code from Volant Code. Scan the one in Pair a device.';

/** What an environment's connection says to the operator, with what fixes it; `listed` for one the page's own environment lists, which is not removed here. */
export function environmentState(view: ConnectionView, listed = false): string {
  switch (view.state) {
    case 'live':
      return 'Connected';
    case 'connecting':
    case 'reconnecting':
      return 'Connecting…';
    case 'offline':
      return 'Not reachable: check that the computer is on and Volant Code runs there.';
    case 'signedOut':
      return view.deviceOff === true ? 'Turned off: turn this device on in Settings › Devices on that computer.' : listed ? 'Not signed in: add it with a new code.' : 'Not signed in: remove it and add it again with a new code.';
    case 'incompatible':
      return view.outdated === 'page' ? 'Runs a newer Volant Code: update Volant Code on this computer.' : 'Runs an older Volant Code: update Volant Code on that computer.';
    case 'otherEnvironment':
      return 'Another environment answers at this address: remove it and add the one there with a new code.';
  }
}

/** What the dialog needs of the page's environments. */
type Environments = Pick<PageEnvironments, 'all' | 'of' | 'byId' | 'add' | 'remove' | 'own' | 'subscribe'>;

/**
 * Adds the `environmentsDialog` slice: the add form's address, code and pairing, and its scan; and the environments the page's own environment
 * lists, with each pairing through it.
 */
export function environmentsDialog(
  store: Store,
  deps: {
    environments: Environments;
    storage: EnvironmentStorage;
    requests: RequestDeps;
    dialogs: HeaderDialog;
    camera: Camera;
    removed?: (address: string) => void;
    /** Opens an empty tab, or null where the browser blocks it (`window.open`). */
    openTab?: () => Pick<Window, 'location' | 'close'> | null;
    /** Says why Open did not take this browser to the tailnet page. */
    refused?: (text: string) => void;
  },
) {
  const slice = store.own<'environmentsDialog', EnvironmentsForm>('environmentsDialog', EMPTY);
  // Apart from the form, which Open empties.
  const unreached = store.own<'environmentsUnreached', Unreached>('environmentsUnreached', NONE_UNREACHED);
  let opening = false;
  const own = deps.environments.own;
  /** The addresses this device keeps, which it added itself. */
  const kept = (): Set<string> => new Set(keptEnvironments(deps.storage).map((one) => one.address));
  const idOf = (client: Pick<EnvironmentClient, 'environment' | 'link'>): string | null => client.link.id() ?? client.environment.id;
  /** Whether the page's own environment lists this one. */
  const listed = (client: Pick<EnvironmentClient, 'environment' | 'link'>): boolean => !client.environment.own && slice.get().listed.some((one) => one.id === idOf(client) || one.address === client.environment.address);
  /** Whether the page's own environment lists this environment at this address, the one it proves, so a relayed code may go there. */
  const relayable = (client: Pick<EnvironmentClient, 'environment' | 'link'>): boolean => slice.get().listed.some((one) => one.id === idOf(client) && one.address === client.environment.address);
  // A listed environment is never kept on the device; one the device added stays kept while it is also listed.
  const keep = (): void => {
    const added = kept();

    keepEnvironments(deps.storage, deps.environments.all().filter((one) => !listed(one) || added.has(one.environment.address)).map((one) => one.environment));
  };
  const setRelay = (address: string, relay: Relay | null): void => {
    const { [address]: _dropped, ...others } = slice.get().relays;

    slice.set({ ...slice.get(), relays: relay === null ? others : { ...others, [address]: relay } });
  };
  // The listed environments asked for a code in their current signed-out state, by address; one live again may be asked again.
  const asked = new Set<string>();

  /** Asks the page's own environment for a code from `client`'s environment and pairs this page with it, then reaches it again. */
  const relay = async (client: EnvironmentClient): Promise<void> => {
    const address = client.environment.address;
    const id = idOf(client);

    if (id === null) {
      return;
    }

    setRelay(address, { asking: true });

    const answer = await own.callRoute(PAGE_PAIR_CODE, { environment: id });

    // Unlisted or moved meanwhile: its answer is dropped.
    if (!relayable(client) || deps.environments.of(address) !== client) {
      setRelay(address, null);
      return;
    }

    if ('failed' in answer) {
      const said = answer.failed.body['error'];

      setRelay(address, { error: typeof said === 'string' ? said : `${environmentName(own.environment)} did not answer.`, off: answer.failed.body['code'] === REFUSAL.autoPairOff });
      return;
    }

    const paired = await pairEnvironment(deps.requests, address, answer.value.code);

    if (deps.environments.of(address) !== client) {
      return;
    }

    if ('error' in paired) {
      setRelay(address, { error: paired.error, off: false });
      return;
    }

    setRelay(address, null);
    client.link.retryNow();
  };

  /** Asks once per signed-out state for each listed environment that is signed out, not turned off, while both it and the page's own name `auto-pair`. */
  const consider = (): void => {
    for (const client of deps.environments.all()) {
      const address = client.environment.address;
      const view = client.link.view();

      if (view.state === 'live') {
        asked.delete(address);
      }

      if (!relayable(client) || view.state !== 'signedOut' || view.deviceOff === true || asked.has(address)) {
        continue;
      }

      if (own.link.state() !== 'live' || !own.link.capabilities().includes('auto-pair') || !client.link.capabilities().includes('auto-pair')) {
        continue;
      }

      asked.add(address);
      void relay(client);
    }
  };

  deps.environments.subscribe(consider);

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

    const reached = deps.environments.of(address);

    // An environment the page reaches but is not signed in to pairs again and connects again.
    if (reached !== null && reached.link.state() !== 'signedOut') {
      slice.set({ ...slice.get(), error: `This page already reaches ${address}.` });
      return;
    }

    slice.set({ ...slice.get(), busy: true, error: null });

    const paired = await pairEnvironment(deps.requests, address, code);

    if ('error' in paired) {
      slice.set({ ...slice.get(), busy: false, error: paired.error });
      return;
    }

    if (reached !== null) {
      setRelay(address, null);
      reached.link.retryNow();
      keep();
      slice.set({ ...slice.get(), address: '', code: '', busy: false, error: null, scanned: false });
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
    slice.set({ ...slice.get(), address: '', code: '', busy: false, error: null, scanning: false, scanned: false });
  };

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    camera: deps.camera,
    /** Whether the page's own environment lists the environment, which the page then reaches without the device keeping it. */
    listed,
    /** The page's own environment's name, which a listed environment is reached through. */
    through: (): string => environmentName(own.environment),
    /** The `127.0.0.1` page's environments it does not reach, as its own environment's last `hello` said. */
    unreached: { get: unreached.get, subscribe: unreached.subscribe },
    /**
     * Opens this computer's page at its tailnet name in a new tab, opened on the press so no pop-up blocker stops it, through a one-time link that
     * signs this browser in there or keeps the sign-in it holds; a link to another origin than the notice names is refused.
     */
    openTailnet: async (): Promise<void> => {
      const page = unreached.get().page;
      const refused = deps.refused ?? (() => {});

      if (page === null || opening) {
        return;
      }

      const tab = (deps.openTab ?? (() => window.open('', '_blank')))();

      if (tab === null) {
        refused(`Allow pop-ups for this page, or open ${page}.`);
        return;
      }

      if ('opener' in tab) {
        (tab as { opener: unknown }).opener = null;
      }

      opening = true;

      try {
        const answer = await own.callRoute(TAILNET_LINK, {});

        if ('failed' in answer) {
          const said = answer.failed.body['error'];

          tab.close();
          refused(typeof said === 'string' ? said : `${environmentName(own.environment)} did not answer.`);
        } else if (!URL.canParse(answer.value.url) || new URL(answer.value.url).origin !== new URL(page).origin) {
          tab.close();
          refused("This computer's tailnet name changed: reload this page.");
        } else {
          tab.location.href = answer.value.url;
        }
      } finally {
        opening = false;
      }
    },
    /**
     * The environments the page's own environment lists, from its `hello`: each not reached yet is reached, and one only listed that the list
     * dropped is no longer reached. The `127.0.0.1` page reaches no other environment; it names them, with `address`, the own environment's
     * page at its tailnet name.
     */
    paired: (paired: readonly PairedEnvironment[], address: string | null = null): void => {
      const now = paired.filter((one) => environmentAddress(one.address) === one.address && one.id !== own.link.id());

      if (!own.environment.address.startsWith('https://')) {
        const page = address !== null && environmentAddress(address) === address ? `${address}/page/` : null;

        unreached.set(now.length === 0 ? NONE_UNREACHED : { names: now.map((one) => environmentName(one)), page });
        return;
      }

      const before = slice.get().listed;
      const added = kept();

      slice.set({ ...slice.get(), listed: now });

      for (const one of now) {
        if ((deps.environments.byId(one.id) ?? deps.environments.of(one.address)) === null) {
          deps.environments.add(otherEnvironment(one.address, one.id));
        }
      }

      for (const one of before) {
        const client = now.some((still) => still.id === one.id) ? null : (deps.environments.byId(one.id) ?? deps.environments.of(one.address));

        if (client === null || client.environment.own) {
          continue;
        }

        // Unlisted, it is asked again once listed again; one the device added stays, as before it was listed.
        asked.delete(client.environment.address);
        setRelay(client.environment.address, null);

        if (!added.has(client.environment.address)) {
          deps.environments.remove(client.environment.address);
          deps.removed?.(client.environment.address);
        }
      }

      consider();
    },
    /** Asks the page's own environment for a listed environment's code again, after a refusal. */
    retryRelay: (address: string): void => {
      const client = deps.environments.of(address);

      if (client !== null && relayable(client) && !('asking' in (slice.get().relays[address] ?? {}))) {
        asked.add(address);
        void relay(client);
      }
    },
    /** Opens the dialog with an empty form, and shows Scan QR code… once the page finds a camera. */
    open: (): void => {
      slice.set({ ...EMPTY, listed: slice.get().listed, relays: slice.get().relays });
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
  // The 127.0.0.1 page reaches no other environment: no environment's cookie reaches its origin.
  const loopback = !environments.own.environment.address.startsWith('https://');
  // While scanning, Escape and the backdrop go back to the form.
  const dismiss = scanning ? dialog.cancelScan : dialog.close;

  return (
    <Frame
      title="Environments"
      dismiss={dismiss}
      focus={scanning ? "[data-action='environment-scan-cancel']" : loopback ? "[data-action='list-dialog-cancel']" : "[data-field='environment-address']"}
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
            {loopback ? null : (
              <button type="button" class="dialog-button primary" data-action="environment-add" disabled={busy || address.trim() === '' || code.trim() === ''} onClick={() => void dialog.add()}>
                Add
              </button>
            )}
          </>
        )
      }
    >
      {scanning ? (
        <ScanView camera={dialog.camera} read={(text) => void dialog.scanned(text)} failed={dialog.scanFailed} />
      ) : (
        <>
          <ul class="environment-list">
            {environments.all().map((client) => {
              const { environment, link } = client;
              const listed = dialog.listed(client);
              const relay = dialog.get().relays[environment.address];
              const through = dialog.through();

              return (
                <li class="environment" data-environment={environment.address} key={environment.address}>
                  <span class="environment-address" data-tip={listed ? `Reached through ${through}. To stop reaching it, forget the pairing in Settings › Devices on ${through}.` : undefined}>
                    {environment.address}
                    {environment.own ? ' (this page)' : listed ? ` through ${through}` : ''}
                  </span>
                  {relay !== undefined && 'asking' in relay ? (
                    <span class="dialog-note environment-state">Pairing through {through}…</span>
                  ) : relay !== undefined ? (
                    <span class="dialog-note environment-state environment-relay-error">
                      {relay.error}{' '}
                      <button type="button" class="dialog-button" data-action="environment-relay-retry" onClick={() => dialog.retryRelay(environment.address)}>
                        Try again
                      </button>
                    </span>
                  ) : (
                    <span class="dialog-note environment-state">{environmentState(link.view(), listed)}</span>
                  )}
                  {environment.own || listed ? null : (
                    <button type="button" class="dialog-button danger" data-action="environment-remove" onClick={() => dialog.remove(environment.address)}>
                      Remove
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {loopback ? (
            <p class="dialog-detail">At {environments.own.environment.address}, this page reaches only this computer. To add another environment, open this computer's page at its tailnet name.</p>
          ) : (
            <>
              {camera ? (
                <button type="button" class="dialog-button emphasis scan-button" data-action="environment-scan" disabled={busy} onClick={dialog.scan}>
                  <ScanIcon />
                  Scan QR code…
                </button>
              ) : null}
              <label class="dialog-field">
                <span class="dialog-label">Address <HelpTip id="environment-address-help" label="Address">{camera ? "Open Pair a device on that computer's own page, then scan its QR code, or give its address and code here." : "Take a code from Pair a device on that computer's own page, then give its address and the code here."}</HelpTip></span>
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
        </>
      )}
    </Frame>
  );
}

/**
 * The list's notice for each added environment that is not live: its address, that its work items are hidden, what is wrong and what fixes it;
 * none while all are. A listed environment being paired through the page's own environment shows none, nor one whose auto pairing is off, which
 * the dialog alone says; one whose pairing failed otherwise says why.
 */
export function EnvironmentNotices({ environments, open, dialog }: { environments: Pick<PageEnvironments, 'all'>; open(): void; dialog?: Pick<EnvironmentsDialog, 'get' | 'listed' | 'unreached' | 'openTailnet'> }) {
  const relays = dialog?.get().relays ?? {};
  const unreached = useSlice(dialog?.unreached ?? { get: () => NONE_UNREACHED, subscribe: () => () => {} });
  const failing = environments.all().filter(({ environment, link }) => {
    const relay = relays[environment.address];

    return !environment.own && !['live', 'connecting', 'reconnecting'].includes(link.view().state) && (relay === undefined || (!('asking' in relay) && !relay.off));
  });

  return failing.length === 0 && unreached.names.length === 0 ? null : (
    <ul class="environment-notices" aria-label="Environments">
      {unreached.names.length === 0 ? null : <UnreachedNotice unreached={unreached} open={() => void dialog?.openTailnet()} here={environments.all().find((one) => one.environment.own)?.environment.address ?? ''} />}
      {failing.map((client) => {
        const relay = relays[client.environment.address];

        return (
          <li class="environment-notice" data-environment={client.environment.address} key={client.environment.address}>
            <button type="button" class="link" data-action="environment-notice" onClick={open}>
              {client.environment.address}
            </button>
            : its work items are not shown. {relay !== undefined && 'error' in relay ? relay.error : environmentState(client.link.view(), dialog?.listed(client as EnvironmentClient) ?? false)}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The `127.0.0.1` page's notice: the environments it does not reach, why their work items are missing, and Open, which takes this browser to
 * this computer's page at its tailnet name, signed in, in a new tab, since a page framed by the browser extension cannot show the pairing form.
 */
function UnreachedNotice({ unreached: { names, page }, here, open }: { unreached: Unreached; here: string; open(): void }) {
  const several = names.length > 1;
  const named = several ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}` : names[0]!;

  return (
    <li class="environment-notice" data-environment="unreached">
      {named} {several ? 'are' : 'is'} not reached from this page at {here}, so {several ? 'their' : 'its'} work items are not shown.{' '}
      {page === null ? (
        "This computer's page has no tailnet name now: check that Tailscale runs here and is on in Settings › Devices, then reload this page."
      ) : (
        <>
          <button type="button" class="link" data-action="environment-tailnet" onClick={open}>
            Open {page}
          </button>
          .
        </>
      )}
    </li>
  );
}
