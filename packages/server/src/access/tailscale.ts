import { REMOTE_HOST } from '@volant/domain/settings/settings';
import type { Exec, ExecResult } from '@volant/domain/contract/harness';
import type { TailscaleCli } from './tailscale/cli.js';
import { linuxTailscale } from './tailscale/linux.js';
import { macTailscale } from './tailscale/macos.js';
import { windowsTailscale } from './tailscale/windows.js';

/** This platform's Tailscale CLI: Windows' and macOS's install places, and on Linux PATH alone. */
export function tailscaleCli(platform: NodeJS.Platform = process.platform): TailscaleCli {
  return platform === 'win32' ? windowsTailscale : platform === 'darwin' ? macTailscale : linuxTailscale;
}

/** Runs the Tailscale CLI: `tailscale` on PATH, else the installed one; `shell` is how the operator types the one that ran. */
export async function runTailscale(exec: Exec, { installed }: TailscaleCli, args: string[]): Promise<ExecResult & { shell: string }> {
  const result = await exec('tailscale', args, { timeoutMs: 10_000 });

  if (!result.missing || installed === null) {
    return { ...result, shell: 'tailscale' };
  }

  return { ...(await exec(installed.file, args, { timeoutMs: 10_000, ...(installed.env === undefined ? {} : { env: installed.env }) })), shell: installed.shell };
}

/**
 * Why `https://<host>` does not open the page, with the command that makes it, from `tailscale serve status --json`: nothing is served at the
 * root or `/page` of the host's port 443; `port` gives the web UI's, null while it is not on the one configured. Null when something is, whatever it is, as a proxy of the operator's own may stand in front of the page, and
 * when Tailscale does not say.
 */
export async function tailscaleUnserved(exec: Exec, cli: TailscaleCli, host: string, port: () => Promise<number | null>): Promise<string | null> {
  const served = await tailscaleHandlers(exec, cli, host);

  if (served === null || served.handlers.length > 0) {
    return null;
  }

  const why = `Tailscale does not serve this computer's page yet, so https://${host} does not open.`;
  const on = await port();

  // Another program may hold the configured port, which the command would open to the tailnet.
  return on === null ? `${why} ${PORT_TAKEN}` : `${why} Choose Set up Tailscale in Settings › Devices, or run this in a terminal on this computer, then try again: ${served.shell} serve --bg ${String(on)}`;
}

/** What to do while the web UI is not on its configured port. */
export const PORT_TAKEN = "First free the web UI's port, or set another web.port in settings.json, and restart the server: the web UI is not on it.";

/** What Tailscale serves at the root or `/page` of the host's port 443, and how the operator types its CLI; null when Tailscale does not say. */
export async function tailscaleHandlers(exec: Exec, cli: TailscaleCli, host: string): Promise<{ handlers: Array<{ Proxy?: unknown }>; shell: string } | null> {
  const result = await runTailscale(exec, cli, ['serve', 'status', '--json']);

  if (result.missing || result.code !== 0) {
    return null;
  }

  try {
    type Served = { Web?: Record<string, { Handlers?: Record<string, { Proxy?: unknown }> }> };
    const status = JSON.parse(result.stdout) as (Served & { Foreground?: Record<string, Served> }) | null;
    // `tailscale serve` without --bg lists what it serves under Foreground, by its session.
    const handlers = [status, ...Object.values(status?.Foreground ?? {})].flatMap((one) => ['/', '/page', '/page/'].flatMap((path) => one?.Web?.[`${host}:443`]?.Handlers?.[path] ?? []));

    return { handlers, shell: result.shell };
  } catch {
    return null;
  }
}

/**
 * This machine's Tailscale name and its owner's login from `tailscale status --json`: `Self.DNSName` without its
 * final dot, and the `LoginName` of `Self.UserID` in `User`, both lowercased, and its Tailscale addresses (`Self.TailscaleIPs`); or why not.
 */
export async function tailscaleIdentity(exec: Exec, cli: TailscaleCli): Promise<{ host: string; login: string; addresses: string[] } | { error: string }> {
  const result = await runTailscale(exec, cli, ['status', '--json']);

  if (result.missing) {
    return { error: 'the tailscale command was not found; install it from https://tailscale.com/download' };
  }

  if (result.code !== 0) {
    return { error: `tailscale status failed: ${(result.stderr || result.stdout).trim() || `exit ${String(result.code)}`}` };
  }

  try {
    const status = JSON.parse(result.stdout) as { BackendState?: unknown; Self?: { DNSName?: unknown; UserID?: unknown; TailscaleIPs?: unknown }; User?: Record<string, { LoginName?: unknown }> };
    const host = typeof status.Self?.DNSName === 'string' ? status.Self.DNSName.replace(/\.$/, '').toLowerCase() : '';
    const userId = status.Self?.UserID;
    // A user ID can be larger than a JavaScript number holds exactly, so the owner is the one user whose key reads as the same number, and none
    // when two do.
    const owners = typeof userId === 'number' ? Object.entries(status.User ?? {}).filter(([key]) => /^\d+$/.test(key) && Number(key) === userId) : [];
    const login = owners.length === 1 ? owners[0]![1].LoginName : undefined;

    if (status.BackendState !== 'Running') {
      return { error: `Tailscale is not running (${String(status.BackendState)}); start it and sign in` };
    }

    if (!REMOTE_HOST.test(host)) {
      return { error: `Tailscale gave no machine name (${host || 'none'}); turn on MagicDNS` };
    }

    if (typeof login !== 'string' || !/^[^\s,;]+$/.test(login)) {
      return { error: "Tailscale named no login for this machine's owner" };
    }

    const addresses = Array.isArray(status.Self?.TailscaleIPs) ? status.Self.TailscaleIPs.filter((one): one is string => typeof one === 'string') : [];

    return { host, login: login.toLowerCase(), addresses };
  } catch {
    return { error: 'tailscale status did not answer JSON' };
  }
}
