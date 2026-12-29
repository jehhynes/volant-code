// Volant Code's own updates: the npm registry's latest version of the package `npx volant-code` runs, checked daily while Check for updates is on,
// and its install, which runs the downloaded package's own installer.
import { t } from '@volant/shared/language/serverTexts';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Exec } from '@volant/domain/contract/harness';
import type { LogLevel } from '@volant/domain/contract/log';
import type { UpdateInfo } from '@volant/shared/routes/updateRoutes';

export const NPM_REGISTRY = 'https://registry.npmjs.org';

/** The least time between two automatic checks that succeeded. */
export const CHECK_EVERY_MS = 24 * 60 * 60_000;
/** How often a check may be due; one that failed is tried again then. */
export const CHECK_DUE_MS = 60 * 60_000;
const METADATA_MS = 10_000;
const DOWNLOAD_MS = 120_000;
const EXTRACT_MS = 60_000;
const INSTALL_MS = 60_000;

/** The registry's latest version: its package file, and the SHA-512 the file must have. */
interface Latest {
  version: string;
  tarball: string;
  integrity: string;
}

export interface UpdatesDeps {
  /** The version this server was built as. */
  version: string;
  registry: string;
  /** The system's tar. */
  tar: string;
  /** The Volant Code folder's parent, which the installer installs into. */
  home: string;
  /** Whether Check for updates is on. */
  enabled(): boolean;
  exec: Exec;
  /** What `latest` or the installed version says changed, so the bell shows it. */
  changed(): void;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/** Whether version `a`, x.y.z, is later than `b`. */
export function laterVersion(a: string, b: string): boolean {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number)) as [number[], number[]];
  const at = x.findIndex((part, index) => part !== y[index]);

  return at !== -1 && x[at]! > y[at]!;
}

export class Updates {
  #latest: Latest | null = null;
  #checkedAt: number | null = null;
  #error: string | null = null;
  /** The version an update here installed, which the server restarts onto. */
  #installed: string | null = null;
  #installing = false;
  #timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: UpdatesDeps) {}

  info(): UpdateInfo {
    return { version: this.deps.version, latest: this.#latest?.version ?? null, installed: this.#installed, checkedAt: this.#checkedAt, error: this.#error };
  }

  /** What the bell says: a version to install, or one installed that the server has yet to restart onto. */
  notice(): UpdateNotice | null {
    return this.#installed !== null ? { version: this.#installed, installed: true } : this.#latest !== null ? { version: this.#latest.version, installed: false } : null;
  }

  start(): void {
    this.#timer = setInterval(() => void this.checkDue(), CHECK_DUE_MS);
    this.#timer.unref();
    void this.checkDue();
  }

  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
  }

  /** The automatic check: none while the setting is off, or within a day of one that succeeded. Also run when settings change. */
  async checkDue(): Promise<void> {
    if (this.deps.enabled() && (this.#checkedAt === null || this.deps.now() - this.#checkedAt >= CHECK_EVERY_MS)) await this.check();
  }

  /** Asks the registry for the latest version now. The request says nothing of this computer. */
  async check(): Promise<UpdateInfo> {
    try {
      const latest = await this.#read();

      this.#latest = laterVersion(latest.version, this.#installed ?? this.deps.version) ? latest : null;
      this.#checkedAt = this.deps.now();
      this.#error = null;
    } catch (error) {
      this.#error = t('app.update.noVersion.error', { why: reason(error) });
      this.deps.log(`updates: ${this.#error}`, 'debug');
    }

    this.deps.changed();
    return this.info();
  }

  async #read(): Promise<Latest> {
    const answer = await fetch(`${this.deps.registry}/volant-code/latest`, { signal: AbortSignal.timeout(METADATA_MS) });

    if (!answer.ok) throw new Error(t('app.update.registryStatus.error', { status: String(answer.status) }));

    const { version, dist } = (await answer.json()) as { version?: unknown; dist?: { tarball?: unknown; integrity?: unknown } };

    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) || typeof dist?.tarball !== 'string' || !dist.tarball.startsWith(`${this.deps.registry}/`) || typeof dist.integrity !== 'string' || !dist.integrity.startsWith('sha512-')) {
      throw new Error(t('app.update.noPackage.error'));
    }

    return { version, tarball: dist.tarball, integrity: dist.integrity };
  }

  /**
   * Installs `version`, which the last check found: downloads its package file, checks its SHA-512, unpacks it into a new temporary folder and runs
   * its installer for this home; why not, or null. The installer checks Node.js and the release's files, and leaves the installed build after a failure.
   */
  async install(version: string): Promise<string | null> {
    const latest = this.#latest;

    if (this.#installing) return t('app.update.installing.error');
    if (latest === null || latest.version !== version) return t('app.update.notLatest.error', { version });

    this.#installing = true;

    // Outside the Volant Code folder, whose staging folder an install and a server's start clear.
    const folder = mkdtempSync(join(tmpdir(), 'volant-update-'));

    try {
      const answer = await fetch(latest.tarball, { signal: AbortSignal.timeout(DOWNLOAD_MS) });

      if (!answer.ok) throw new Error(t('app.update.registryStatus.error', { status: String(answer.status) }));

      const bytes = Buffer.from(await answer.arrayBuffer());

      if (`sha512-${createHash('sha512').update(bytes).digest('base64')}` !== latest.integrity) throw new Error(t('app.update.badSum.error'));

      writeFileSync(join(folder, 'package.tgz'), bytes);
      await this.#run(t('app.update.unpacking.label'), this.deps.tar, ['-xzf', 'package.tgz'], folder, EXTRACT_MS);
      await this.#run(t('app.update.installer.label'), process.execPath, [join(folder, 'package', 'bin.js'), 'install', `--home=${this.deps.home}`], folder, INSTALL_MS);
      this.#installed = version;
      this.#latest = null;
      this.deps.log(`updates: installed ${version}`);
      this.deps.changed();
      return null;
    } catch (error) {
      const why = t('app.update.failed.error', { version, why: reason(error) });

      this.deps.log(`updates: ${why}`, 'warn');
      return why;
    } finally {
      this.#installing = false;
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  async #run(step: string, file: string, args: string[], cwd: string, timeoutMs: number): Promise<void> {
    const result = await this.deps.exec(file, args, { cwd, timeoutMs });

    if (result.code !== 0) throw new Error(t(result.timedOut ? 'app.update.stepSlow.error' : 'app.update.stepFailed.error', { step, why: result.stderr.trim() || t('common.exit.error', { code: String(result.code) }) }));
  }
}

/** The version the bell offers, or says is installed. */
export interface UpdateNotice {
  version: string;
  installed: boolean;
}

/** `fetch` says only that it failed; its cause says why. */
const reason = (error: unknown): string => {
  const { message, cause } = error as Error;

  return cause instanceof Error && cause.message !== '' ? cause.message : message;
};
