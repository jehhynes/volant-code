import type { TailscaleCli } from './cli.js';

/** The CLI in Tailscale's usual install folder, which its installer puts on PATH for terminals opened after it. */
export const windowsTailscale: TailscaleCli = { installed: { file: 'C:\\Program Files\\Tailscale\\tailscale.exe', shell: 'tailscale' } };
