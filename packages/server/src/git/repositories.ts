import { t } from '@volant/shared/language/serverTexts';
import { basename } from 'node:path';
import { gitRefusal, nodeGit } from './command.js';
import type { Git } from './command.js';
import { isFolder, parseWorktrees } from './worktrees.js';
import type { GitWorktree } from './worktrees.js';
import { pathKeyOn } from '../db/work.js';
import type { RepoEntry } from '@volant/domain/settings/settings';

/** A repository in Settings › Repositories with its worktrees, the main worktree first, then the rest by folder name. */
export interface ListedRepository {
  name: string;
  root: string;
  worktrees: Array<GitWorktree & { main: boolean }>;
}

/** The repositories in Settings with their worktrees, and why any could not be listed. */
export interface Listed {
  repos: ListedRepository[];
  errors: Array<{ root: string; error: string }>;
}

export interface RepositoriesDeps {
  /** Settings › Repositories, in its order. */
  repos(): readonly RepoEntry[];
  git?: Git;
  now(): number;
  /** Whether a folder exists; tests replace it. */
  isFolder?(path: string): boolean;
  platform?: NodeJS.Platform;
}

/** How long a listing answers whether a folder is a worktree the browser may read, before a miss lists again. */
export const ALLOWED_MS = 30_000;

const LIST_TIMEOUT_MS = 15_000;

/** A folder's git common directory, or null with what git said. */
interface CommonRead {
  common: string | null;
  stderr: string;
}

/**
 * The worktree browser's bound: the repositories in Settings › Repositories, each listed with `git worktree list`, grouped by git's common
 * directory so two entries of one repository list once. A listing is kept {@link ALLOWED_MS} to answer whether a folder is one of their
 * worktrees, listed again once on a miss; a change of Settings' repositories drops it.
 */
export class Repositories {
  /** The kept listing, with the `#bound` of the Settings it listed. */
  #listed: { at: number; listed: Listed; bound: string } | null = null;
  /** The common-directory reads running, by folder. */
  readonly #reading = new Map<string, Promise<CommonRead>>();
  /** The listing running, with the `#bound` of the Settings it lists. */
  #listing: { promise: Promise<Listed>; bound: string } | null = null;
  /** Each folder's git common directory, which never changes for a folder. */
  readonly #common = new Map<string, string | null>();

  constructor(private readonly deps: RepositoriesDeps) {}

