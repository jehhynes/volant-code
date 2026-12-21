// The page's routes for paired devices: a pairing link, the signed-in devices, naming one, turning one off or on and signing one out. Each is
// local-only, so a paired device cannot pair others or sign this computer out.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { arrayOf, booleanSchema, expecting, nullOr, numberSchema, objectOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

/** A pairing link for a device on a remote host: its URL, its code, the host and when both stop working. */
export interface Pairing {
  url: string;
  code: string;
  host: string;
  expiresAt: number;
}

/** Most characters in a device's name. */
export const DEVICE_NAME_CHARS = 60;

/** Why a device turned off in Devices may not use the page. */
export const DEVICE_OFF = 'This device is turned off in Settings › Devices on the computer that runs Volant Code.';

/** Why a relayed device's On switch is read-only here: `machine` is the environment whose relay gave its sign-in. */
export const relayedSwitch = (machine: string): string => `Turned on or off in ${machine}'s Devices list, checked every hour.`;

/** A device's name as lists show it: the operator's, else its label, else Unknown device. */
export function deviceName(device: { name: string | null; label: string }): string {
  return device.name ?? (device.label === '' ? 'Unknown device' : device.label);
}

/**
 * A remembered sign-in: its ID, the first 8 characters of its hash, its device, the remote host and login it came through, the name the operator
 * gave it, whether it may use the page, and `current` for the caller's own.
 */
export interface DeviceView {
  id: string;
  /** The name its browser's user agent gives it, such as "Android · Chrome"; empty when it gave none. */
  label: string;
  /** The operator's name for it; null shows `label`. */
  name: string | null;
  /** False once Devices turned it off: it keeps its sign-in but may not use the page. */
  enabled: boolean;
  host: string | null;
  login: string | null;
  /** The origin of another environment's page this sign-in serves; null for this environment's own page. */
  pageOrigin: string | null;
  /**
   * The machine name of the environment whose relay gave this sign-in, such as `desktop`, whose Devices list turns it on or off; null for a
   * device paired by hand.
   */
  via: string | null;
  createdAt: number;
  usedAt: number;
  current: boolean;
}

/** A route that takes nothing but the page key. */
const nothing: Schema<Record<string, never>> = { parse: () => ({ value: {} }) };

/** A new pairing link and code for the first remote host, good for a few minutes; 409 while remote access is off. */
export const PAIR: Route<Record<string, never>, Pairing> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-pair`,
  input: nothing,
  response: objectOf<Pairing>({ url: stringSchema, code: stringSchema, host: stringSchema, expiresAt: numberSchema }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** A one-time link to this computer's page at its tailnet name, which signs this browser in there or keeps its sign-in; 409 while Tailscale names no host. */
export const TAILNET_LINK: Route<Record<string, never>, { url: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-tailnet-link`,
  input: nothing,
  response: objectOf<{ url: string }>({ url: stringSchema }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The remembered sign-ins, the one used last first. */
export const DEVICES: Route<Record<string, never>, { devices: DeviceView[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-devices`,
  input: nothing,
  response: objectOf<{ devices: DeviceView[] }>({
    devices: arrayOf(
      objectOf<DeviceView>({ id: stringSchema, label: stringSchema, name: nullOr(stringSchema), enabled: booleanSchema, host: nullOr(stringSchema), login: nullOr(stringSchema), pageOrigin: nullOr(stringSchema), via: nullOr(stringSchema), createdAt: numberSchema, usedAt: numberSchema, current: booleanSchema }),
    ),
  }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

const deviceIdSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[0-9a-f]{8}$/i.test(value) ? { value } : { error: 'Expected a device ID.' }) };

/** Signs one device out by its ID and ends its open pages; 404 for an ID no single sign-in has. */
export const DEVICE_REVOKE: Route<{ id: string }, { revoked: number }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-device-revoke`,
  input: expecting('Expected {pageKey, id}, a device ID of 8 hex characters.', objectOf<{ id: string }>({ id: deviceIdSchema })),
  response: objectOf<{ revoked: number }>({ revoked: numberSchema }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** A device's name as typed, trimmed: at most `DEVICE_NAME_CHARS` characters, and empty for its label again. */
const deviceNameSchema: Schema<string> = {
  parse: (value) => (typeof value === 'string' && [...value.trim()].length <= DEVICE_NAME_CHARS ? { value: value.trim() } : { error: `Expected a name of at most ${DEVICE_NAME_CHARS} characters.` }),
};

/** Names one device by its ID, or with an empty name gives it its label again; answers the name kept; 404 for an ID no single sign-in has. */
export const DEVICE_NAME: Route<{ id: string; name: string }, { name: string | null }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-device-name`,
  input: expecting(`Expected {pageKey, id, name}, a device ID of 8 hex characters and a name of at most ${DEVICE_NAME_CHARS} characters.`, objectOf<{ id: string; name: string }>({ id: deviceIdSchema, name: deviceNameSchema })),
  response: objectOf<{ name: string | null }>({ name: nullOr(stringSchema) }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/**
 * Turns one device on or off by its ID; one turned off keeps its sign-in, its open pages end and its requests are refused until it is turned on.
 * 404 for an ID no single sign-in has; 409 for turning off the caller's own device.
 */
export const DEVICE_ENABLE: Route<{ id: string; enabled: boolean }, { enabled: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-device-enable`,
  input: expecting('Expected {pageKey, id, enabled}, a device ID of 8 hex characters and true or false.', objectOf<{ id: string; enabled: boolean }>({ id: deviceIdSchema, enabled: booleanSchema })),
  response: objectOf<{ enabled: boolean }>({ enabled: booleanSchema }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};
