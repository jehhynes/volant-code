import type { Exec } from '@volant/domain/contract/harness';
import { CONTROL_TAILSCALE, SET_UP_TAILSCALE } from '@volant/shared/routes/tailscaleRoutes';
import type { TailscaleReady } from '@volant/shared/routes/tailscaleRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import { PORT_TAKEN, runTailscale, tailscaleHandlers, tailscaleIdentity } from './tailscale.js';
import type { TailscaleCli } from './tailscale/cli.js';

export interface TailscaleSetupDeps {
  exec: Exec;
  cli: TailscaleCli;
  /** The web UI's port; null while it is not on the one configured. */
  port(): Promise<number | null>;
  /** Turns web.tailscale on in settings.json and lets the devices in; why not, or null. */
  turnOn(): Promise<string | null>;
}

/**
 * Opens this computer's page to its tailnet: serves it with `tailscale serve`, unless it is served already, then turns web.tailscale on. It never
 * replaces something else served at the page's address, and changes no setting when Tailscale refuses.
 */
export async function setUpTailscale({ exec, cli, port, turnOn }: TailscaleSetupDeps): Promise<TailscaleReady | { error: string }> {
  const identity = await tailscaleIdentity(exec, cli);

  if ('error' in identity) {
    return { error: `Tailscale is not ready: ${identity.error}.` };
  }

  const on = await port();

  if (on === null) {
    return { error: PORT_TAKEN };
  }

  const address = `https://${identity.host}`;
  const served = await tailscaleHandlers(exec, cli, identity.host);

  if (served === null) {
    return { error: 'Tailscale did not say what it serves, so nothing was changed: tailscale serve status failed.' };
  }

  const ours = new RegExp(`^http://(127\\.0\\.0\\.1|localhost):${String(on)}(/|$)`);

  if (served.handlers.length === 0) {
    const refused = await serve(exec, cli, on);

    if (refused !== null) {
      return { error: refused };
    }
  } else if (!served.handlers.every(({ Proxy }) => typeof Proxy === 'string' && ours.test(Proxy))) {
    return { error: `Tailscale already serves something else at ${address}, so nothing was changed. If that is your own proxy to this page, turn on Tailscale in Settings › Devices instead.` };
  }

  const refused = await turnOn();

  return refused === null ? { address } : { error: refused };
}

/** Runs `tailscale serve --bg <port>`; why it did not serve, with what the operator does about it, or null. */
async function serve(exec: Exec, cli: TailscaleCli, port: number): Promise<string | null> {
  const result = await runTailscale(exec, cli, ['serve', '--bg', String(port)]);

  if (result.code === 0 && !result.timedOut) {
    return null;
  }

  const said = `${result.stderr}\n${result.stdout}`.trim();
  // On a tailnet without Serve or HTTPS, the CLI prints this link and waits for the approval.
  const approval = /https:\/\/login\.tailscale\.com\/\S+/.exec(said)?.[0];

  if (approval !== undefined) {
    return `Your tailnet has to allow Tailscale Serve first. Open this link, approve it, then try again: ${approval}`;
  }

  if (/access denied/i.test(said)) {
    return `Tailscale lets only an administrator change what it serves. On Linux, run this once in a terminal, then try again: sudo tailscale set --operator=$USER`;
  }

  return `tailscale serve ${result.timedOut ? 'did not finish' : 'failed'}: ${said || `exit ${String(result.code)}`}`;
}

/** The setup, for Settings › Devices and for `server.js setup`. */
export function tailscaleRoutes(deps: TailscaleSetupDeps): RouteHandler[] {
  const answer = async (): Promise<RouteReply<TailscaleReady>> => {
    const done = await setUpTailscale(deps);

    return 'error' in done ? { status: 409, body: done } : { status: 200, body: done };
  };

  return [handleRoute(SET_UP_TAILSCALE, answer), handleRoute(CONTROL_TAILSCALE, answer)];
}