  /** What of Settings bounds the browser: each repository's name and folder, in order. */
  #bound(): string {
    return JSON.stringify(this.deps.repos().map(({ name, folder }) => [name, folder]));
  }

  #key(path: string): string {
    return pathKeyOn(this.deps.platform)(path);
  }

  get #git(): Git {
    return this.deps.git ?? nodeGit;
  }

  /**
   * Settings were reloaded: a kept listing of other repositories no longer bounds the browser. A reload that keeps the repositories, as of
   * another setting, keeps the listing, so a read running meanwhile is not refused when it checks again. A listing of other repositories
   * still running is no longer shared, so the next read lists Settings' repositories at once.
   */
  invalidate(): void {
    const bound = this.#bound();

    if (this.#listed !== null && this.#listed.bound !== bound) {
      this.#listed = null;
    }

    if (this.#listing !== null && this.#listing.bound !== bound) {
      this.#listing = null;
    }
  }

  /** Lists the repositories and their worktrees now; a listing already running is shared. */
  list(): Promise<Listed> {
    if (this.#listing !== null) {
      return this.#listing.promise;
    }

    const bound = this.#bound();
    const listing: Promise<Listed> = this.#list().then((listed): Listed | Promise<Listed> => {
      // Settings changed while git listed: the answer is the new Settings' listing, never the old one's.
      if (bound !== this.#bound()) {
        if (this.#listing?.promise === listing) {
          this.#listing = null;
        }

        return this.list();
      }

      this.#listed = { at: this.deps.now(), listed, bound };
      return listed;
    });

    this.#listing = { promise: listing, bound };
    void listing.finally(() => {
      if (this.#listing?.promise === listing) {
        this.#listing = null;
      }
    });
    return listing;
  }

  /** The kept listing's worktree that `wt` names, compared as the store compares paths, while the listing is under {@link ALLOWED_MS} old. */
  allowed(wt: string): string | null {
    const kept = this.#listed;

    return kept === null || this.deps.now() - kept.at >= ALLOWED_MS ? null : this.listed(wt);
  }

  /**
   * Whether the latest listing, however old, holds `wt`: what a read checks again once it has read, since only a change of Settings takes a
   * worktree out of the browser's bound meanwhile.
   */
  listed(wt: string): string | null {
    const key = this.#key(wt);

    return this.#listed?.listed.repos.flatMap((repo) => repo.worktrees).find((worktree) => this.#key(worktree.path) === key)?.path ?? null;
  }

  /** The worktree that `wt` names, as listed: from the kept listing, else from a new one; null for a folder that is none of them. */
  async resolve(wt: string): Promise<string | null> {
    const kept = this.allowed(wt);

    if (kept !== null) {
      return kept;
    }

    await this.list();
    return this.allowed(wt);
  }

  /** The name of the repository holding `path`: its main worktree's folder name, from git's common directory; null when git does not say. */
  async repoName(path: string): Promise<string | null> {
    const common = await this.#commonDir(path);

    return common === null ? null : basename(common.replace(/[\\/]\.git[\\/]?$/i, '').replace(/[\\/]+$/, ''));
  }

  /** The base Settings › Repositories names for the repository holding `path`; null for none, or for a repository no entry lists. */
  async repoBase(path: string): Promise<string | null> {
    return (await this.repoEntry(path, ({ base }) => base !== undefined && base !== ''))?.base ?? null;
  }

  /** The `repos` entry, of those `wanted` takes, whose main checkout shares its git common directory with `path`, as a linked worktree does; or null. */
  async repoEntry(path: string, wanted: (entry: RepoEntry) => boolean = () => true): Promise<RepoEntry | null> {
    const common = await this.#commonDir(path);

    if (common === null) {
      return null;
    }

    for (const entry of this.deps.repos().filter(wanted)) {
      const theirs = await this.#commonDir(entry.folder);

      if (theirs !== null && this.#key(theirs) === this.#key(common)) {
        return entry;
      }
    }

    return null;
  }

  /** The repository's name for `path` when a read already found it; null otherwise, starting no git. */
  knownRepoName(path: string): string | null {
    const common = this.#common.get(this.#key(path));

    return common === undefined || common === null ? null : basename(common.replace(/[\\/]\.git[\\/]?$/i, '').replace(/[\\/]+$/, ''));
  }

  async #commonDir(folder: string): Promise<string | null> {
    return (await this.#commonRead(folder)).common;
  }

  async #commonRead(folder: string): Promise<CommonRead> {
    const key = this.#key(folder);

    if (this.#common.has(key)) {
      return { common: this.#common.get(key)!, stderr: '' };
    }

    // A read of the same folder already running is shared, so a cold poll starts one git per folder.
    const running = this.#reading.get(key);

    if (running !== undefined) {
      return running;
    }

    const reading = this.#readCommonDir(folder, key).finally(() => this.#reading.delete(key));

    this.#reading.set(key, reading);
    return reading;
  }

  async #readCommonDir(folder: string, key: string): Promise<CommonRead> {
    const result = await this.#git(['rev-parse', '--path-format=absolute', '--git-common-dir'], folder, { timeoutMs: LIST_TIMEOUT_MS });
    const common = result.code === 0 ? result.stdout.toString('utf8').trim() || null : null;

    // A failed read, as of a folder that is not a checkout yet, is asked again next time.
    if (common !== null) {
      this.#common.set(key, common);
    }

    return { common, stderr: result.stderr };
  }

  async #list(): Promise<Listed> {
    const exists = this.deps.isFolder ?? isFolder;
    const repos: ListedRepository[] = [];
    const errors: Listed['errors'] = [];
    const seen = new Set<string>();

    for (const { name, folder } of this.deps.repos()) {
      if (!exists(folder)) {
        continue;
      }

      const { common, stderr } = await this.#commonRead(folder);

      if (common === null) {
        errors.push({ root: folder, error: gitRefusal({ stderr }, t('git.notRepository.error', { folder })) });
        continue;
      }

      if (seen.has(this.#key(common))) {
        continue;
      }

      seen.add(this.#key(common));

      const result = await this.#git(['worktree', 'list', '--porcelain'], folder, { timeoutMs: LIST_TIMEOUT_MS });

      if (result.code !== 0) {
        errors.push({ root: folder, error: t('git.worktreesUnread.error', { folder, why: result.stderr.trim() || t('common.exit.error', { code: String(String(result.code)) }) }) });
        continue;
      }

      const [main, ...rest] = parseWorktrees(result.stdout.toString('utf8'));
      const byName = (a: GitWorktree, b: GitWorktree) => basename(a.path).localeCompare(basename(b.path)) || a.path.localeCompare(b.path);

      repos.push({ name, root: main?.path ?? folder, worktrees: [...(main === undefined ? [] : [{ ...main, main: true }]), ...rest.sort(byName).map((one) => ({ ...one, main: false }))] });
    }

    return { repos, errors };
  }
}
