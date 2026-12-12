/** How the server reaches this computer's Tailscale CLI: `tailscale` on PATH, then `installed` when that is missing. */
export interface TailscaleCli {
  installed: { file: string; env?: Record<string, string> } | null;
}
