import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goneFolders, isProfileFolder, missing, serverRunning, withSettingsLock } from '@volant/core/folders/hookFolders';
import type { LogLevel } from '@volant/domain/contract/log';
import { HOOK_SOURCE, planHookRemoval, planHooks } from './hooks.js';
import type { Marker } from './hooks.js';

/** Claude's settings file: under CLAUDE_CONFIG_DIR when the operator set it, else `~/.claude`. */
export function claudeSettingsPath(home: string, env: NodeJS.ProcessEnv): string {
  return join(env['CLAUDE_CONFIG_DIR'] || join(home, '.claude'), 'settings.json');
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }

    throw error;
  }
}

/** Windows refuses a rename over a file another process has open, as Claude sessions often have settings.json. */
const RENAME_ATTEMPTS = 10;
const RENAME_WAIT_MS = 100;

function writeAtomically(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;

  writeFileSync(tmp, text);

  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (error) {
      if (attempt === RENAME_ATTEMPTS || (error as NodeJS.ErrnoException).code !== 'EPERM') {
        rmSync(tmp, { force: true });
        throw error;
      }

      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAIT_MS);
    }
  }
}

type Log = (line: string, level?: LogLevel) => void;

/**
 * The paths of a Volant Code folder's hook scripts as its entries name them, with forward slashes: the activity writer, and the contract hook
 * whose entry earlier builds added, which an install removes.
 */
export function scriptPaths(volantFolder: string): { hookPath: string; contractPath: string } {
  return { hookPath: join(volantFolder, 'hook.mjs').replaceAll('\\', '/'), contractPath: join(volantFolder, 'contract.mjs').replaceAll('\\', '/') };
}

/**
 * Writes `<Volant Code folder>/hook.mjs`, adds its entries to Claude's settings, and removes, logging each, the entries of other Volant Code
 * folders whose `hook.mjs` and `contract.mjs` no longer exist and whose server does not run (`running`). Returns why settings were left alone, or null.
 */
export async function installHooks(
  volantFolder: string,
  settingsPath: string,
  nodePath: string,
  running: (volantFolder: string) => Promise<boolean> = serverRunning,
  log: Log = () => {},
): Promise<string | null> {
  const { hookPath, contractPath } = scriptPaths(volantFolder);

  mkdirSync(volantFolder, { recursive: true });

  if (readText(hookPath) !== HOOK_SOURCE) {
    writeAtomically(hookPath, HOOK_SOURCE);
  }

  // Both scripts, since an older installation's entries run contract.mjs.
  const dead = (folder: string) => Object.values(scriptPaths(folder)).every(missing);
  const gone = await goneFolders((stale) => planHooks(readText(settingsPath), hookPath, contractPath, nodePath, stale), running, undefined, dead);

  mkdirSync(join(settingsPath, '..'), { recursive: true });

  // Read again under the lock after the checks, so a change another server made meanwhile, such as removing its entries as it stopped, is kept,
  // and check again that each folder is still gone, as a server may have started in it since.
  return withSettingsLock(settingsPath, () => {
    const removed = new Set<string>();
    const plan = planHooks(readText(settingsPath), hookPath, contractPath, nodePath, (other) => gone.has(other) && dead(other) && (removed.add(other), true));

    if ('error' in plan) {
      return plan.error;
    }

    if ('text' in plan) {
      writeAtomically(settingsPath, plan.text);

      for (const folder of removed) {
        log(`hooks: removed the hook entries of ${folder}, whose hook scripts no longer exist, from ${settingsPath}`);
      }
    }

    return null;
  });
}

/**
 * Removes the entries of this Volant Code folder's scripts from Claude's settings, for a server that stops for good, and logs what it did. The
 * user's own Volant Code folder (`~/.volant`) keeps its entries, so the user's sessions are followed again when its server starts.
 */
export function removeHooks(volantFolder: string, settingsPath: string, log: Log, home?: string): void {
  if (isProfileFolder(volantFolder, home)) {
    return;
  }

  const { hookPath, contractPath } = scriptPaths(volantFolder);

  try {
    if (readText(settingsPath) === null) {
      return;
    }

    withSettingsLock(settingsPath, () => {
      const plan = planHookRemoval(readText(settingsPath), hookPath, contractPath);

      if ('error' in plan) {
        log(`hooks: ${plan.error} (${settingsPath})`, 'warn');
      } else if ('text' in plan) {
        writeAtomically(settingsPath, plan.text);
        log(`hooks: removed this server's hook entries from ${settingsPath}`);
      }
    });
  } catch (error) {
    log(`hooks: could not remove this server's hook entries from ${settingsPath}: ${(error as Error).message}`, 'warn');
  }
}

/**
 * A marker file as last read: its stat, when it was read, and its marker. The file ID is read as a bigint, since a Windows file ID can pass 2^53
 * and lose its last digits as a number.
 */
