// Installing a plugin from a GitHub release: the release read with the operator's `gh`, downloaded into a new staging folder, checked against
// its checksums, extracted under the archive contract and inventoried before the confirm; then, on Install and turn on, moved into a folder
// named by the zip's SHA-256, recorded on this computer, pinned in settings.json and started, with the previous version restored where it
// fails to start.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Exec } from '@volant/domain/contract/harness';
import type { PluginManifest } from '@volant/domain/contract/plugin';
import { PLUGIN_ID } from '@volant/domain/settings/settings';
import type { ReleasePin } from '@volant/domain/settings/settings';
import { ArchiveError, extractArchive, LIMITS } from './archive.mjs';
import { installsFolder, inventoryChanges, inventoryOf, ownFolder, readInstall, shownFolder, writeInstall } from './installs.js';
import type { InstallRecord, InventoryFile } from './installs.js';
import { parseManifest, unknownManifestKeys } from '../sources/plugins.js';

const API_MS = 30_000;
const DOWNLOAD_MS = 120_000;
const SIGNED_OUT = 'Install the GitHub CLI and run gh auth login.';
const NOT_FOUND = 'GitHub says this repository is not found or not accessible with your gh account.';

/** A release inspected and staged for the confirm: its facts, and the staged files that Install and turn on moves into place. */
export interface StagedRelease {
  token: string;
  pin: ReleasePin;
  manifest: PluginManifest;
  warnings: string[];
  owner: string;
  description: string | null;
  inventory: InventoryFile[];
  /** The tag this computer runs now, or null. */
  installed: string | null;
  /** The staging folder, and the extracted files in it. */
  folder: string;
  files: string;
}

export interface ReleaseDeps {
  home: string;
  exec: Exec;
  /** Plugin `id`'s entry in settings.json as the file holds it, or undefined. */
  entry(id: string): Record<string, unknown> | undefined;
  /** Writes plugin `id`'s entry into settings.json, or takes it out for undefined; why the write was refused, or null. */
  writeEntry(id: string, entry: Record<string, unknown> | undefined): Promise<string | null>;
  /** Puts settings.json in force with its plugins imported and running; why the file was refused, or null. */
  activate(): Promise<string | null>;
  /** Why plugin `id` does not run after an activation, or null. */
  failure(id: string): string | null;
  now(): number;
}

type Got<T> = { value: T } | { error: string };

