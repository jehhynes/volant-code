import { DEVICE_ENABLE, DEVICE_NAME, DEVICE_REVOKE, DEVICES, PAIR, relayedSwitch, TAILNET_LINK } from '@volant/shared/routes/deviceRoutes';
import type { DeviceView, Pairing } from '@volant/shared/routes/deviceRoutes';
import { PAGE_DEVICES, PAGE_PAIR, PAGE_REVOKE } from '@volant/shared/routes/controlRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import { deviceId } from './pageAccess.js';
import type { PageAccess, RemoteAccess } from './pageAccess.js';

/** Why a pairing link cannot be made with no remote host and login. */
export const REMOTE_OFF = 'Pairing a device needs remote access: turn on Tailscale, or set the allowed hosts and logins, on the Devices page of Settings, and run tailscale serve.';

/** Why there is no link to this computer's page at its tailnet name. */
export const NO_TAILNET_NAME = "This computer has no tailnet name now: check that Tailscale runs here and is on in Settings › Devices.";

/**
 * The first remote host a code can be given for, or why none can: remote access is off (`off`), or this computer's tailnet name does not open
 * its page. A host configured by hand, with no tailnet name, is not checked.
 */
export async function pairingHost(remote: RemoteAccess, unserved: () => Promise<string | null>, off: string): Promise<{ host: string } | { error: string }> {
  const host = remote.logins.length === 0 ? undefined : remote.hosts[0];
  const why = host === undefined || remote.machine !== undefined ? await unserved() : null;

  return why !== null ? { error: why } : host === undefined ? { error: off } : { host };
}

/** What the device routes read and end. */
export interface DeviceRoutesDeps {
  access: PageAccess;
  /** The remote hosts and logins the page is served to; none without it. */
  remote?(): RemoteAccess;
  /** Why this computer's page does not open at its tailnet name now; null when it does. */
  unserved?(): Promise<string | null>;
  /** The sign-in the page key's open stream opened with; null for none. */
  signInOf(key: string): string | null;
  /** Ends the open page streams of one sign-in, by its stored key, or of every sign-in. */
  endSignIn(signIn?: string): void;
  /**
   * The machine name, such as `desktop`, of the paired environment with this ID, whose relay gave a sign-in; null once this environment holds
   * no pairing with it, since nothing checks that device any more and this environment's own Devices list decides it.
   */
  relayedBy?(environment: string): string | null;
}

/**
 * The page's and `server.js web`'s routes that pair a device, list the signed-in devices and sign them out, and the page's that name a device and
 * turn it off or on; signing a device out or turning it off ends its open pages.
 */
export function deviceRoutes({ access, remote, unserved = async () => null, signInOf, endSignIn, relayedBy = (environment) => environment }: DeviceRoutesDeps): RouteHandler[] {
  /** A pairing link for the first remote host, or why not while remote access is off or Tailscale does not serve the page. */
  const pairing = async (): Promise<RouteReply<Pairing>> => {
    const found = await pairingHost(remote?.() ?? { hosts: [], logins: [] }, unserved, REMOTE_OFF);

    return 'error' in found ? { status: 409, body: found } : { status: 200, body: access.pair(found.host) };
  };
  /** The remembered sign-ins, with `current` on the caller's own, by its stored key, or on none for null. */
  const devices = (current: string | null): RouteReply<{ devices: DeviceView[] }> => ({
    status: 200,
    body: { devices: access.devices().map(({ via, ...one }) => ({ ...one, via: via === null ? null : relayedBy(via.environment), current: current !== null && deviceId(current) === one.id })) },
  });
  /** Signs one device out by its ID and ends its open pages. */
  const revokeDevice = (id: string): RouteReply<{ revoked: number }> => {
    const hash = access.revoke(id);

    if (hash === null) {
      return { status: 404, body: { error: `No device has the ID ${id}.` } };
    }

    endSignIn(hash);
    return { status: 200, body: { revoked: 1 } };
  };

  const missing = (id: string): RouteReply<never> => ({ status: 404, body: { error: `No device has the ID ${id}.` } });

  return [
    handleRoute(PAIR, async () => pairing()),
    handleRoute(TAILNET_LINK, async () => {
      const allowed = remote?.() ?? { hosts: [], logins: [] };
      const host = allowed.machine?.host;

      const why = await unserved();

      return why !== null || host === undefined || allowed.logins.length === 0 ? { status: 409, body: { error: why ?? NO_TAILNET_NAME } } : { status: 200, body: { url: access.handoff(host) } };
    }),
    handleRoute(DEVICES, async (_input, { key }) => devices(signInOf(key))),
    handleRoute(DEVICE_REVOKE, async ({ id }) => revokeDevice(id)),
    handleRoute(DEVICE_NAME, async ({ id, name }) => {
      const hash = access.find(id);

      return hash === null ? missing(id) : { status: 200, body: { name: access.name(hash, name) } };
    }),
    handleRoute(DEVICE_ENABLE, async ({ id, enabled }, { key }) => {
      const hash = access.find(id);

      if (hash === null) {
        return missing(id);
      }

      const via = access.devices().find((one) => one.id === deviceId(hash))?.via ?? null;
      const relayed = via === null ? null : relayedBy(via.environment);

      // A relayed device follows the Devices list of the paired environment that relayed it.
      if (relayed !== null) {
        return { status: 409, body: { error: relayedSwitch(relayed) } };
      }

      if (!enabled && hash === signInOf(key)) {
        return { status: 409, body: { error: 'The device you are using cannot turn itself off. Turn it off from another device.' } };
      }

      access.enable(hash, enabled);

      if (!enabled) {
        endSignIn(hash);
      }

      return { status: 200, body: { enabled } };
    }),
    // Signs every browser out of the web page and ends the open pages' streams; with `id`, that device only.
    handleRoute(PAGE_REVOKE, async ({ id }) => {
      if (id !== undefined) {
        return revokeDevice(id);
      }

      const revoked = access.revokeAll();

      endSignIn();
      return { status: 200, body: { revoked } };
    }),
    handleRoute(PAGE_PAIR, async () => pairing()),
    handleRoute(PAGE_DEVICES, async () => devices(null)),
  ];
}
