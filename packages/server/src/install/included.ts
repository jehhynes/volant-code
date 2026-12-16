// The plugins included with Volant Code (apps/server/carried.cjs): a build folder carries them in `included/`, its `manifest.json` naming
// their build and files; the install copies them to `<Volant Code folder>/included/<build>/`, and the server bundle names the build it runs with.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { copyBuild } from './pageAssets.js';

/** An included build's name: 16 hex characters, a hash of its files. */
const BUILD = /^[0-9a-f]{16}$/;

/** A plain relative path, as the build writes them: no absolute path, empty part, `.` or `..`. */
const plainPath = (file: unknown): file is string => typeof file === 'string' && /^[\w@.+-]+(\/[\w@.+-]+)*$/.test(file) && !file.split('/').some((part) => part === '.' || part === '..');

/** The included build in `dir`: its manifest's build and files, or null where it has none that reads. */
export function readIncluded(dir: string): { build: string; files: string[] } | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { build?: unknown; files?: unknown };

    return typeof raw.build === 'string' && BUILD.test(raw.build) && Array.isArray(raw.files) && raw.files.every(plainPath) ? { build: raw.build, files: raw.files } : null;
  } catch {
    return null;
  }
}

/** Installs the included plugins a build folder carries (`<dist>/included`) in `<Volant Code folder>/included/<build>/`; other builds stay, for the server running now. */
export function installIncluded(source: string, volantFolder: string): string | null {
  const manifest = readIncluded(source);

  if (manifest === null) return null;

  copyBuild(source, join(volantFolder, 'included'), manifest, readIncluded);
  return manifest.build;
}

/**
 * The folder of included build `build` beside the server bundle in `bundleFolder`: `included/<build>` where the install put it, else
 * `included` itself in a build folder whose manifest names that build; null with no build or no such folder.
 */
export function includedFolder(bundleFolder: string, build: string | null): string | null {
  if (build === null) return null;

  const installed = join(bundleFolder, 'included', build);

  if (existsSync(installed)) return installed;
  return readIncluded(join(bundleFolder, 'included'))?.build === build ? join(bundleFolder, 'included') : null;
}

/** Removes every included build but `build` from `<Volant Code folder>/included`, as the installed server starts with its own. */
export function pruneIncluded(volantFolder: string, build: string): void {
  const root = join(volantFolder, 'included');

  try {
    for (const entry of readdirSync(root)) {
      if (entry !== build) rmSync(join(root, entry), { recursive: true, force: true });
    }
  } catch {
    // No included folder yet.
  }
}