interface ReadFile {
  mtimeMs: number;
  size: bigint;
  ino: bigint;
  readAt: number;
  marker: Marker;
}

/**
 * A file written this close to its read is read again, because a rewrite in the same file-system tick can keep its mtime and size (Linux
 * stamps files from a coarse clock).
 */
const RECENT_WRITE_MS = 2_000;

/** Each activity folder's files as last read, by file name. */
const folders = new Map<string, Map<string, ReadFile>>();
/** The markers read during the current `markerPass`, by folder. */
let pass: Map<string, Map<string, Marker>> | null = null;

function readFolder(dir: string): Map<string, Marker> {
  const markers = new Map<string, Marker>();
  let files: string[];

  try {
    files = readdirSync(dir).filter((file) => file.endsWith('.json'));
  } catch {
    folders.delete(dir);
    return markers;
  }

  const before = folders.get(dir);
  const after = new Map<string, ReadFile>();

  for (const file of files) {
    const path = join(dir, file);
    let entry = before?.get(file);

    try {
      const stat = statSync(path, { bigint: true, throwIfNoEntry: false });

      if (stat === undefined) {
        continue;
      }

      const mtimeMs = Number(stat.mtimeNs / 1_000_000n);

      // The hook writes a temporary file and renames it over the marker, which gives the marker a new file ID even when its size and mtime
      // are the old ones; an in-place rewrite with the same size and mtime, which the hook never makes, would not be read.
      if (entry === undefined || entry.mtimeMs !== mtimeMs || entry.size !== stat.size || entry.ino !== stat.ino || entry.readAt - entry.mtimeMs < RECENT_WRITE_MS) {
        const readAt = Date.now();
        // A failed read or parse is not kept, so the next read tries the file again.
        const marker = JSON.parse(readFileSync(path, 'utf8')) as Marker | null;

        if (marker === null || typeof marker.sessionId !== 'string' || (marker.cwd !== null && typeof marker.cwd !== 'string') ||
            (marker.promptTool !== null && typeof marker.promptTool !== 'string') || !Array.isArray(marker.backgroundTypes)) {
          continue;
        }

        entry = { mtimeMs, size: stat.size, ino: stat.ino, readAt, marker };
      }

      markers.set(entry.marker.sessionId, entry.marker);
      after.set(file, entry);
    } catch {
      continue;
    }
  }

  folders.set(dir, after);

  return markers;
}

/**
 * Hook markers by native session ID. An unreadable marker is skipped; the next hook event rewrites it. Only files whose stat changed are read
 * again, and inside a {@link markerPass} the folder is read once.
 */
export function readMarkers(volantFolder: string): Map<string, Marker> {
  const dir = join(volantFolder, 'activity');
  let markers = pass?.get(dir);

  if (markers === undefined) {
    markers = readFolder(dir);
    pass?.set(dir, markers);
  }

  return new Map(markers);
}

/** How long a marker of no stored session is kept after its last write. */
export const MARKER_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Deletes each marker in `<Volant Code folder>/activity` last written more than `MARKER_KEEP_MS` before `now` whose session ID, by file name or content,
 * `known` does not hold. Every Claude session on the computer writes a marker, and only its `SessionEnd` deletes it, so a session that is killed
 * or crashes leaves its marker for good. Returns how many it deleted and how many it could not.
 */
export function pruneMarkers(volantFolder: string, known: (sessionId: string) => boolean, now: number): { removed: number; failed: number } {
  const dir = join(volantFolder, 'activity');
  const result = { removed: 0, failed: 0 };
  let files: string[];

  try {
    files = readdirSync(dir).filter((file) => file.endsWith('.json'));
  } catch {
    return result;
  }

  for (const file of files) {
    const path = join(dir, file);

    try {
      const stat = statSync(path, { throwIfNoEntry: false });

      if (stat === undefined || now - stat.mtimeMs <= MARKER_KEEP_MS || known(file.slice(0, -'.json'.length))) {
        continue;
      }

      let sessionId: unknown = null;

      try {
        sessionId = (JSON.parse(readFileSync(path, 'utf8')) as Partial<Marker>).sessionId;
      } catch {
        // An unreadable marker names no session but its file's.
      }

      // A hook that wrote the marker again since the stat, as for a session resumed after a week, keeps it.
      if ((typeof sessionId === 'string' && known(sessionId)) || statSync(path, { throwIfNoEntry: false })?.mtimeMs !== stat.mtimeMs) {
        continue;
      }

      rmSync(path);
      result.removed++;
    } catch {
      result.failed++;
    }
  }

  return result;
}

/** Runs `read` with every `readMarkers` inside it answered from one read of each folder, as a marker tick's callers share one. */
export function markerPass<T>(read: () => T): T {
  if (pass !== null) {
    return read();
  }

  pass = new Map();

  try {
    return read();
  } finally {
    pass = null;
  }
}
