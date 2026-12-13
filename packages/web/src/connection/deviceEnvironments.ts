// The environments this device added to its page, kept in its own storage by address with the ID each answered when paired: no server holds
// the list (docs/multi-environment.md § The page and its environments).
import { PAGE_PAIR_PAGE, PROTOCOL, protocolFit } from '@volant/shared/routes/pageRoutes';
import { otherEnvironment } from './environment.js';
import type { Environment } from './environment.js';
import { timedFetch } from './request.js';
import type { RequestDeps } from './request.js';

/** The device storage key of the environments added. */
export const ENVIRONMENTS_KEY = 'volant.environments';

interface Kept {
  address: string;
  id: string;
}

/** The part of the device's storage this reads and writes. */
export interface EnvironmentStorage {
  read(key: string): string | null;
  write(key: string, value: string): void;
}

/** The environments the device added, each at its address with the ID it paired with; none for storage that holds none or another form. */
export function keptEnvironments(storage: EnvironmentStorage): Environment[] {
  try {
    const kept = JSON.parse(storage.read(ENVIRONMENTS_KEY) ?? '[]') as unknown;

    return Array.isArray(kept) ? kept.flatMap((one: Partial<Kept>) => (typeof one?.address === 'string' && typeof one.id === 'string' && environmentAddress(one.address) === one.address ? [otherEnvironment(one.address, one.id)] : [])) : [];
  } catch {
    return [];
  }
}

/** Keeps the environments the device added. */
export function keepEnvironments(storage: EnvironmentStorage, environments: readonly Environment[]): void {
  storage.write(ENVIRONMENTS_KEY, JSON.stringify(environments.filter((one) => !one.own && one.id !== null).map(({ address, id }) => ({ address, id }))));
}

/** An environment's page address as the operator typed it, as an origin: `https://` and a host name with no port, path or query; null otherwise. */
export function environmentAddress(typed: string): string | null {
  try {
    const url = new URL(typed.trim().includes('://') ? typed.trim() : `https://${typed.trim()}`);

    return url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === '' && url.search === '' && url.hash === '' && (url.pathname === '/' || url.pathname === '/page/' || url.pathname === '/page') ? url.origin : null;
  } catch {
    return null;
  }
}

/** The environment address and pairing code in a pairing link from Pair a device, which carries the code as `c`; null for any other text. */
export function pairingLink(text: string): { address: string; code: string } | null {
  try {
    const url = new URL(text);
    const address = url.protocol === 'https:' ? environmentAddress(url.origin) : null;
    const code = url.searchParams.get('c')?.trim() ?? '';

    return address === null || code === '' ? null : { address, code };
  } catch {
    return null;
  }
}

/** How long pairing may take. */
const PAIR_MS = PAGE_PAIR_PAGE.timeoutMs;

/**
 * Pairs this page with the environment at `address` by a code from that environment's Pair a device: the environment sets its cookie for
 * this page's origin and answers its ID and protocol. Resolves the environment to add, or why not.
 */
export async function pairEnvironment(requests: RequestDeps, address: string, code: string): Promise<{ environment: Environment } | { error: string }> {
  let response: Response;
  let body: unknown;

  try {
    response = await timedFetch(requests, PAIR_MS)(`${address}${PAGE_PAIR_PAGE.path}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.trim() }) });
    body = await response.json().catch(() => null);
  } catch {
    return { error: `${address} did not answer. Check the address, that Volant Code runs there and that tailscale serve serves it, and that it is a version that pairs pages.` };
  }

  if (!response.ok) {
    const said = (body as { error?: unknown } | null)?.error;

    return { error: typeof said === 'string' ? said : `${address} refused the pairing (status ${response.status}).` };
  }

  const paired = PAGE_PAIR_PAGE.response.parse(body);

  if ('error' in paired) {
    return { error: `${address} answered in a form this page does not read.` };
  }

  const fit = protocolFit(PROTOCOL, paired.value.protocol);

  if (fit !== 'fits') {
    return { error: fit === 'environment' ? `${address} runs an older Volant Code than this page works with. Update Volant Code on that computer.` : `${address} runs a newer Volant Code than this page works with. Update Volant Code on this computer.` };
  }

  return { environment: otherEnvironment(address, paired.value.environment) };
}
