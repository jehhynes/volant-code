// The environments the page reaches (docs/multi-environment.md § The page and its environments): each one Volant Code server, kept by its
// address. The page's own environment, the server that served it, is reached by relative paths with its own origin's cookie; another is
// reached at its address, with that environment's cookie sent cross-origin.
import { t } from '../language/pageTexts.js';

/** One environment the page reaches. */
export interface Environment {
  /** Its page address, an origin such as `https://desktop.example.ts.net`: the key the page keeps it by. */
  readonly address: string;
  /** It served this page. */
  readonly own: boolean;
  /** The page runs on its computer, at a loopback address, so it may pair devices and open VS Code there; its server's ping may say so too. */
  readonly local: boolean;
  /** The ID it answered when this device paired with it; null for the page's own environment, which is not checked. */
  readonly id: string | null;
}

/** The page key an environment's stream gave, valid only at that environment. */
export interface PageKey {
  readonly environment: Environment;
  readonly value: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

/** The environment that served the page at `location`; `local` overrides the loopback test, as a test's page does. */
export function ownEnvironment(location: { origin: string; hostname: string }, local?: boolean): Environment {
  return { address: location.origin, own: true, local: local ?? LOOPBACK.has(location.hostname), id: null };
}

/** Another environment, at its address, paired as the environment with `id`. The page is never on its computer: one environment runs per computer. */
export function otherEnvironment(address: string, id: string | null = null): Environment {
  return { address, own: false, local: false, id };
}

/** The URL of a path at the environment: the path itself for the page's own, else the path at the environment's address. */
export function environmentUrl(environment: Environment, path: string): string {
  return environment.own ? path : `${environment.address}${path}`;
}

/** The credentials a request to the environment sends: its own origin's cookie, or another environment's, which goes cross-origin. */
export function credentialsOf(environment: Environment): RequestCredentials {
  return environment.own ? 'same-origin' : 'include';
}

/** How an event stream at the environment opens: another environment's sends its cookie cross-origin. */
export function streamInit(environment: Environment): EventSourceInit | undefined {
  return environment.own ? undefined : { withCredentials: true };
}

/**
 * A work item's or session's key in what outlives the page (device storage, a notification's tag): the ID of the environment that holds it, as
 * its `hello` names it, with the work item's or session's own (multi-environment.md § Environment identity); the bare ID until `hello` names it.
 */
export function itemKey(environmentId: string | null, id: number | string): string {
  return environmentId === null ? String(id) : `${environmentId}/${id}`;
}

/** The environment's name as the page shows it: its address's machine name, or "This computer" for a page on a loopback address. */
export function environmentName(environment: Pick<Environment, 'address'>): string {
  const host = new URL(environment.address).hostname;

  return LOOPBACK.has(host) ? t('app.environment.thisComputer.label') : (host.split('.')[0] ?? host);
}

/**
 * The page key the work item shown loads its files by: the key its scope came on. A new stream's key reads the work item's files only once the
 * page selected it there, and the page keeps the scope of the key before until then (streamEvents.ts), so what that key loaded stays, and a frame
 * or picture loads by the new key only once it is selected, then by a new address, which a refusal before would otherwise keep.
 */
export function selectedKey(key: PageKey | null, scope: { readonly key: string } | null | undefined): PageKey | null {
  return key === null || scope == null || scope.key === key.value ? key : { environment: key.environment, value: scope.key };
}

/** A page key as text, for a cache or freshness key: the environment's address with the key, since two environments may give the same key. */
export function keyText(key: PageKey | null): string {
  return key === null ? '' : `${key.environment.address} ${key.value}`;
}
