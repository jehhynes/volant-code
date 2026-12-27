import qrcode from 'qrcode-generator';
import { DEVICE_NAME_CHARS, deviceName, relayedSwitch } from '@volant/shared/routes/deviceRoutes';
import type { DeviceView, Pairing } from '@volant/shared/routes/deviceRoutes';
import { WEB_FIELDS } from '@volant/domain/settings/sections';
import { timeAt } from '../../language/pageTexts.js';
import { type Section, declaredAt } from '../fields.js';
import { fixedPage } from '../settingsPage.js';
import { CopyValue, PairCode } from '../../dialogs/copyValue.js';
import { ModalFrame } from '../../dialogs/modalFrame.js';
import type { Handlers } from '../settingsView.js';
import { showWorking } from '../../shell/working.js';

/** The Devices page: the paired devices, which Settings draws, then remote access. */
function devicesFields(): Section[] {
  return [
    { heading: 'Paired devices', block: 'devices', fields: [] },
    { heading: 'Environments', block: 'links', fields: [] },
    { heading: 'Remote access', fields: [declaredAt(WEB_FIELDS, 'web', 'tailscale'), declaredAt(WEB_FIELDS, 'web', 'autoPair')] },
    { heading: 'Advanced', advanced: true, fields: [declaredAt(WEB_FIELDS, 'web', 'allowedHosts'), declaredAt(WEB_FIELDS, 'web', 'allowedLogins')] },
  ];
}

export const DEVICES = fixedPage('This environment', 'devices', 'Devices', 'The browsers and phones that open this server\'s page, and the other Volant Code servers paired with it, through your tailnet. Changes to the devices and environments apply at once; Remote access waits for Save.', devicesFields);

/** The paired devices as the server last listed them, or null before Devices asked; the pairing link shown, or null; and a refusal. */
export interface RemoteView {
  devices: DeviceView[] | null;
  pairing: Pairing | null;
  busy: boolean;
  error: string | null;
  /** The device whose name field shows, with the name typed; null while none does. */
  naming: { id: string; text: string } | null;
  /** The device that paired while its pairing dialog was open, whose row stands out; null for none. */
  highlight: string | null;
}

export const NO_REMOTE = (): RemoteView => ({ devices: null, pairing: null, busy: false, error: null, naming: null, highlight: null });

/** Why the device in use has its switch off limits. */
const OWN_DEVICE = 'The device you are using cannot turn itself off.';

/** A device's name field: Enter or Save keeps the name typed, Esc or Cancel drops it; empty gives the device its label again. */
function DeviceNameField({ device, text, on }: { device: DeviceView; text: string; on: Handlers }) {
  return (
    <form
      class="device-naming"
      onSubmit={(event) => {
        event.preventDefault();
        on.saveDeviceName();
      }}
    >
      <input
        type="text"
        class="settings-text device-name-input"
        value={text}
        maxLength={DEVICE_NAME_CHARS}
        placeholder={device.label || 'Unknown device'}
        aria-label="Device name"
        onInput={(event) => on.typeDeviceName((event.currentTarget as HTMLInputElement).value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            on.cancelDeviceName();
          }
        }}
      />
      <span class="control-group">
        <button type="submit" class="dialog-button primary">
          Save
        </button>
        <button type="button" class="dialog-button" onClick={on.cancelDeviceName}>
          Cancel
        </button>
      </span>
    </form>
  );
}

/** Why a device turned off here is also turned off where it paired through this environment. */
const RELAYS = 'Turns it off here, and within an hour on the environments it paired with through this one.';

/**
 * A device's On switch: off limits, with why, for the device in use and for a device relayed through another environment, whose Devices list
 * turns it on or off. `relays` while this environment holds a pairing another environment may have relayed this device's sign-in through.
 */
function DeviceSwitch({ device, busy, relays, on }: { device: DeviceView; busy: boolean; relays: boolean; on: Handlers }) {
  const name = deviceName(device);
  const title = device.current ? OWN_DEVICE : device.via !== null ? relayedSwitch(device.via) : `${name} is ${device.enabled ? 'on' : 'off'}${relays ? `. ${RELAYS}` : ''}`;

  return (
    <label class="settings-switch settings-harness-switch" data-tip={title}>
      <input
        type="checkbox"
        role="switch"
        checked={device.enabled}
        disabled={busy || device.current || device.via !== null}
        aria-label={`${name} on`}
        aria-describedby={device.current || device.via !== null ? `device-${device.id}-own` : undefined}
        onChange={(event) => on.enableDevice(device.id, (event.currentTarget as HTMLInputElement).checked)}
      />
      <span class="settings-switch-track" aria-hidden="true"></span>
    </label>
  );
}

/** `text` with the Tailscale approval link at its end, if any, as a link. */
function WithLink({ text }: { text: string }) {
  const at = text.search(/https:\/\/login\.tailscale\.com\/\S+$/);

  return at === -1 ? (
    <>{text}</>
  ) : (
    <>
      {text.slice(0, at)}
      <a href={text.slice(at)} target="_blank" rel="noreferrer">
        {text.slice(at)}
      </a>
    </>
  );
}

