import type { TailscaleCli } from './cli.js';

/** Linux packages put `tailscale` on PATH. */
export const linuxTailscale: TailscaleCli = { installed: null };
