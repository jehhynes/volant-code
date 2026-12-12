import type { IncomingHttpHeaders } from 'node:http';
import type { Exec } from '@volant/domain/contract/harness';
import { REMOTE_HOST } from '@volant/domain/settings/settings';
import type { LinkCallerIdentity } from './linkAccess.js';
import type { RemoteAccess } from './pageAccess.js';
import type { TailscaleCli } from './tailscale/cli.js';

/** The machine at a Tailscale address, as `tailscale whois` names it: its name, its tags, and its owner's login, null for a tagged machine. */
export interface WhoIs {
  machine: string;
  tagged: boolean;
  login: string | null;
}

/** Reads who is at a Tailscale address; null when Tailscale cannot say. */
export type WhoIsReader = (address: string) => Promise<WhoIs | null>;

/** How long a whois answer is kept per address. */
export const WHOIS_KEPT_MS = 60_000;

/**
 * Who is at `address`, from `tailscale whois --json`: `Node.Name` without its final dot, whether `Node.Tags` lists any, and for an untagged
 * machine `UserProfile.LoginName`, lowercased; null when the command fails or names no machine.
 */
export async function tailscaleWhois(exec: Exec, cli: TailscaleCli, address: string): Promise<WhoIs | null> {
  if (!/^[0-9a-f.:]+$/i.test(address)) {
    return null;
  }

  let result = await exec('tailscale', ['whois', '--json', address], { timeoutMs: 10_000 });

  if (result.missing && cli.installed !== null) {
    result = await exec(cli.installed.file, ['whois', '--json', address], { timeoutMs: 10_000, ...(cli.installed.env === undefined ? {} : { env: cli.installed.env }) });
  }

  if (result.missing || result.code !== 0) {
    return null;
  }

  try {
    const found = JSON.parse(result.stdout) as { Node?: { Name?: unknown; Tags?: unknown }; UserProfile?: { LoginName?: unknown } };
    const machine = typeof found.Node?.Name === 'string' ? found.Node.Name.replace(/\.$/, '').toLowerCase() : '';
    const tagged = Array.isArray(found.Node?.Tags) && found.Node.Tags.length > 0;
    const login = typeof found.UserProfile?.LoginName === 'string' ? found.UserProfile.LoginName.toLowerCase() : null;

    return REMOTE_HOST.test(machine) ? { machine, tagged, login: tagged ? null : login } : null;
  } catch {
    return null;
  }
}

/** Keeps each address's whois answer for `WHOIS_KEPT_MS`, so each link call does not run the Tailscale CLI. */
export function keptWhois(read: WhoIsReader, now: () => number = Date.now): WhoIsReader {
  const kept = new Map<string, { at: number; found: Promise<WhoIs | null> }>();

  return (address) => {
    const entry = kept.get(address);

    if (entry !== undefined && now() - entry.at < WHOIS_KEPT_MS) {
      return entry.found;
    }

    const found = read(address);

    kept.set(address, { at: now(), found });
    // A failed read is asked again next time.
    void found.then((answer) => {
      if (answer === null && kept.get(address)?.found === found) {
        kept.delete(address);
      }
    });
    return found;
  };
}

/** Whether a socket's peer address is this computer's loopback. */
function loopbackPeer(address: string | undefined): boolean {
  return address !== undefined && (/^127\./.test(address) || address === '::1' || /^::ffff:127\./.test(address));
}

/**
 * Who calls a link route, or why it is refused. A call must come through `tailscale serve` on this computer: an allowed host over HTTPS, not
 * Funnel, from one Tailscale address that is not this machine's own. `tailscale whois` on that address names the calling machine; an untagged
 * machine must also carry an allowed `Tailscale-User-Login` that is the one whois names, and a tagged machine, which carries none, is known by
 * its machine name (docs/multi-environment.md § Loading another environment's content).
 */
export async function linkCaller(headers: IncomingHttpHeaders, peer: string | undefined, remote: RemoteAccess, whois: WhoIsReader): Promise<LinkCallerIdentity | { refused: string }> {
  const host = (headers.host ?? '').toLowerCase().replace(/:443$/, '');
  const forwarded = headers['x-forwarded-for'];
  const login = headers['tailscale-user-login'];

  if (!loopbackPeer(peer) || typeof forwarded !== 'string') {
    return { refused: 'Another environment calls this one only through tailscale serve.' };
  }

  if (!remote.hosts.includes(host)) {
    return { refused: 'This environment is not served as this name. Turn on Tailscale or set Allowed hosts in Settings › Devices.' };
  }

  if (headers['x-forwarded-proto'] !== 'https' || (headers['x-forwarded-host'] !== undefined && headers['x-forwarded-host'] !== headers.host)) {
    return { refused: 'Another environment calls this one only over HTTPS through tailscale serve.' };
  }

  if (headers['tailscale-funnel-request'] !== undefined) {
    return { refused: 'This environment is not reached through Tailscale Funnel.' };
  }

  const address = forwarded.trim();

  if (forwarded.includes(',') || (remote.machine?.addresses ?? []).includes(address)) {
    return { refused: 'Another environment must call from its own computer.' };
  }

  const found = await whois(address);

  if (found === null) {
    return { refused: 'Tailscale did not name the calling machine.' };
  }

  if (found.tagged) {
    return login === undefined ? { host, machine: found.machine, login: null } : { refused: 'A tagged machine carries no Tailscale login.' };
  }

  const given = typeof login === 'string' ? login.toLowerCase() : null;

  if (given === null || given !== found.login || !remote.logins.includes(given)) {
    return { refused: 'This Tailscale login may not call this environment. Set Allowed logins in Settings › Devices.' };
  }

  return { host, machine: found.machine, login: given };
}
