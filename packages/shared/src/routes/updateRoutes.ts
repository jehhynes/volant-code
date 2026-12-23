// The page's routes for Volant Code's own updates: a check of the npm registry now, and the install of the version it found. Both act on this
// computer, so they are local-only.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { expecting, isObject, objectOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

/** The version this environment's server runs, and what the last check of the npm registry found. */
export interface UpdateInfo {
  version: string;
  /** The newer version the registry offers, or null. */
  latest: string | null;
  /** The version an update installed, which the server has yet to restart onto, or null. */
  installed: string | null;
  /** When a check last succeeded, or null. */
  checkedAt: number | null;
  /** Why the last check failed, or null. */
  error: string | null;
}

/** Reads an {@link UpdateInfo}, or null. */
export function updateInfo(value: unknown): UpdateInfo | null {
  if (!isObject(value) || typeof value['version'] !== 'string') return null;

  const text = (part: unknown): string | null => (typeof part === 'string' ? part : null);

  return { version: value['version'], latest: text(value['latest']), installed: text(value['installed']), checkedAt: typeof value['checkedAt'] === 'number' ? value['checkedAt'] : null, error: text(value['error']) };
}

const updateSchema: Schema<UpdateInfo> = {
  parse: (value) => {
    const info = updateInfo(value);

    return info === null ? { error: 'Expected {version, latest, installed, checkedAt, error}.' } : { value: info };
  },
};

/** Checks the npm registry now, whatever Check for updates says; a failed check answers its error in the info. 409 for a source build. */
export const UPDATE_CHECK: Route<Record<string, never>, UpdateInfo> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-update-check`,
  input: { parse: () => ({ value: {} }) },
  response: updateSchema,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** How long an update may take: its download, up to two minutes, then its install. */
export const UPDATE_MS = 240_000;

/** Downloads and installs `version`, the one the last check found; 409 with why not. The server then restarts onto it once it is quiet. */
export const UPDATE_INSTALL: Route<{ version: string }, { installed: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-update-install`,
  input: expecting('Expected {pageKey, version}.', objectOf<{ version: string }>({ version: stringSchema })),
  response: objectOf<{ installed: string }>({ installed: stringSchema }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: UPDATE_MS,
};
