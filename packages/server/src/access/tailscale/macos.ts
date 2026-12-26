import type { TailscaleCli } from './cli.js';

const APP = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

/**
 * The CLI inside the Tailscale app, which acts as the CLI only when told to, since a server started by launchd has no terminal it could tell
 * from.
 */
export const macTailscale: TailscaleCli = { installed: { file: APP, env: { TAILSCALE_BE_CLI: '1' }, shell: `TAILSCALE_BE_CLI=1 ${APP}` } };
