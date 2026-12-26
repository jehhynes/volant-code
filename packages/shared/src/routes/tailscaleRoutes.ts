// Opening this computer's page to its tailnet, from Settings › Devices and from `server.js setup`.
import { PAGE_COMMAND_PATH } from './route.js';
import type { ControlRoute, Route } from './route.js';
import { objectOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

/** The page's address on the tailnet, `https://<machine name>`. */
export interface TailscaleReady {
  address: string;
}

/** How long a caller waits: several Tailscale commands of up to 10 seconds each, one of which waits for the operator's approval. */
export const TAILSCALE_SETUP_MS = 60_000;

const nothing: Schema<Record<string, never>> = { parse: () => ({ value: {} }) };
const response = objectOf<TailscaleReady>({ address: stringSchema });

/** Serves the page with `tailscale serve` and turns web.tailscale on; 409 with why not. */
export const SET_UP_TAILSCALE: Route<Record<string, never>, TailscaleReady> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-tailscale-setup`,
  input: nothing,
  response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: TAILSCALE_SETUP_MS,
};

/** `server.js setup`'s, with the token. */
export const CONTROL_TAILSCALE: ControlRoute<Record<string, never>, TailscaleReady, 'POST'> = {
  method: 'POST',
  path: '/page/tailscale-setup',
  input: nothing,
  response,
  access: { localOnly: true, control: 'token', scope: 'none' },
};
