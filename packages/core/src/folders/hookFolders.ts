import { createHash } from 'node:crypto';
import { closeSync, openSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, win32 } from 'node:path';
import { caseKey } from '@volant/domain/git/pathCase';
import { answers } from './answers.js';
import { volantFolderOf } from './paths.js';

/**
 * A script Volant Code installs as a hook: one of its files directly in a Volant Code folder, which is always named `.volant`, by an absolute
 * path, since a relative one would be resolved from another folder in a session than in the server. On Windows a path takes either slash and any
 * case and starts with a drive; elsewhere a backslash is part of a name.
 */
const SCRIPT = { win32: /^([A-Za-z]:\/.*\/\.volant)\/(?:hook|contract|agy)\.mjs$/i, posix: /^(\/.*\/\.volant)\/(?:hook|contract|agy)\.mjs$/ };

/** A path as the platform compares it: with forward slashes on Windows, and in lower case where case names no other file (`foldsPathCase`). */
const comparable = (path: string, platform: NodeJS.Platform) => caseKey(platform === 'win32' ? path.replaceAll('\\', '/') : path, platform);

/** Whether two hook script paths name one file under the platform's path rules. */
export function sameScript(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return comparable(a, platform) === comparable(b, platform);
}

/** The Volant Code folder a hook script belongs to, with forward slashes on Windows, or null for any other path. */
export function scriptFolder(path: string, platform: NodeJS.Platform = process.platform): string | null {
  return platform === 'win32' ? (SCRIPT.win32.exec(path.replaceAll('\\', '/'))?.[1] ?? null) : (SCRIPT.posix.exec(path)?.[1] ?? null);
}

/**
 * The address the server holds for its lifetime, from the folder that holds its Volant Code folder: a named pipe on Windows, a socket
 * file elsewhere. Only one process can listen on it, and the OS releases a pipe when its process dies, so a crashed server leaves no stale lock.
 */
export function lockAddress(home: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    const key = createHash('sha256').update(win32.resolve(home).toLowerCase()).digest('hex').slice(0, 16);

    return `\\\\.\\pipe\\volant-${key}`;
  }

  return join(volantFolderOf(home), 'server.sock');
}

/** Whether a server holds the lock of a Volant Code folder. A server takes its lock before it installs hooks, so a starting server counts. */
export function serverRunning(volantFolder: string): Promise<boolean> {
  return answers(lockAddress(dirname(volantFolder)));
}

/** Whether a Volant Code folder is the user's own, `~/.volant`, whose hook entries a server never removes, even its own when it stops. */
export function isProfileFolder(volantFolder: string, home: string = homedir(), platform: NodeJS.Platform = process.platform): boolean {
  return caseKey(resolve(volantFolder), platform) === caseKey(resolve(volantFolderOf(home)), platform);
}

/** Whether nothing is at a path; a path that cannot be checked, such as one in a folder this user may not read, counts as there. */
export function missing(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false }) === undefined;
  } catch {
    return false;
  }
}

/**
 * The other Volant Code folders a hook plan asks about that are `gone` and whose server does not run, such as a deleted test home's. `ask`
 * runs the plan with a check that records each Volant Code folder and keeps it. A folder that is not gone, or cannot be checked, keeps its
 * entries, since its server may start again, and the user's own Volant Code folder (`~/.volant`) never counts. Installers count a folder gone
 * when the hook script its entries run is missing, as it is in a folder deleted only in part.
 */
export async function goneFolders(
  ask: (stale: (volantFolder: string) => boolean) => unknown,
  running: (volantFolder: string) => Promise<boolean> = serverRunning,
  home: string = homedir(),
  gone: (path: string) => boolean = missing,
): Promise<ReadonlySet<string>> {
  const folders = new Set<string>();

  ask((volantFolder) => (folders.add(volantFolder), false));

  const found = new Set<string>();

  await Promise.all(
    [...folders].map(async (volantFolder) => {
      if (!isProfileFolder(volantFolder, home) && gone(volantFolder) && !(await running(volantFolder))) {
        found.add(volantFolder);
      }
    }),
  );

  return found;
}

/** How long a hook settings update waits for another server's; a lock file older than this was left by a process that died. */
const SETTINGS_LOCK_MS = 10_000;
const SETTINGS_LOCK_RETRY_MS = 25;

/**
 * Runs `update`, which reads and rewrites an agent's settings file, while holding `<file>.volant-lock`, so two Volant Code servers that install or
 * remove their hook entries at once do not each write back the other's old entries. The agent's own writes do not take the lock. Throws when
 * another server holds it longer than `SETTINGS_LOCK_MS`.
 */
export function withSettingsLock<T>(file: string, update: () => T, waitMs: number = SETTINGS_LOCK_MS, platform: NodeJS.Platform = process.platform): T {
  const lock = `${file}.volant-lock`;

  for (const until = Date.now() + waitMs; ; ) {
    try {
      closeSync(openSync(lock, 'wx'));
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Windows answers EPERM while the other server's lock file is still being deleted; it is gone on a later try.
      const deleting = code === 'EPERM' && platform === 'win32';

      if (code !== 'EEXIST' && !deleting) {
        throw error;
      }

      const held = deleting ? undefined : statSync(lock, { throwIfNoEntry: false });

      if (held !== undefined && Date.now() - held.mtimeMs > SETTINGS_LOCK_MS) {
        rmSync(lock, { force: true });
        continue;
      }

      if (Date.now() > until) {
        throw new Error(`another Volant Code server has held ${lock} for over ${waitMs / 1000} seconds`);
      }

      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SETTINGS_LOCK_RETRY_MS);
    }
  }

  try {
    return update();
  } finally {
    rmSync(lock, { force: true });
  }
}