/** `owner/name` from a repository's GitHub address, or null. */
export function repositoryName(typed: string): string | null {
  const match = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?(?:[#?].*)?$/.exec(typed.trim()) ?? /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(typed.trim());

  return match === null ? null : `${match[1]}/${match[2]}`;
}

/** The plugin releases this computer inspects and installs; it keeps the last one inspected until it is installed or another is inspected. */
export class PluginReleases {
  #staged: StagedRelease | null = null;

  constructor(private readonly deps: ReleaseDeps) {
    // A staged release does not outlive the server that inspected it.
    try {
      rmSync(join(deps.home, '.volant', 'staging'), { recursive: true, force: true });
    } catch {
      // Left for the next start; each inspection stages in a new folder.
    }
  }

  /** Runs `gh` with `args`: its output, or why it failed, with `notFound` set where GitHub answered 404. */
  async #gh(args: string[], timeoutMs = API_MS): Promise<{ out: string } | { error: string; notFound?: true }> {
    const result = await this.deps.exec('gh', args, { timeoutMs });
    const said = (result.stderr.trim() || result.stdout.trim()).replace(/^gh: /, '');

    if (result.missing || result.code === 4 || /gh auth login/.test(said)) return { error: SIGNED_OUT };
    if (result.timedOut) return { error: `gh gave no answer in ${timeoutMs / 1000} s.` };
    if (result.code !== 0) return { error: `GitHub answered: ${said || `gh exited with ${result.code}`}`, ...(/HTTP 404/.test(said) ? { notFound: true as const } : {}) };
    return { out: result.stdout };
  }

  /** GitHub's JSON at API path `path`, or why not, with `missing` in place of a 404's answer. */
  async #api<T>(path: string, missing: string): Promise<Got<T>> {
    const got = await this.#gh(['api', path]);

    if ('error' in got) return { error: got.notFound === true ? missing : got.error };

    try {
      return { value: JSON.parse(got.out) as T };
    } catch {
      return { error: `GitHub's answer to ${path} is not JSON.` };
    }
  }

  /** The commit tag `tag` of `repo` names, through annotated tags. */
  async #commit(repo: string, tag: string): Promise<Got<string>> {
    let object = await this.#api<{ object?: { type?: string; sha?: string } }>(`repos/${repo}/git/ref/tags/${encodeURIComponent(tag)}`, `${repo} has no tag ${tag}.`);

    for (let depth = 0; depth < 5 && 'value' in object; depth++) {
      const { type, sha } = object.value.object ?? {};

      if (type === 'commit' && typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha)) return { value: sha };
      if (type !== 'tag' || typeof sha !== 'string') break;
      object = await this.#api(`repos/${repo}/git/tags/${sha}`, `${repo}'s tag ${tag} names a tag that is missing.`);
    }

    return 'error' in object ? object : { error: `${repo}'s tag ${tag} names no commit.` };
  }

  /**
   * Reads the latest release of `repository` (or its release `tag`), downloads its zip and checksums into a new staging folder, checks the
   * zip's SHA-256, extracts it under the archive contract and inventories it, and reads its manifest as data; nothing in it runs.
   */
  async inspect(repository: string, tag?: string): Promise<Got<StagedRelease>> {
    const name = repositoryName(repository);

    if (name === null) return { error: 'Type a GitHub repository\'s address, such as https://github.com/octo/volant-week-log.' };

    const repo = await this.#api<{ id?: number; full_name?: string; html_url?: string; description?: string | null; owner?: { login?: string } }>(`repos/${name}`, NOT_FOUND);

    if ('error' in repo) return repo;

    const { id: repoId, full_name: full, html_url: url } = repo.value;

    if (typeof repoId !== 'number' || typeof full !== 'string' || typeof url !== 'string') return { error: `GitHub's answer for ${name} names no repository.` };

    const release = await this.#api<{ tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: { name?: string }[] }>(
      tag === undefined ? `repos/${full}/releases/latest` : `repos/${full}/releases/tags/${encodeURIComponent(tag)}`,
      tag === undefined ? `${full} has no published release.` : `${full} has no release ${tag}.`,
    );

    if ('error' in release) return release;

    const { tag_name: tagName = '', draft, prerelease, assets = [] } = release.value;
    const version = /^v(\d+\.\d+\.\d+)$/.exec(tagName)?.[1];

    if (version === undefined) return { error: `${full}'s release ${tagName} is not a plugin release, whose tag is v<x.y.z>.` };
    if (draft === true || prerelease === true) return { error: `${full}'s release ${tagName} is a draft or a prerelease.` };

    const zips = assets.map((asset) => asset.name ?? '').filter((asset) => asset.endsWith(`-${version}.zip`) && PLUGIN_ID.test(asset.slice(0, -`-${version}.zip`.length)));

    if (zips.length !== 1 || !assets.some((asset) => asset.name === 'checksums.txt')) {
      return { error: `${full}'s release ${tagName} needs one <plugin ID>-${version}.zip and a checksums.txt among its files.` };
    }

    const zip = zips[0]!;
    const id = zip.slice(0, -`-${version}.zip`.length);
    const commit = await this.#commit(full, tagName);

    if ('error' in commit) return commit;

    const pinned = this.deps.entry(id)?.['release'] as Partial<ReleasePin> | undefined;

    if (pinned !== undefined && pinned.repoId !== repoId) {
      return { error: `settings.json's plugin ${id} comes from ${pinned.repository}; remove it before installing one of that ID from ${url}.` };
    }

    this.discard();

    let folder: string;

    try {
      folder = mkdtempSync(join(ownFolder(this.deps.home, 'staging'), 'release-'));
    } catch (error) {
      return { error: (error as Error).message };
    }

    const staged = await this.#stage(folder, full, tagName, zip, id);

    if ('error' in staged) {
      rmSync(folder, { recursive: true, force: true });
      return { error: `${staged.error} The release: ${url}/releases/tag/${encodeURIComponent(tagName)}` };
    }

    const record = readInstall(this.deps.home, id);

    this.#staged = {
      token: createHash('sha256').update(`${folder}:${this.deps.now()}`).digest('hex').slice(0, 32),
      pin: { repository: url, repoId, tag: tagName, commit: commit.value, sha256: staged.value.sha256 },
      manifest: staged.value.manifest,
      warnings: unknownManifestKeys(staged.value.manifest),
      owner: repo.value.owner?.login ?? full.split('/')[0]!,
      description: repo.value.description ?? null,
      inventory: staged.value.inventory,
      installed: record !== null && !('error' in record) && record.source === 'release' ? record.release.tag : null,
      folder,
      files: join(folder, 'files'),
    };
    return { value: this.#staged };
  }

  /** Downloads the zip and checksums into `folder`, checks the SHA-256 and extracts the zip into `folder/files`. */
  async #stage(folder: string, repo: string, tag: string, zip: string, id: string): Promise<Got<{ sha256: string; manifest: PluginManifest; inventory: InventoryFile[] }>> {
    const download = join(folder, 'download');
    const got = await this.#gh(['release', 'download', tag, '--repo', repo, '--pattern', zip, '--pattern', 'checksums.txt', '--dir', download], DOWNLOAD_MS);

    if ('error' in got) return got;

    let bytes: Buffer;
    let sums: string;

    try {
      // The archive rules' size limit is checked before the zip is read; checksums.txt lists a few files.
      if (statSync(join(download, zip)).size > LIMITS.zipBytes) return { error: `${zip} is larger than ${LIMITS.zipBytes} bytes, the plugin archive limit.` };
      if (statSync(join(download, 'checksums.txt')).size > 64 * 1024) return { error: 'checksums.txt is larger than 64 KB.' };
      bytes = readFileSync(join(download, zip));
      sums = readFileSync(join(download, 'checksums.txt'), 'utf8');
    } catch (error) {
      return { error: `The release's files were not downloaded: ${(error as Error).message}` };
    }

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const listed = sums.split(/\r?\n/).map((line) => /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line)).find((line) => line?.[2] === zip)?.[1]?.toLowerCase();

    if (listed === undefined) return { error: `checksums.txt does not list ${zip}.` };
    if (listed !== sha256) return { error: `${zip}'s SHA-256 is ${sha256}, and checksums.txt says ${listed}.` };

    let extracted: ReturnType<typeof extractArchive>;

    try {
      extracted = extractArchive(join(download, zip), join(folder, 'files'));
    } catch (error) {
      return { error: error instanceof ArchiveError ? `${zip} breaks the plugin archive rules: ${error.message}` : `${zip} was not extracted: ${(error as Error).message}` };
    }

    const manifest = parseManifest(extracted.manifest, join(folder, 'files'));

    if ('error' in manifest) return { error: sentence(manifest.error) };
    if (manifest.value.id !== id) return { error: `${zip} holds the plugin ${manifest.value.id}; its file name says ${id}.` };

    return { value: { sha256, manifest: manifest.value, inventory: inventoryOf(join(folder, 'files')) } };
  }

  /** Deletes the staged release, as a new inspection or a closed confirm leaves it. */
  discard(): void {
    if (this.#staged !== null) rmSync(this.#staged.folder, { recursive: true, force: true });
    this.#staged = null;
  }

  /**
   * Install and turn on: moves the staged release `token` names into its digest folder, checks its files against the inventory, writes the
   * install record, then the pin, and starts it. Where it fails to start, the previous record and entry are written back and started again.
   * Answers what happened, as it happened.
   */
  async install(token: string): Promise<{ done: boolean; message: string } | { refused: string }> {
    const staged = this.#staged;

    if (staged === null || staged.token !== token) return { refused: 'Inspect the release again; Volant Code keeps only the release it inspected last.' };

    this.#staged = null;

    const { home } = this.deps;
    const { id } = staged.manifest;
    const { tag, sha256 } = staged.pin;
    const read = readInstall(home, id);
    const before = { record: read !== null && 'error' in read ? null : read, entry: this.deps.entry(id) };
    const folder = join(installsFolder(home, id), sha256);
    const keepsFolder = before.record?.release.sha256 === sha256;
    const failed = (message: string): { done: false; message: string } => {
      if (!keepsFolder) rmSync(folder, { recursive: true, force: true });
      return { done: false, message };
    };

    try {
      ownFolder(home, 'plugins', id);
      // A folder already there, as after damage, is kept aside rather than unpacked over.
      if (existsSync(folder)) renameSync(folder, `${folder}.replaced-${this.deps.now()}`);
      renameSync(staged.files, folder);
    } catch (error) {
      return { done: false, message: `The release was not moved into ${shownFolder(id, sha256)}: ${(error as Error).message}` };
    } finally {
      rmSync(staged.folder, { recursive: true, force: true });
    }

    const changes = inventoryChanges(folder, staged.inventory);

    if (changes !== null) return failed(`The installed files differ from the inspected ones: ${changes}. Nothing was installed.`);

    const record: InstallRecord = { id, source: 'release', release: { ...staged.pin, folder: shownFolder(id, sha256), inventory: staged.inventory, listed: false, installedAt: this.deps.now() } };

    try {
      writeInstall(home, id, record);
    } catch (error) {
      return failed(`This computer's install record was not written: ${(error as Error).message}. Nothing was installed.`);
    }

    const { off: _off, ...kept } = before.entry ?? {};
    const pinFailed = await this.deps.writeEntry(id, { ...kept, release: staged.pin });

    if (pinFailed !== null) {
      const record = this.#writeRecord(id, before.record);

      // A record not written back still names the new folder, which stays.
      return record === null
        ? failed(`The settings pin was not saved: ${pinFailed} This computer's record ${says(before.record)} again.`)
        : { done: false, message: `The settings pin was not saved: ${pinFailed} This computer's record was not restored (${record}) and says ${tag}.` };
    }

    const refused = await this.deps.activate();
    const cause = refused === null ? this.deps.failure(id) : `settings.json did not take effect: ${refused}`;

    if (cause === null) {
      // The previous release's folder, and one set aside, go.
      for (const name of readdirSync(installsFolder(home, id))) {
        if (name !== sha256 && /^[0-9a-f]{64}(\.replaced-\d+)?$|^install\.json\.new$/.test(name)) rmSync(join(installsFolder(home, id), name), { recursive: true, force: true });
      }

      return { done: true, message: `${tag} is on.` };
    }

    const started = `${tag} failed to start: ${sentence(cause)}`;
    const recordBack = this.#writeRecord(id, before.record);
    const entryBack = await this.deps.writeEntry(id, before.entry);

    if (recordBack !== null || entryBack !== null) {
      const message = `${started} It was not restored: ${[recordBack === null ? '' : `this computer's record was not written back (${recordBack}).`, entryBack === null ? '' : `settings.json was not written back (${entryBack}).`].join(' ').trim()} Install it again, or remove it.`;

      // A record not written back still names the new folder, which stays.
      return recordBack === null ? failed(message) : { done: false, message };
    }

    // What ran here before: the release recorded, the development folder, or nothing.
    const previous =
      before.record?.source === 'release' && before.entry?.['release'] !== undefined ? before.record.release.tag : before.entry?.['path'] !== undefined ? 'The development folder' : null;
    const again = (await this.deps.activate()) ?? (previous === null ? null : this.deps.failure(id));

    if (previous === null) return failed(`${started} ${before.entry === undefined ? 'It was taken out of settings.json, and nothing was installed.' : 'settings.json was written back as it was.'}`);

    if (before.entry?.['off'] === true) return failed(`${started} ${previous} was restored, and the plugin is off, as it was.`);

    return failed(again === null ? `${started} ${previous} was restored and is running.` : `${started} ${previous} failed to restart: ${sentence(again)} The plugin is off.`);
  }

  /** Writes `record` back as plugin `id`'s install record, or deletes it for null; why that failed, or null. */
  #writeRecord(id: string, record: InstallRecord | null): string | null {
    try {
      writeInstall(this.deps.home, id, record);
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }

  /** Use development folder or Use release on a plugin's page: records the source this computer runs and starts it; why it does not run, or null. */
  async use(id: string, source: InstallRecord['source']): Promise<string | null> {
    const record = readInstall(this.deps.home, id);

    if (record === null || 'error' in record) return 'Install its release on this computer first.';
    if (source === 'development' && this.deps.entry(id)?.['path'] === undefined) return 'settings.json names no development folder for it.';

    const recorded = this.#writeRecord(id, { ...record, source });

    if (recorded !== null) return `This computer's record was not written: ${recorded}`;

    const refused = await this.deps.activate();

    return refused === null ? this.deps.failure(id) : `settings.json did not take effect: ${refused}`;
  }
}

const sentence = (text: string): string => {
  const capital = text.charAt(0).toUpperCase() + text.slice(1);

  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
};

const says = (record: InstallRecord | null): string => (record === null ? 'names no release' : `says ${record.release.tag}`);
