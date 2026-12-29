// Installing a plugin from a GitHub release: the release read with the operator's `gh`, downloaded into a new staging folder, checked against
// its checksums, extracted under the archive contract and inventoried before the confirm, classified against the plugin index and, where
// listed, its scan record verified; then, on Install and turn on, moved into a folder
// named by the zip's SHA-256, recorded on this computer, pinned in settings.json and started, with the previous version restored where it
// fails to start.
import { t } from '@volant/shared/language/serverTexts';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Exec } from '@volant/domain/contract/harness';
import type { PluginManifest } from '@volant/domain/contract/plugin';
import { isReleasePin, PLUGIN_ID } from '@volant/domain/settings/settings';
import type { ReleasePin } from '@volant/domain/settings/settings';
import { endSentence } from '@volant/domain/sentence';
import type { AddedPlugin, EnvironmentInstall, PluginUpdate } from '@volant/shared/routes/settingsRoutes';
import { ArchiveError, extractArchive, LIMITS } from './archive.mjs';
import { installsFolder, inventoryChanges, inventoryOf, ownFolder, readInstall, shownFolder, writeInstall } from './installs.js';
import type { InstallRecord, InventoryFile } from './installs.js';
import type { PluginIndex } from './pluginIndex.js';
import { SCAN_POLICY, verifyScan } from './scans.js';
import type { ScanPolicy, ScanSummary } from './scans.js';
import { includedRefusal, parseManifest, unknownManifestKeys } from '../sources/plugins.js';

const API_MS = 30_000;
const DOWNLOAD_MS = 120_000;

/** A release inspected and staged for the confirm: its facts, and the staged files that Install and turn on moves into place. */
export interface StagedRelease {
  token: string;
  pin: ReleasePin;
  manifest: PluginManifest;
  warnings: string[];
  owner: string;
  description: string | null;
  publishedAt: string | null;
  license: string | null;
  inventory: InventoryFile[];
  /** The tag this computer runs now, or null. */
  installed: string | null;
  /** The commit and zip SHA-256 settings.json pinned, or this computer installed, for the same tag, where they differ from the staged ones. */
  changed: { commit: string; sha256: string; since: 'pinned' | 'install' } | null;
  /** Whether the plugin index lists its repository (design § 3.4); a listed release's scan was verified, and its open reports read. */
  listed: boolean;
  scan: ScanSummary | null;
  /** A listed plugin's open reports, or null where the count is unavailable. */
  reports: { open: number; url: string } | null;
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
  /** Installs pin `pin` of plugin `id` on each paired environment ("Also update my other environments"): each one's answer. */
  others(id: string, pin: ReleasePin): Promise<EnvironmentInstall[]>;
  index: Pick<PluginIndex, 'entries' | 'read'>;
  /** Whether Volant Code includes a plugin of ID `id`, which no release may then take (`PluginRegistry.includes`). */
  includes?(id: string): boolean;
  /** The scan version policy listed releases are verified against: the one this Volant Code bundles. */
  policy?: ScanPolicy;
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
  /** Installs run one at a time, so a local one and one another environment asked for never restore over each other. */
  #installing: Promise<unknown> = Promise.resolve();
  /** Each pinned plugin's last update check, by ID. */
  readonly #checked = new Map<string, { at: number; update: PluginUpdate }>();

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

