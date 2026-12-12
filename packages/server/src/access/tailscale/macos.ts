import type { TailscaleCli } from './cli.js';

/**
 * The CLI inside the Tailscale app, which acts as the CLI only when told to, since a server started by launchd has no terminal it could tell
 * from.
 */
export const macTailscale: TailscaleCli = { installed: { file: '/Applications/Tailscale.app/Contents/MacOS/Tailscale', env: { TAILSCALE_BE_CLI: '1' } } };
