// Plugins installed from a GitHub release on this computer: each one's install record, kept beside its folders in ~/.volant/plugins/<id>
// and never in settings.json, which environments share, and the inventory of its files, checked before each import.
import { t } from '@volant/shared/language/serverTexts';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { volantFolderOf } from '@volant/core/folders/paths';
import type { PluginEntry } from '@volant/domain/settings/settings';
import type { ScanSummary } from './scans.js';

/** A file a release installed: its path in the plugin's folder with `/`, its size and its SHA-256. */
export interface InventoryFile {
  path: string;
  size: number;
  sha256: string;
}

/** What this computer runs of a plugin with a release pin: its release or its development folder, and the release it installed. */
export interface InstallRecord {
  id: string;
  source: 'release' | 'development';
  release: {
    repository: string;
    repoId: number;
    tag: string;
    commit: string;
    sha256: string;
    folder: string;
    inventory: InventoryFile[];
    listed: boolean;
    installedAt: number;
    /** A listed release's scan, as verified at install. */
    scan?: ScanSummary;
    /** What the inspection read of the repository and release, which the plugin's card shows; absent in records from before. */
    shown?: { owner: string; description: string | null; publishedAt: string | null; license: string | null };
  };
}

/** The folder of a plugin's installs, `~/.volant/plugins/<id>`, which holds its record and one folder per release, named by the zip's SHA-256. */
export const installsFolder = (home: string, id: string): string => join(volantFolderOf(home), 'plugins', id);

/** The folder a release of plugin `id` with the zip `sha256` installs into, as settings and messages show it. */
export const shownFolder = (id: string, sha256: string): string => `~/.volant/plugins/${id}/${sha256}`;

const recordFile = (home: string, id: string): string => join(installsFolder(home, id), 'install.json');

/** The install record of plugin `id`: null without one, or why it cannot be read. */
export function readInstall(home: string, id: string): InstallRecord | null | { error: string } {
  let text: string;

  try {
    text = readFileSync(recordFile(home, id), 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : { error: t('plugins.record.unread.error', { why: (error as Error).message }) };
  }

  try {
    const record = JSON.parse(text) as Partial<InstallRecord>;
    const release = record.release;

    const file = (one: Partial<InventoryFile> | null): boolean => typeof one?.path === 'string' && typeof one.size === 'number' && typeof one.sha256 === 'string';

    if (record.id === id && (record.source === 'release' || record.source === 'development') && typeof release?.tag === 'string' && /^[0-9a-f]{64}$/.test(release.sha256) && Array.isArray(release.inventory) && release.inventory.every(file)) {
      return record as InstallRecord;
    }
  } catch {
    // Reported below.
  }

  return { error: t('plugins.record.damaged.error', { plugin: id }) };
}

/** Writes plugin `id`'s install record, or deletes it for null; throws where the write fails. */
export function writeInstall(home: string, id: string, record: InstallRecord | null): void {
  const file = recordFile(home, id);

  if (record === null) {
    rmSync(file, { force: true });
    return;
  }

  ownFolder(home, 'plugins', id);
  // A record half written would read as damaged, so it is written beside and renamed over.
  writeFileSync(`${file}.new`, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(`${file}.new`, file);
}

/**
 * The folder `parts` names under the Volant Code folder, made where missing; throws where it, or a folder on the way, is a link or a junction,
 * so nothing is ever unpacked through one.
 */
export function ownFolder(home: string, ...parts: string[]): string {
  let folder = volantFolderOf(home);

  mkdirSync(folder, { recursive: true });

  for (const part of parts) {
    folder = join(folder, part);

    try {
      mkdirSync(folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }

    const stat = lstatSync(folder);

    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(t('plugins.install.linkedFolder.error', { folder: parts.slice(0, parts.indexOf(part) + 1).join('/') }));
    }
  }

  return folder;
}

const sha256Of = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Each file in `folder` with its size and SHA-256, by path; throws at a link or anything else that is not a file or a folder. */
function filesOf(folder: string, under = ''): Map<string, InventoryFile> {
  const files = new Map<string, InventoryFile>();

  for (const name of readdirSync(join(folder, under))) {
    const path = under === '' ? name : `${under}/${name}`;
    const stat = lstatSync(join(folder, path));

    if (stat.isDirectory()) {
      for (const [key, file] of filesOf(folder, path)) files.set(key, file);
    } else if (stat.isFile()) {
      files.set(path, { path, size: stat.size, sha256: sha256Of(join(folder, path)) });
    } else {
      throw new Error(t('plugins.files.special.error', { file: path }));
    }
  }

  return files;
}

/** The inventory of `folder`'s files, sorted by path. */
export function inventoryOf(folder: string): InventoryFile[] {
  return [...filesOf(folder).values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** How `folder`'s files differ from `inventory`, as "index.mjs changed, extra.js added", or null where they are the same files. */
export function inventoryChanges(folder: string, inventory: readonly InventoryFile[]): string | null {
  let files: Map<string, InventoryFile>;

  try {
    files = filesOf(folder);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? t('plugins.files.noFolder.error') : (error as Error).message;
  }

  const changes = inventory.flatMap((want) => {
    const have = files.get(want.path);

    files.delete(want.path);
    return have === undefined ? [t('plugins.files.missing.label', { file: want.path })] : have.size !== want.size || have.sha256 !== want.sha256 ? [t('plugins.files.changed.label', { file: want.path })] : [];
  });

  changes.push(...[...files.keys()].map((path) => t('plugins.files.added.label', { file: path })));
  return changes.length === 0 ? null : changes.join(', ');
}

/**
 * Deletes the installs of each plugin settings.json's `plugins` (its value as the file holds it) does not name with a `release` key, as a save
 * that dropped the pin leaves them; only folders that hold an install record, and never through a linked `~/.volant/plugins`.
 */
export function pruneInstalls(home: string, named: unknown): void {
  const root = join(volantFolderOf(home), 'plugins');
  const pinned = (id: string): boolean => {
    const entry = typeof named === 'object' && named !== null ? (named as Record<string, unknown>)[id] : undefined;

    return typeof entry === 'object' && entry !== null && 'release' in entry;
  };

  try {
    if (lstatSync(root).isSymbolicLink()) return;

    for (const id of readdirSync(root)) {
      if (!pinned(id) && lstatSync(installsFolder(home, id)).isDirectory() && existsSync(recordFile(home, id))) rmSync(installsFolder(home, id), { recursive: true, force: true });
    }
  } catch {
    // Nothing installed, or a folder that cannot be read, stays as it is.
  }
}
