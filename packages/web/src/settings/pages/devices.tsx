import qrcode from 'qrcode-generator';
import { DEVICE_NAME_CHARS, deviceName } from '@volant/shared/routes/deviceRoutes';
import type { DeviceView, Pairing } from '@volant/shared/routes/deviceRoutes';
import { WEB_FIELDS } from '@volant/domain/settings/sections';
import { timeAt, t } from '../../language/pageTexts.js';
import { type Section, declaredAt } from '../fields.js';
import { fixedPage } from '../settingsPage.js';
import { CopyValue, PairCode } from '../../dialogs/copyValue.js';
import { ModalFrame } from '../../dialogs/modalFrame.js';
import type { Handlers } from '../settingsView.js';
import { showWorking } from '../../shell/working.js';

/** The Devices page: the paired devices, which Settings draws, then remote access. */
function devicesFields(): Section[] {
  return [
    { heading: t('settings.pairedDevices.label'), block: 'devices', fields: [] },
    { heading: t('settings.environments.label'), block: 'links', fields: [] },
    { heading: t('settings.remoteAccess.label'), fields: [declaredAt(WEB_FIELDS, 'web', 'tailscale'), declaredAt(WEB_FIELDS, 'web', 'autoPair')] },
    { heading: t('settings.advanced.page.label'), advanced: true, fields: [declaredAt(WEB_FIELDS, 'web', 'allowedHosts'), declaredAt(WEB_FIELDS, 'web', 'allowedLogins')] },
  ];
}

export const DEVICES = fixedPage('environment', 'devices', 'settings.devices.page.label', 'settings.devices.page.help', devicesFields);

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
        placeholder={device.label || t('settings.device.unnamed.label')}
        aria-label={t('settings.device.name.label')}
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
          {t('common.save.label')}
        </button>
        <button type="button" class="dialog-button" onClick={on.cancelDeviceName}>
          {t('common.cancel.label')}
        </button>
      </span>
    </form>
  );
}

/**
 * A device's On switch: off limits, with why, for the device in use and for a device relayed through another environment, whose Devices list
 * turns it on or off. `relays` while this environment holds a pairing another environment may have relayed this device's sign-in through.
 */
function DeviceSwitch({ device, busy, relays, on }: { device: DeviceView; busy: boolean; relays: boolean; on: Handlers }) {
  const name = deviceName(device, t('settings.device.unnamed.label'));
  const title = device.current ? t('settings.device.own.note') : device.via !== null ? t('settings.device.relayed.note', { machine: device.via }) : [device.enabled ? t('settings.device.isOn.tip', { name }) : t('settings.device.isOff.tip', { name }), ...(relays ? [t('settings.device.relays.note')] : [])].join('. ');

  return (
    <label class="settings-switch settings-harness-switch" data-tip={title}>
      <input
        type="checkbox"
        role="switch"
        checked={device.enabled}
        disabled={busy || device.current || device.via !== null}
        aria-label={t('settings.device.on.label', { name })}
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
    <svg class="pair-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={t('settings.pairing.qr.label')} shape-rendering="crispEdges">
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
      title={t('settings.pairing.label')}
      titleId="settings-pair-title"
      dismiss={on.closePairing}
      escape={on.closePairing}
      backdrop="settings-ask"
      close
      buttons={
        <>
          <button type="button" class="dialog-button emphasis" data-tip={t('settings.pairing.newCode.tip')} disabled={remote.busy} onClick={(event) => showWorking(event.currentTarget, on.pair)}>
            {t('settings.pairing.newCode.label')}
          </button>
          <button type="button" class="dialog-button primary" data-dismiss onClick={on.closePairing}>
            {t('common.close.label')}
          </button>
        </>
      }
    >
      <div class="pair" data-key="pair">
        <QrCode text={pairing.url} />
        <p class="settings-help">{t('settings.pairing.help')}</p>
        <span class="pair-address">
          <CopyValue value={`https://${pairing.host}/`} label={t('settings.address.label')} />
        </span>
        <PairCode code={pairing.code} />
        <p class="settings-help">{minutes > 0 ? t('settings.pairing.minutesLeft.status', { count: minutes }) : t('settings.pairing.expired.status')}</p>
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
      <p class="settings-help">{t('settings.pairedDevices.help')}</p>
      {remote.devices === null ? (
        <p class="settings-help">{t('common.loading.status')}</p>
      ) : remote.devices.length === 0 ? (
        <p class="settings-help">{t('settings.pairedDevices.none.empty')}</p>
      ) : (
        <ul class="device-list">
          {remote.devices.map((one) => (
            <li key={one.id} class={`device${one.enabled ? '' : ' off'}${remote.highlight === one.id ? ' paired' : ''}`} data-key={`device-${one.id}`}>
              <span class="device-text">
                {remote.naming?.id === one.id ? (
                  <DeviceNameField device={one} text={remote.naming.text} on={on} />
                ) : (
                  <span class="device-name">
                    {deviceName(one, t('settings.device.unnamed.label'))}
                    {one.current ? ` ${t('settings.device.thisBrowser.label')}` : ''}
                  </span>
                )}
                <span class="device-detail">
                  {one.name === null || one.label === '' ? '' : `${one.label} · `}
                  {one.host === null ? t('settings.device.thisComputer.label') : t('settings.device.hostAs.label', { host: one.host, login: one.login ?? '' })}
                  {one.via !== null ? ` · ${t('settings.device.via.label', { machine: one.via })}` : one.pageOrigin === null ? '' : ` · ${t('settings.device.forPage.label', { page: one.pageOrigin })}`} · {one.enabled ? '' : `${t('settings.device.turnedOff.status')} · `}{t('settings.device.lastUsed.status', { time: timeAt(one.usedAt, Date.now()) })}
                </span>
                {/* Why its switch is off limits, which its tooltip shows too, read with the switch. */}
                {one.current || one.via !== null ? (
                  <span class="settings-hidden-text" id={`device-${one.id}-own`}>
                    {one.current ? t('settings.device.own.note') : t('settings.device.relayed.note', { machine: one.via! })}
                  </span>
                ) : null}
              </span>
              <span class="control-group">
                <DeviceSwitch device={one} busy={remote.busy} relays={relays} on={on} />
                {remote.naming?.id === one.id ? null : (
                  <button type="button" class="dialog-button device-rename" data-tip={t('settings.device.rename.tip')} disabled={remote.busy} onClick={() => on.renameDevice(one.id)}>
                    {t('common.rename.label')}
                  </button>
                )}
                <button type="button" class="dialog-button danger" data-tip={t('settings.device.signOut.tip')} disabled={remote.busy} onClick={(event) => showWorking(event.currentTarget, () => on.signOut(one.id))}>
                  {t('settings.signOut.label')}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <span class="control-group">
        <button type="button" class="dialog-button emphasis device-pair" data-tip={t('settings.pairDevice.tip')} disabled={remote.busy} onClick={(event) => showWorking(event.currentTarget, on.pair)}>
          {t('settings.pairDevice.label')}
        </button>
        {setUp ? (
          <button type="button" class="dialog-button tailscale-setup" data-tip={t('settings.setUpTailscale.tip')} disabled={remote.busy} onClick={(event) => showWorking(event.currentTarget, on.setUpTailscale)}>
            {t('settings.setUpTailscale.label')}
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
