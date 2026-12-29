// The Your environments dialog (docs/multi-environment.md § The web UI): the environments this page reaches, each with its state and build, adding one by its
// address and a pairing code from it, typed or read from its Pair a device's QR code, and removing one. It sits outside Settings, so a paired
// device reaches it. It also reaches the environments the page's own environment lists as paired with it, and asks that environment for a
// pairing code from one it is not signed in to (multi-environment.md § Auto pairing).
import type { PairedEnvironment } from '@volant/shared/routes/pageEvents';
import { PAGE_PAIR_CODE } from '@volant/shared/routes/pageRoutes';
import { TAILNET_LINK } from '@volant/shared/routes/deviceRoutes';
import { REFUSAL } from '@volant/shared/routes/route';
import { t } from '../language/pageTexts.js';
import type { ConnectionView } from '../connection/connectionView.js';
import { environmentAddress, keepEnvironments, keptEnvironments, pairEnvironment, pairingLink } from '../connection/deviceEnvironments.js';
import type { EnvironmentStorage } from '../connection/deviceEnvironments.js';
import { MachineIcon } from '../connection/machineIcon.js';
import { environmentName, otherEnvironment } from '../connection/environment.js';
import type { Environment } from '../connection/environment.js';
import type { EnvironmentClient, PageEnvironments } from '../connection/environments.js';
import type { RequestDeps } from '../connection/request.js';
import type { Store } from '../shell/store.js';
import { showWorking } from '../shell/working.js';
import type { HeaderDialog } from './headerDialog.js';
import { ListDialogFrame as Frame } from './listDialogFrame.js';
import { cameraError, ScanIcon, ScanView } from './qrScan.js';
import { HelpTip } from '../settings/helpTip.js';
import type { Camera } from './qrScan.js';

