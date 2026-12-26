/** How the server reaches this computer's Tailscale CLI: `tailscale` on PATH, then `installed` when that is missing. */
export interface TailscaleCli {
  /** `shell` is how the operator types it in a terminal. */
  installed: { file: string; env?: Record<string, string>; shell: string } | null;
}
