import { REMOTE_HOST } from '@volant/domain/settings/settings';
import type { Exec } from '@volant/domain/contract/provider';
import type { TailscaleCli } from './tailscale/cli.js';
import { linuxTailscale } from './tailscale/linux.js';
import { macTailscale } from './tailscale/macos.js';
import { windowsTailscale } from './tailscale/windows.js';

/** This platform's Tailscale CLI: Windows' and macOS's install places, and on Linux PATH alone. */
export function tailscaleCli(platform: NodeJS.Platform = process.platform): TailscaleCli {
  return platform === 'win32' ? windowsTailscale : platform === 'darwin' ? macTailscale : linuxTailscale;
}

/**
 * This machine's Tailscale name and its owner's login from `tailscale status --json`: `Self.DNSName` without its
 * final dot, and the `LoginName` of `Self.UserID` in `User`, both lowercased, and its Tailscale addresses (`Self.TailscaleIPs`); or why not.
 */
export async function tailscaleIdentity(exec: Exec, cli: TailscaleCli): Promise<{ host: string; login: string; addresses: string[] } | { error: string }> {
  let result = await exec('tailscale', ['status', '--json'], { timeoutMs: 10_000 });
  const installed = cli.installed;

  if (result.missing && installed !== null) {
    result = await exec(installed.file, ['status', '--json'], { timeoutMs: 10_000, ...(installed.env === undefined ? {} : { env: installed.env }) });
  }

  if (result.missing) {
    return { error: 'the tailscale command was not found' };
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
      return { error: `Tailscale is not running (${String(status.BackendState)})` };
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