/** A QR code of `text` as an SVG of dark modules on a light square with a quiet zone of 4 modules, which phone cameras read in either theme. */
function QrCode({ text }: { text: string }) {
  const qr = qrcode(0, 'M');

  qr.addData(text);
  qr.make();

  const count = qr.getModuleCount();
  const size = count + 8;
  let path = '';

  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) {
        path += `M${col + 4} ${row + 4}h1v1h-1z`;
      }
    }
  }

  return (
    <svg class="pair-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code of the pairing link" shape-rendering="crispEdges">
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

/**
 * Pair a device…'s dialog: a new link's QR code, its address with Copy, its code and how long both work, with New code and Close. It closes by
 * itself once a device pairs.
 */
export function PairDialog({ remote, on }: { remote: RemoteView; on: Handlers }) {
  const pairing = remote.pairing;

  if (pairing === null) {
    return null;
  }

  const minutes = Math.max(0, Math.ceil((pairing.expiresAt - Date.now()) / 60_000));

  return (
    <ModalFrame
      title="Pair a device"
      titleId="settings-pair-title"
      dismiss={on.closePairing}
      escape={on.closePairing}
      backdrop="settings-ask"
      close
      buttons={
        <>
          <button type="button" class="dialog-button emphasis" data-tip="Show a new one-time link and code" disabled={remote.busy} onClick={(event) => showWorking(event.currentTarget, on.pair)}>
            New code
          </button>
          <button type="button" class="dialog-button primary" data-dismiss onClick={on.closePairing}>
            Close
          </button>
        </>
      }
    >
      <div class="pair" data-key="pair">
        <QrCode text={pairing.url} />
        <p class="settings-help">For a browser or phone: scan this with its camera, or open this address on it and type the code below. It needs Tailscale, connected to the same tailnet as this computer.</p>
        <span class="pair-address">
          <CopyValue value={`https://${pairing.host}/`} label="the address" />
        </span>
        <PairCode code={pairing.code} />
        <p class="settings-help">{minutes > 0 ? `It works once, for ${minutes === 1 ? '1 more minute' : `${minutes} more minutes`}.` : 'It has expired. Choose New code.'}</p>
        {remote.error === null ? null : (
          <p class="dialog-error" role="alert">
            {remote.error}
          </p>
        )}
      </div>
    </ModalFrame>
  );
}

/**
 * The Devices page's paired devices: each with its name and Rename, where it signs in from, when it was last used, its On switch and Sign
 * out; then Pair a device…, whose dialog shows a new link's QR code and code, and with `setUp`, while the page does not open on the tailnet, Set up
 * Tailscale.
 */
export function DevicesBlock({ remote, relays = false, setUp = false, on }: { remote: RemoteView; relays?: boolean; setUp?: boolean; on: Handlers }) {
  return (
    <div class="settings-devices" data-key="settings-devices">
      <p class="settings-help">Browsers and phones that open this server's page.</p>
      {remote.devices === null ? (
        <p class="settings-help">Loading…</p>
      ) : remote.devices.length === 0 ? (
        <p class="settings-help">No device is signed in.</p>
      ) : (
        <ul class="device-list">
          {remote.devices.map((one) => (
            <li key={one.id} class={`device${one.enabled ? '' : ' off'}${remote.highlight === one.id ? ' paired' : ''}`} data-key={`device-${one.id}`}>
              <span class="device-text">
                {remote.naming?.id === one.id ? (
                  <DeviceNameField device={one} text={remote.naming.text} on={on} />
                ) : (
                  <span class="device-name">
                    {deviceName(one)}
                    {one.current ? ' (this browser)' : ''}
                  </span>
                )}
                <span class="device-detail">
                  {one.name === null || one.label === '' ? '' : `${one.label} · `}
                  {one.host === null ? 'This computer' : `${one.host} as ${one.login ?? ''}`}
                  {one.via !== null ? ` · via ${one.via}` : one.pageOrigin === null ? '' : ` · for the page at ${one.pageOrigin}`} · {one.enabled ? '' : 'turned off · '}last used {timeAt(one.usedAt, Date.now())}
                </span>
                {/* Why its switch is off limits, which its tooltip shows too, read with the switch. */}
                {one.current || one.via !== null ? (
                  <span class="settings-hidden-text" id={`device-${one.id}-own`}>
                    {one.current ? OWN_DEVICE : relayedSwitch(one.via!)}
                  </span>
                ) : null}
              </span>
              <span class="control-group">
                <DeviceSwitch device={one} busy={remote.busy} relays={relays} on={on} />
                {remote.naming?.id === one.id ? null : (
                  <button type="button" class="dialog-button device-rename" data-tip="Give this device a name" disabled={remote.busy} onClick={() => on.renameDevice(one.id)}>
                    Rename
                  </button>
                )}
                <button type="button" class="dialog-button danger" data-tip="Sign this device out of Volant Code" disabled={remote.busy} onClick={(event) => showWorking(event.currentTarget, () => on.signOut(one.id))}>
                  Sign out
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <span class="control-group">
        <button type="button" class="dialog-button emphasis device-pair" data-tip="Show a one-time link and code to sign in a browser or phone to this server." disabled={remote.busy} onClick={(event) => showWorking(event.currentTarget, on.pair)}>
          Pair a device…
        </button>
        {setUp ? (
          <button type="button" class="dialog-button tailscale-setup" data-tip="Serve this page to your own devices with tailscale serve, and turn on Tailscale below." disabled={remote.busy} onClick={(event) => showWorking(event.currentTarget, on.setUpTailscale)}>
            Set up Tailscale
          </button>
        ) : null}
      </span>
      {remote.error === null || remote.pairing !== null ? null : (
        <p class="settings-error" role="alert">
          <WithLink text={remote.error} />
        </p>
      )}
    </div>
  );
}