    if (result.missing) return { error: t('plugins.gh.missing.error') };
    if (result.code === 4 || /gh auth login/.test(said)) return { error: t('plugins.gh.signIn.error') };
    if (result.timedOut) return { error: t('plugins.gh.noAnswer.error', { seconds: timeoutMs / 1000 }) };
    if (result.code !== 0) return { error: t('plugins.gh.answered.error', { why: said || t('plugins.gh.exited.error', { code: String(result.code) }) }), ...(/HTTP 404/.test(said) ? { notFound: true as const } : {}) };
    return { out: result.stdout };
  }

  /** GitHub's JSON at API path `path`, or why not, with `missing` in place of a 404's answer. */
  async #api<T>(path: string, missing: string): Promise<Got<T>> {
    const got = await this.#gh(['api', path]);

    if ('error' in got) return { error: got.notFound === true ? missing : got.error };

    try {
      return { value: JSON.parse(got.out) as T };
    } catch {
      return { error: t('plugins.gh.notJson.error', { path }) };
    }
  }

  /** The commit tag `tag` of `repo` names, through annotated tags. */
  async #commit(repo: string, tag: string): Promise<Got<string>> {
    let object = await this.#api<{ object?: { type?: string; sha?: string } }>(`repos/${repo}/git/ref/tags/${encodeURIComponent(tag)}`, t('plugins.release.noTag.error', { repository: repo, tag }));

    for (let depth = 0; depth < 5 && 'value' in object; depth++) {
      const { type, sha } = object.value.object ?? {};

      if (type === 'commit' && typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha)) return { value: sha };
      if (type !== 'tag' || typeof sha !== 'string') break;
      object = await this.#api(`repos/${repo}/git/tags/${sha}`, t('plugins.release.tagMissing.error', { repository: repo, tag }));
    }

    return 'error' in object ? object : { error: t('plugins.release.tagNoCommit.error', { repository: repo, tag }) };
  }

  /**
   * Reads the latest release of `repository` (or its release `tag`), downloads its zip and checksums into a new staging folder, checks the
   * zip's SHA-256, extracts it under the archive contract and inventories it, and reads its manifest as data; nothing in it runs.
   */
  async inspect(repository: string, tag?: string): Promise<Got<StagedRelease>> {
    this.discard();

    const staged = await this.#prepare(repository, tag);

    if ('value' in staged) this.#staged = staged.value;
    return staged;
  }

  /** {@link inspect}'s work, the staged release kept by the caller. */
  async #prepare(repository: string, tag?: string): Promise<Got<StagedRelease>> {
    const name = repositoryName(repository);

    if (name === null) return { error: t('plugins.release.typeAddress.error') };

    const repo = await this.#api<{ id?: number; full_name?: string; html_url?: string; description?: string | null; owner?: { login?: string }; license?: { spdx_id?: string } | null }>(`repos/${name}`, t('plugins.gh.noRepository.error'));

    if ('error' in repo) return repo;

    const { id: repoId, full_name: full, html_url: url } = repo.value;

    if (typeof repoId !== 'number' || typeof full !== 'string' || typeof url !== 'string') return { error: t('plugins.release.noRepository.error', { repository: name }) };

    const release = await this.#api<{ tag_name?: string; draft?: boolean; prerelease?: boolean; published_at?: string; assets?: { name?: string }[] }>(
      tag === undefined ? `repos/${full}/releases/latest` : `repos/${full}/releases/tags/${encodeURIComponent(tag)}`,
      tag === undefined ? t('plugins.release.none.error', { repository: full }) : t('plugins.release.noRelease.error', { repository: full, tag }),
    );

    if ('error' in release) return release;

    const { tag_name: tagName = '', draft, prerelease, assets = [] } = release.value;
    const version = /^v(\d+\.\d+\.\d+)$/.exec(tagName)?.[1];

    if (version === undefined) return { error: t('plugins.release.badTag.error', { repository: full, tag: tagName }) };
    if (draft === true || prerelease === true) return { error: t('plugins.release.draft.error', { repository: full, tag: tagName }) };

    const zips = assets.map((asset) => asset.name ?? '').filter((asset) => asset.endsWith(`-${version}.zip`) && PLUGIN_ID.test(asset.slice(0, -`-${version}.zip`.length)));

    if (zips.length !== 1 || !assets.some((asset) => asset.name === 'checksums.txt')) {
      return { error: t('plugins.release.files.error', { repository: full, tag: tagName, version }) };
    }

    const zip = zips[0]!;
    const id = zip.slice(0, -`-${version}.zip`.length);

    if (this.deps.includes?.(id) === true) return { error: includedRefusal(id) };

    const commit = await this.#commit(full, tagName);

    if ('error' in commit) return commit;

    const pinned = this.deps.entry(id)?.['release'] as Partial<ReleasePin> | undefined;

    if (pinned !== undefined && pinned.repoId !== repoId) {
      return { error: t('plugins.release.otherSource.error', { plugin: id, repository: pinned.repository!, url }) };
    }

    const listing = await this.#listing(id, repoId);

    if ('error' in listing) return listing;

    let folder: string;

    try {
      folder = mkdtempSync(join(ownFolder(this.deps.home, 'staging'), 'release-'));
    } catch (error) {
      return { error: (error as Error).message };
    }

    let staged: Got<{ sha256: string; manifest: PluginManifest; inventory: InventoryFile[] }>;
    let verified: Awaited<ReturnType<typeof verifyScan>> | null;

    try {
      staged = await this.#stage(folder, full, tagName, zip, id);
      verified = 'error' in staged || !listing.value.listed ? null : await verifyScan(this.deps.exec, { zip: join(folder, 'download', zip), repo: full, tag: tagName, commit: commit.value, sha256: staged.value.sha256 }, this.deps.policy ?? SCAN_POLICY);
    } catch (error) {
      rmSync(folder, { recursive: true, force: true });
      return { error: t('plugins.release.notStaged.error', { why: (error as Error).message }) };
    }

    const failed = 'error' in staged ? staged.error : verified !== null && 'error' in verified ? verified.diagnostic === undefined ? verified.error : t('plugins.release.ghSaid.error', { why: verified.error, output: verified.diagnostic }) : null;

    if ('error' in staged || failed !== null) {
      rmSync(folder, { recursive: true, force: true });
      return { error: t('plugins.release.failedAt.error', { why: failed!, url, tag: String(encodeURIComponent(tagName)) }) };
    }

    const read = readInstall(this.deps.home, id);
    const record = read === null || 'error' in read ? null : read;
    const sha256 = staged.value.sha256;
    // The pin, else this computer's install, of the same tag, whose commit or zip is not the one staged: a moved tag or a swapped asset.
    const before = [pinned === undefined ? null : { ...pinned, since: 'pinned' as const }, record === null ? null : { ...record.release, since: 'install' as const }].find((one) => one?.tag === tagName && (one.commit !== commit.value || one.sha256 !== sha256));
    const changed = before == null ? null : { commit: String(before.commit), sha256: String(before.sha256), since: before.since };

    return {
      value: {
        token: createHash('sha256').update(`${folder}:${this.deps.now()}`).digest('hex').slice(0, 32),
        pin: { repository: url, repoId, tag: tagName, commit: commit.value, sha256 },
        manifest: staged.value.manifest,
        warnings: unknownManifestKeys(staged.value.manifest),
        owner: repo.value.owner?.login ?? full.split('/')[0]!,
        description: repo.value.description ?? null,
        publishedAt: release.value.published_at ?? null,
        license: licenseOf(repo.value.license),
        inventory: staged.value.inventory,
        installed: record?.source === 'release' ? record.release.tag : null,
        changed,
        listed: listing.value.listed,
        scan: verified !== null && 'scan' in verified ? verified.scan : null,
        reports: listing.value.listed ? listing.value.reports : null,
        folder,
        files: join(folder, 'files'),
      },
    };
  }

  /**
   * Whether the plugin index lists repository `repoId` (design § 3.4), with a listed plugin's open reports; where the index cannot be read,
   * an install whose record says listed keeps the listed rule, and any other waits.
   */
  async #listing(id: string, repoId: number): Promise<Got<{ listed: false } | { listed: true; reports: { open: number; url: string } | null }>> {
    const entries = await this.deps.index.entries();

    if ('error' in entries) {
      const read = readInstall(this.deps.home, id);

      return read !== null && !('error' in read) && read.release.listed && read.release.repoId === repoId ? { value: { listed: true, reports: null } } : { error: t('plugins.release.retry.error', { why: sentence(entries.error) }) };
    }

    const entry = entries.value.find((one) => one.repoId === repoId);

    if (entry === undefined) return { value: { listed: false } };

    const view = await this.deps.index.read();
    const reports = 'error' in view ? null : (view.value.reports?.[entry.id] ?? null);

    return { value: { listed: true, reports } };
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
      if (statSync(join(download, zip)).size > LIMITS.zipBytes) return { error: t('plugins.release.zipTooLarge.error', { file: zip, max: LIMITS.zipBytes }) };
      if (statSync(join(download, 'checksums.txt')).size > 64 * 1024) return { error: t('plugins.release.sumsTooLarge.error') };
      bytes = readFileSync(join(download, zip));
      sums = readFileSync(join(download, 'checksums.txt'), 'utf8');
    } catch (error) {
      return { error: t('plugins.release.notDownloaded.error', { why: (error as Error).message }) };
    }

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const listed = sums.split(/\r?\n/).map((line) => /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line)).find((line) => line?.[2] === zip)?.[1]?.toLowerCase();

    if (listed === undefined) return { error: t('plugins.release.notInSums.error', { file: zip }) };
    if (listed !== sha256) return { error: t('plugins.release.badSum.error', { file: zip, sum: sha256, listed }) };

    let extracted: ReturnType<typeof extractArchive>;

    try {
      extracted = extractArchive(join(download, zip), join(folder, 'files'));
    } catch (error) {
      return { error: error instanceof ArchiveError ? t('plugins.release.badArchive.error', { file: zip, why: error.message }) : t('plugins.release.notExtracted.error', { file: zip, why: (error as Error).message }) };
    }

    const manifest = parseManifest(extracted.manifest, join(folder, 'files'));

    if ('error' in manifest) return { error: sentence(manifest.error) };
    if (manifest.value.id !== id) return { error: t('plugins.release.otherPlugin.error', { file: zip, plugin: manifest.value.id, named: id }) };

    return { value: { sha256, manifest: manifest.value, inventory: inventoryOf(join(folder, 'files')) } };
  }

  /**
   * Repository `name` (`owner/name`) as Browse shows an added one, read with this environment's gh: available where its latest release is a
   * plugin release, with its plugin's ID from the zip's name; otherwise why not, with what was read.
   */
  async added(name: string): Promise<AddedPlugin> {
    const url = `https://github.com/${name}`;
    const none = { repository: name, url, id: null, description: null, owner: null, license: null, latest: null };
    const repo = await this.#api<{ full_name?: string; html_url?: string; description?: string | null; owner?: { login?: string }; license?: { spdx_id?: string } | null; archived?: boolean; disabled?: boolean }>(`repos/${name}`, t('plugins.gh.noRepository.error'));

    if ('error' in repo) return { ...none, available: repo.error };

    const full = repo.value.full_name ?? name;
    const known = { ...none, url: repo.value.html_url ?? url, description: repo.value.description ?? null, owner: repo.value.owner?.login ?? null, license: licenseOf(repo.value.license) };

    if (repo.value.disabled === true) return { ...known, available: t('plugins.release.disabled.note') };
    if (repo.value.archived === true) return { ...known, available: t('plugins.release.archived.note') };

    const release = await this.#api<{ tag_name?: string; published_at?: string; assets?: { name?: string }[] }>(`repos/${full}/releases/latest`, t('plugins.release.none.error', { repository: full }));

    if ('error' in release) return { ...known, available: release.error };

    const tag = release.value.tag_name ?? '';
    const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
    const assets = (release.value.assets ?? []).map((asset) => asset.name ?? '');
    const zips = version === undefined ? [] : assets.filter((asset) => asset.endsWith(`-${version}.zip`) && PLUGIN_ID.test(asset.slice(0, -`-${version}.zip`.length)));
    const latest = { tag, publishedAt: release.value.published_at ?? null };

    if (zips.length !== 1 || !assets.includes('checksums.txt')) {
      return { ...known, latest, available: t('plugins.release.latestNotPlugin.note', { tag }) };
    }

    return { ...known, latest, id: zips[0]!.slice(0, -`-${version}.zip`.length), available: true };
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
  async install(token: string, { pinOnly = false, everywhere = false } = {}): Promise<{ done: boolean; message: string; others: EnvironmentInstall[] } | { refused: string }> {
    const staged = this.#staged;

    if (staged === null || staged.token !== token) return { refused: t('plugins.release.inspectAgain.error') };

    this.#staged = null;

    const result = await (pinOnly ? this.#pin(staged) : this.#serial(() => this.#install(staged)));
    const others = result.done && everywhere ? await this.deps.others(staged.manifest.id, staged.pin) : [];

    return { ...result, others };
  }

  /** Runs `work` once the installs before it have ended. */
  #serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#installing.then(work, work);

    this.#installing = run.catch(() => {});
    return run;
  }

  /** Set release pin: pins the staged release beside the development folder, which this computer keeps running; nothing is installed here. */
  async #pin(staged: StagedRelease): Promise<{ done: boolean; message: string }> {
    const { id } = staged.manifest;
    const entry = this.deps.entry(id);

    rmSync(staged.folder, { recursive: true, force: true });
    if (entry?.['path'] === undefined) return { done: false, message: t('plugins.release.noFolder.error', { plugin: id }) };

    const failed = await this.deps.writeEntry(id, { ...entry, release: staged.pin });

    if (failed !== null) return { done: false, message: t('plugins.release.pinNotSaved.error', { why: failed }) };

    const refused = await this.deps.activate();

    return { done: true, message: `${t('plugins.release.pinned.status', { tag: staged.pin.tag })}${refused === null ? '' : ` ${t('settings.notInForce.error', { why: refused })}`}` };
  }

  /**
   * Another environment's "Also update my other environments": installs pin `pin` of plugin `id` as Update here does, only where settings.json
   * here pins `id` from the same repository, this computer runs the release, and the tag and zip are still the ones pinned.
   */
  async installPin(id: string, pin: ReleasePin): Promise<{ done: boolean; message: string }> {
    const early = this.#refusal(id, pin);

    if (early !== null) return { done: false, message: early };

    return this.#serial(async () => {
      const staged = await this.#prepare(pin.repository, pin.tag);

      if ('error' in staged) return { done: false, message: staged.error };

      // Settings or the source may have changed while the release downloaded.
      const refused = this.#refusal(id, pin) ?? (staged.value.manifest.id !== id || staged.value.pin.commit !== pin.commit || staged.value.pin.sha256 !== pin.sha256 ? t('plugins.release.changedSincePin.error', { tag: pin.tag }) : null);

      if (refused !== null) {
        rmSync(staged.value.folder, { recursive: true, force: true });
        return { done: false, message: refused };
      }

      return this.#install(staged.value);
    });
  }

  /** Why another environment's install of pin `pin` of plugin `id` is refused here, or null. */
  #refusal(id: string, pin: ReleasePin): string | null {
    if (this.deps.includes?.(id) === true) return includedRefusal(id);

    const entry = this.deps.entry(id);
    const pinned = entry?.['release'];

    if (!PLUGIN_ID.test(id) || !isReleasePin(pinned) || pinned.repoId !== pin.repoId) return t('plugins.release.notPinned.error', { plugin: id, repository: pin.repository });

    const read = readInstall(this.deps.home, id);
    const source = read === null || 'error' in read ? (entry?.['path'] === undefined ? 'release' : 'development') : read.source;

    return source === 'development' ? t('plugins.release.runsFolder.error', { plugin: id }) : null;
  }

  /** Install and turn on's work for `staged`, as {@link install} describes. */
  async #install(staged: StagedRelease): Promise<{ done: boolean; message: string }> {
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
      return { done: false, message: t('plugins.release.notMoved.error', { folder: shownFolder(id, sha256), why: (error as Error).message }) };
    } finally {
      rmSync(staged.folder, { recursive: true, force: true });
    }

    const changes = inventoryChanges(folder, staged.inventory);

    if (changes !== null) return failed(t('plugins.release.filesDiffer.error', { changes }));

    const record: InstallRecord = {
      id,
      source: 'release',
      release: {
        ...staged.pin,
        folder: shownFolder(id, sha256),
        inventory: staged.inventory,
        listed: staged.listed,
        installedAt: this.deps.now(),
        ...(staged.scan === null ? {} : { scan: staged.scan }),
        shown: { owner: staged.owner, description: staged.description, publishedAt: staged.publishedAt, license: staged.license },
      },
    };

    try {
      writeInstall(home, id, record);
    } catch (error) {
      return failed(t('plugins.release.nothingInstalled.error', { why: endSentence(t('plugins.release.recordNotWritten.error', { why: (error as Error).message })) }));
    }

    const { off: _off, ...kept } = before.entry ?? {};
    const pinFailed = await this.deps.writeEntry(id, { ...kept, release: staged.pin });

    if (pinFailed !== null) {
      const record = this.#writeRecord(id, before.record);

      // A record not written back still names the new folder, which stays.
      return record === null
        ? failed(t('plugins.release.pinNotSavedRestored.error', { why: pinFailed, record: says(before.record) }))
        : { done: false, message: t('plugins.release.pinNotSavedRecord.error', { why: pinFailed, cause: record, tag }) };
    }

    const refused = await this.deps.activate();
    const cause = refused === null ? this.deps.failure(id) : t('settings.notInForce.error', { why: refused });

    if (cause === null) {
      // The previous release's folder, and one set aside, go.
      for (const name of readdirSync(installsFolder(home, id))) {
        if (name !== sha256 && /^[0-9a-f]{64}(\.replaced-\d+)?$|^install\.json\.new$/.test(name)) rmSync(join(installsFolder(home, id), name), { recursive: true, force: true });
      }

      // The update check of the release before no longer holds.
      this.#checked.delete(id);
      return { done: true, message: t('plugins.release.on.status', { tag }) };
    }

    const started = t('plugins.release.startFailed.error', { tag, why: sentence(cause) });
    const recordBack = this.#writeRecord(id, before.record);
    const entryBack = await this.deps.writeEntry(id, before.entry);

    if (recordBack !== null || entryBack !== null) {
      const message = t('plugins.release.notRestored.error', { started, why: [recordBack === null ? '' : t('plugins.release.recordNotBack.error', { why: recordBack }), entryBack === null ? '' : t('plugins.release.settingsNotBack.error', { why: entryBack })].join(' ').trim() });

      // A record not written back still names the new folder, which stays.
      return recordBack === null ? failed(message) : { done: false, message };
    }

    // What ran here before: the release recorded, the development folder, or nothing.
    const previous =
      before.record?.source === 'release' && before.entry?.['release'] !== undefined ? before.record.release.tag : before.entry?.['path'] !== undefined ? t('plugins.release.theFolder.label') : null;
    const again = (await this.deps.activate()) ?? (previous === null ? null : this.deps.failure(id));

    if (previous === null) return failed(t(before.entry === undefined ? 'plugins.release.takenOut.error' : 'plugins.release.settingsBack.error', { started }));

    if (before.entry?.['off'] === true) return failed(t('plugins.release.restoredOff.error', { started, previous }));

    return failed(again === null ? t('plugins.release.restored.error', { started, previous }) : t('plugins.release.restartFailed.error', { started, previous, why: sentence(again) }));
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

  /**
   * The update check of each plugin in `pinned`, by the release this computer installed, else the pin: from its repository's latest release
   * only, which leaves out drafts and prereleases. `id` checks that plugin now; without it, a plugin checked in the last day keeps its answer.
   */
  async updates(pinned: { id: string; release: ReleasePin }[], id?: string): Promise<PluginUpdate[]> {
    const now = this.deps.now();
    const due = pinned.filter((one) => (id === undefined ? now - (this.#checked.get(one.id)?.at ?? -Infinity) >= DAY_MS : one.id === id));

    await Promise.all(due.map(async (one) => this.#checked.set(one.id, { at: now, update: { id: one.id, ...(await this.#update(one.id, one.release)) } })));
    return pinned.flatMap((one) => [this.#checked.get(one.id)?.update ?? []].flat());
  }

  /** Whether `release`'s repository has a newer latest release, which for a listed plugin passes inspection; or why none is offered. */
  async #update(id: string, { repository, repoId, tag, commit }: ReleasePin): Promise<Omit<PluginUpdate, 'id'>> {
    const name = repositoryName(repository)!;
    const latest = await this.#api<{ tag_name?: string }>(`repos/${name}/releases/latest`, t('plugins.release.none.error', { repository: name }));

    if ('error' in latest) return { latest: null, note: t('plugins.update.checkFailed.note', { why: latest.error }) };

    const newer = compareTags(latest.value.tag_name ?? '', tag);

    if (newer === null) return { latest: null, note: t('plugins.update.notPlugin.note', { repository: name, tag: latest.value.tag_name ?? '' }) };
    if (newer > 0) {
      const listing = await this.#listing(id, repoId);

      if ('error' in listing) return { latest: null, note: t('plugins.update.checkFailed.note', { why: listing.error }) };
      if (!listing.value.listed) return { latest: latest.value.tag_name!, note: null };

      const staged = await this.#prepare(repository, latest.value.tag_name!);

      if ('error' in staged) return { latest: null, note: t('plugins.update.notOffered.note', { tag: latest.value.tag_name!, why: staged.error }) };
      rmSync(staged.value.folder, { recursive: true, force: true });
      return { latest: latest.value.tag_name!, note: null };
    }
    if (newer < 0) return { latest: null, note: null };

    const now = await this.#commit(name, tag);

    if ('error' in now) return { latest: null, note: t('plugins.update.checkFailed.note', { why: now.error }) };
    return { latest: null, ...(now.value === commit ? { note: null } : { note: t('plugins.update.changed.note', { tag }), changed: true as const }) };
  }

  /** Use development folder or Use release on a plugin's page: records the source this computer runs and starts it; why it does not run, or null. */
  use(id: string, source: InstallRecord['source']): Promise<string | null> {
    return this.#serial(() => this.#use(id, source));
  }

  async #use(id: string, source: InstallRecord['source']): Promise<string | null> {
    const record = readInstall(this.deps.home, id);

    if (record === null || 'error' in record) return t('plugins.release.installFirst.error');
    if (source === 'development' && this.deps.entry(id)?.['path'] === undefined) return t('plugins.release.noFolderNamed.error');

    const recorded = this.#writeRecord(id, { ...record, source });

    if (recorded !== null) return t('plugins.release.recordNotWritten.error', { why: recorded });

    const refused = await this.deps.activate();

    return refused === null ? this.deps.failure(id) : t('settings.notInForce.error', { why: refused });
  }
}

/** A repository's license as GitHub reports it, by its SPDX ID; null for none, or one GitHub could not name (`NOASSERTION`). */
const licenseOf = (license: { spdx_id?: string } | null | undefined): string | null => (typeof license?.spdx_id === 'string' && license.spdx_id !== 'NOASSERTION' ? license.spdx_id : null);

const sentence = (text: string): string => endSentence(text.charAt(0).toUpperCase() + text.slice(1));

/** A day, the least time between two update checks of Settings › Plugins. */
const DAY_MS = 24 * 60 * 60_000;

/** Whether tag `a` is a later version than `b` (above 0), the same (0) or earlier (below 0); null where either is not v<x.y.z>. */
function compareTags(a: string, b: string): number | null {
  const [x, y] = [a, b].map((tag) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)?.slice(1).map(Number));

  if (x === undefined || y === undefined) return null;
  return x.map((part, at) => part - y[at]!).find((difference) => difference !== 0) ?? 0;
}

const says = (record: InstallRecord | null): string => (record === null ? t('plugins.release.recordNone.note') : t('plugins.release.recordSays.note', { tag: record.release.tag }));
