import { otherEnvironment, ownEnvironment } from '../connection/environment.js';
import type { Environment, PageKey } from '../connection/environment.js';

/** The page's own environment in tests: requests keep their relative paths. */
export const OWN = ownEnvironment({ origin: 'http://127.0.0.1:47600', hostname: '127.0.0.1' });
/** Another environment, reached at its address. */
export const OTHER = otherEnvironment('https://laptop.example.ts.net');

const made = new Map<Environment, Map<string, PageKey>>();

/** The page key an environment gave, the own one's by default: the same object for the same key, as the connection keeps it. */
export function pageKey(value: string, environment: Environment = OWN): PageKey {
  const keys = made.get(environment) ?? new Map<string, PageKey>();

  made.set(environment, keys);
  return keys.get(value) ?? keys.set(value, { environment, value }).get(value)!;
}

/** The own environment's page key for a key string, or none. */
export const keyOf = (value: string | null): PageKey | null => (value === null ? null : pageKey(value));

/** The page's environments as the list reads them: the own one alone, on this computer's page or a paired device's, as `local` says. */
export const ownOnly = (local = true) => ({
  all: () => [{ environment: OWN, link: { local: () => local, connected: () => true, id: () => null } }],
  subscribe: () => () => {},
});