interface EnvironmentsForm {
  /** Whether the form shows in place of the list, which Add an environment… and Sign in… open. */
  readonly adding: boolean;
  /** The name of the environment Sign in… opened the form for; null for one to add. */
  readonly signingIn: string | null;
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

const EMPTY: EnvironmentsForm = { adding: false, signingIn: null, address: '', code: '', busy: false, error: null, camera: false, scanning: false, scanned: false, listed: [], relays: {} };

/** An environment's connection as the operator reads it: its state in a word or two, and what fixes one that is a problem. */
export interface EnvironmentState {
  readonly label: string;
  readonly tone: 'live' | 'waiting' | 'problem';
  readonly fix: string | null;
}

export function environmentState(view: ConnectionView): EnvironmentState {
  const problem = (label: string, fix: string): EnvironmentState => ({ label, tone: 'problem', fix });

  switch (view.state) {
    case 'live':
      return { label: t('app.connection.connected.status'), tone: 'live', fix: null };
    case 'connecting':
    case 'reconnecting':
      return { label: t('list.environment.connecting.status'), tone: 'waiting', fix: null };
    case 'offline':
      return problem(t('list.environment.offline.status'), t('list.environment.offline.note'));
    case 'signedOut':
      return view.deviceOff === true ? problem(t('app.connection.turnedOff.status'), t('list.environment.deviceOff.note')) : problem(t('list.environment.signedOut.status'), t('list.environment.signedOut.note'));
    case 'incompatible':
      return view.outdated === 'page' ? problem(t('list.environment.newer.status'), t('list.environment.newer.note')) : problem(t('list.environment.older.status'), t('list.environment.older.note'));
    case 'otherEnvironment':
      return problem(t('list.environment.other.status'), t('list.environment.other.note'));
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
  /** The form, empty but for `patch`; the camera and the listed environments stay. */
  const reset = (patch: Partial<EnvironmentsForm> = {}): void => {
    const { camera, listed: listedNow, relays } = slice.get();

    slice.set({ ...EMPTY, camera, listed: listedNow, relays, ...patch });
  };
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

      setRelay(address, { error: typeof said === 'string' ? said : t('list.environment.noAnswer.error', { environment: environmentName(own.environment) }), off: answer.failed.body['code'] === REFUSAL.autoPairOff });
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
      slice.set({ ...slice.get(), error: t('list.environment.badAddress.error') });
      return;
    }

    const reached = deps.environments.of(address);

    // An environment the page reaches but is not signed in to pairs again and connects again.
    if (reached !== null && reached.link.state() !== 'signedOut') {
      slice.set({ ...slice.get(), error: t('list.environment.alreadyReached.error', { address }) });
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
      slice.set({ ...slice.get(), adding: false, signingIn: null, address: '', code: '', busy: false, error: null, scanned: false });
      return;
    }

    // One environment shows once: one that answers at a second address, or the page's own, is not added again.
    const known = paired.environment.id === null ? null : deps.environments.byId(paired.environment.id);

    if (known !== null) {
      slice.set({ ...slice.get(), busy: false, error: known.environment.own ? t('list.environment.isOwn.error', { address }) : t('list.environment.sameAs.error', { address, known: known.environment.address }) });
      return;
    }

    deps.environments.add(paired.environment);
    keep();
    slice.set({ ...slice.get(), adding: false, signingIn: null, address: '', code: '', busy: false, error: null, scanning: false, scanned: false });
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
        refused(t('list.environment.popUpBlocked.error', { page }));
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
          refused(typeof said === 'string' ? said : t('list.environment.noAnswer.error', { environment: environmentName(own.environment) }));
        } else if (!URL.canParse(answer.value.url) || new URL(answer.value.url).origin !== new URL(page).origin) {
          tab.close();
          refused(t('list.environment.nameChanged.error'));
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

        unreached.set({ names: now.map((one) => environmentName(one)), page });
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
    /** Shows the form that adds an environment in place of the list. */
    showForm: (): void => reset({ adding: true }),
    /** Shows the form for a new code from an environment this page is signed out of. */
    signIn: (environment: Pick<Environment, 'address'>): void => reset({ adding: true, signingIn: environmentName(environment), address: environment.address }),
    /** Goes back from the form to the list, unless a pairing runs, whose failure the form shows. */
    back: (): void => {
      if (!slice.get().busy) {
        reset();
      }
    },
    /** Opens the dialog on its list, and shows Scan QR code… once the page finds a camera. */
    open: (): void => {
      reset({ camera: false });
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
        slice.set({ ...slice.get(), scanning: false, error: t('list.scan.notPairing.error') });
        return;
      }

      const { signingIn, address } = slice.get();

      if (signingIn !== null && link.address !== address) {
        slice.set({ ...slice.get(), scanning: false, error: t('list.scan.otherEnvironment.error', { address: link.address, environment: signingIn }) });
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

/** One environment: its icon, name and state, then the build a connected one runs or what fixes a problem, its address and what the operator can do. */
function EnvironmentRow({ dialog, client, canPair }: { dialog: EnvironmentsDialog; client: EnvironmentClient; canPair: boolean }) {
  const { environment, link } = client;
  const listed = dialog.listed(client);
  const relay = dialog.get().relays[environment.address];
  const asking = relay !== undefined && 'asking' in relay;
  const failed = relay !== undefined && 'error' in relay ? relay.error : null;
  const through = dialog.through();
  const view = link.view();
  const state: EnvironmentState = asking ? { label: t('list.environment.pairing.status'), tone: 'waiting', fix: null } : environmentState(view);
  const detail = failed ?? state.fix ?? (state.tone === 'live' ? link.build() : null);
  const signIn = canPair && !asking && view.state === 'signedOut' && view.deviceOff !== true;
  const removable = !environment.own && !listed;

  return (
    <li class="environment" data-environment={environment.address}>
      <MachineIcon icon={link.icon()} />
      <span class="environment-name">
        {environmentName(environment)}
        {environment.own ? (
          <span class="environment-note">{t('list.environment.thisPage.note')}</span>
        ) : listed ? (
          <span class="environment-note" data-tip={t('list.environment.through.tip', { environment: through })}>
            {t('list.environment.through.note', { environment: through })}
          </span>
        ) : null}
      </span>
      <span class="environment-state" data-tone={state.tone}>{state.label}</span>
      {detail === null ? null : <span class="environment-detail" data-tone={state.tone}>{detail}</span>}
      <span class="environment-address">{new URL(environment.address).host}</span>
      {failed !== null || signIn || removable ? (
        <span class="environment-actions">
          {failed === null ? null : (
            <button type="button" class="dialog-button" data-action="environment-relay-retry" onClick={() => dialog.retryRelay(environment.address)}>
              {t('common.tryAgain.label')}
            </button>
          )}
          {signIn ? (
            <button type="button" class="dialog-button emphasis" data-action="environment-sign-in" onClick={() => dialog.signIn(environment)}>
              {t('list.environment.signInOpen.label')}
            </button>
          ) : null}
          {removable ? (
            <button type="button" class="dialog-button danger" data-action="environment-remove" onClick={() => dialog.remove(environment.address)}>
              {t('common.remove.label')}
            </button>
          ) : null}
        </span>
      ) : null}
    </li>
  );
}

export function EnvironmentsDialogView({ dialog, environments }: { dialog: EnvironmentsDialog; environments: PageEnvironments }) {
  const { adding, signingIn, address, code, busy, error, camera, scanning, scanned } = dialog.get();
  // The 127.0.0.1 page reaches no other environment: no environment's cookie reaches its origin.
  const loopback = !environments.own.environment.address.startsWith('https://');

  if (scanning) {
    return (
      <Frame
        title={t('list.scan.page.label')}
        dismiss={dialog.cancelScan}
        focus="[data-action='environment-scan-cancel']"
        buttons={
          <button type="button" class="dialog-button" data-action="environment-scan-cancel" data-dismiss onClick={dialog.cancelScan}>
            {t('common.cancel.label')}
          </button>
        }
      >
        <ScanView camera={dialog.camera} read={(text) => void dialog.scanned(text)} failed={dialog.scanFailed} />
      </Frame>
    );
  }

  if (adding) {
    return (
      <Frame
        title={signingIn === null ? t('list.environment.add.label') : t('list.environment.signInTo.label', { environment: signingIn })}
        dismiss={dialog.back}
        focus={signingIn === null ? "[data-field='environment-address']" : "[data-field='environment-code']"}
        buttons={
          <>
            <button type="button" class="dialog-button" data-action="environment-back" data-dismiss disabled={busy} onClick={dialog.back}>
              {t('common.back.label')}
            </button>
            <button type="button" class="dialog-button primary" data-action="environment-add" disabled={busy || address.trim() === '' || code.trim() === ''} onClick={(event) => showWorking(event.currentTarget, dialog.add)}>
              {t(signingIn === null ? 'common.add.label' : 'list.environment.signIn.label')}
            </button>
          </>
        }
      >
        {camera ? (
          <button type="button" class="dialog-button emphasis scan-button" data-action="environment-scan" disabled={busy} onClick={dialog.scan}>
            <ScanIcon />
            {t('list.scan.open.label')}
          </button>
        ) : null}
        <label class="dialog-field">
          <span class="dialog-label">{t('list.environment.address.label')} <HelpTip id="environment-address-help" label={t('list.environment.address.label')}>{t(camera ? 'list.environment.addressScan.help' : 'list.environment.address.help')}</HelpTip></span>
          <input class="dialog-select" data-field="environment-address" type="url" placeholder={t('list.environment.address.placeholder')} value={address} disabled={busy || signingIn !== null} onInput={(event) => dialog.type('address', event.currentTarget.value)} />
        </label>
        <label class="dialog-field">
          <span class="dialog-label">{t('list.environment.code.label')}</span>
          <input class="dialog-select" data-field="environment-code" autocomplete="one-time-code" placeholder={t('list.environment.code.placeholder')} value={code} disabled={busy} onInput={(event) => dialog.type('code', event.currentTarget.value)} />
        </label>
        {busy && scanned ? (
          <p class="dialog-note scan-read" role="status">
            {t(signingIn === null ? 'list.scan.adding.status' : 'list.scan.signingIn.status', { address })}
          </p>
        ) : null}
        {error === null ? null : <p class="dialog-error" role="alert">{error}</p>}
      </Frame>
    );
  }

  return (
    <Frame
      title={t('list.environments.page.label')}
      dismiss={dialog.close}
      focus={loopback ? "[data-action='list-dialog-cancel']" : "[data-action='environment-show-form']"}
      buttons={
        <>
          {loopback ? null : (
            <button type="button" class="dialog-button emphasis environment-show-form" data-action="environment-show-form" onClick={dialog.showForm}>
              {t('list.environment.addOpen.label')}
            </button>
          )}
          <button type="button" class="dialog-button" data-action="list-dialog-cancel" data-dismiss onClick={dialog.close}>
            {t('common.close.label')}
          </button>
        </>
      }
    >
      <ul class="environment-list">
        {environments.all().map((client) => (
          <EnvironmentRow key={client.environment.address} dialog={dialog} client={client} canPair={!loopback} />
        ))}
      </ul>
      {loopback ? (
        <>
          <p class="dialog-detail">{t('list.environments.onlyThis.note', { address: environments.own.environment.address })}</p>
          {dialog.unreached.get().page === null ? null : (
            <button type="button" class="dialog-button emphasis" data-action="environment-open-tailnet" onClick={() => void dialog.openTailnet()}>
              {t('list.environments.openPage.label', { page: dialog.unreached.get().page! })}
            </button>
          )}
        </>
      ) : null}
    </Frame>
  );
}
