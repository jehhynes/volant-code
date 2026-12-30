// Follow main: once this server runs, it tells the paired environments its commit, and when one of them tells its own, at start and every hour, it
// installs what its checkout pulls from origin's main. A message names only a commit, so another environment never chooses what is installed here.
// Operator decisions 2026-12-24: it hears of a push at once, through the pairing and not by polling; it installs without asking; and it never
// replaces a build that is not on main, which is one under test, nor touches a checkout with work in it.
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginPorts } from '@volant/core';
import { Commands } from './commands.js';
import type { Outcome } from './commands.js';

/** How often it checks without a message, for one that never came. */
export const CHECK_MS = 60 * 60_000;

const GIT_MS = 60_000;
const INSTALL_MS = 120_000;
const NPM_MS = 15 * 60_000;

const MAIN = 'refs/remotes/origin/main';

/** Whether a build carries the file or is made by it: documentation is not, except the skills and the guide they hold (apps/server/carried.cjs). */
export function changesBuild(path: string): boolean {
  if (path.startsWith('skills/') || path === 'docs/guide/plugins.md') return true;
  return !path.endsWith('.md') && !/^(docs|\.agents|\.claude|\.github)\//.test(path);
}

/** The end of what a failed command wrote, for a notice. */
const lastLines = ({ output }: Outcome): string => output.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '').slice(-5).join(' ').slice(-500);

/** A failure the bell shows. */
class Failed extends Error {}

export class Follow {
  #timer: NodeJS.Timeout | null = null;
  /** The check that runs, and whether a message came meanwhile, which causes one more. */
  #checking: Promise<void> | null = null;
  #toldMeanwhile = false;
  /** Fetches that failed in a row. */
  #failedFetches = 0;
  /** The build this instance installed, which the server restarts onto. */
  #installed: { build: string; commit: string; at: Date } | null = null;
  #stopped = false;

  constructor(
    private readonly ports: Pick<PluginPorts, 'environments' | 'log' | 'notice' | 'run' | 'server'>,
    private readonly commands = new Commands(),
  ) {
    ports.environments.received((_machine, data) => void this.#told(data));
  }

  start(): void {
    this.#timer = setInterval(() => void this.check(), CHECK_MS);
    this.#timer.unref();
    void this.#announce();
    void this.check();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.commands.stop();
    await this.#checking;
  }

  /** Tells the paired environments the commit this server runs. One that holds it already does nothing, so the messages end by themselves. */
  async #announce(): Promise<void> {
    const commit = this.ports.server.source?.commit;

    if (commit == null) return;

    for (const { machine, error } of await this.ports.environments.send({ commit })) {
      if (error !== null) this.ports.log.info(`${machine} was not told of ${commit.slice(0, 9)}: ${error}`);
    }
  }

  async #told(data: unknown): Promise<void> {
    const commit = (data as { commit?: unknown } | null)?.commit;
    const source = this.ports.server.source;

    // Checked before git gets it as an argument.
    if (typeof commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(commit) || this.#stopped) return;
    if (source !== null && source.commit !== null && (await this.#holds(source.checkout, source.commit, commit).catch(() => false))) return;
    await this.check(true);
  }

  /** Installs main when it has moved; `told` when another environment said so, which shows the network is up. */
  check(told = false): Promise<void> {
    if (this.#stopped) return Promise.resolve();

    if (this.#checking !== null) {
      this.#toldMeanwhile ||= told;
      return this.#checking;
    }

    this.#checking = (async () => {
      for (let because = told; ; because = true) {
        this.#toldMeanwhile = false;
        await this.#checkOnce(because);
        if (!this.#toldMeanwhile || this.#stopped) return;
      }
    })().finally(() => (this.#checking = null));
    return this.#checking;
  }

  async #checkOnce(told: boolean): Promise<void> {
    try {
      const notice = await this.#follow(told);

      if (notice !== undefined) this.ports.notice(notice);
    } catch (error) {
      if (this.#stopped) return;
      this.ports.log.warn((error as Error).message);
      // Any other, such as the server's refusal while it restarts, leaves the notice as it is.
      if (error instanceof Failed) this.ports.notice(error.message);
    }
  }

  /** One check: what the bell then shows, null for nothing, or undefined to leave it as it is. */
  async #follow(told: boolean): Promise<string | null | undefined> {
    const { source, build, installedBuild } = this.ports.server;

    if (source === null) return 'This server was not built from source, so there is no checkout to update.';

    const { checkout, commit } = source;

    if (!existsSync(checkout)) return `The checkout this server was built from is gone: ${checkout}. Build and install main from another checkout.`;

    const fetched = await this.#git(checkout, 'fetch', 'origin', 'main');

    if (fetched.code !== 0) {
      // A laptop briefly offline stays quiet.
      if (++this.#failedFetches < 2 && !told && fetched.code !== null) return undefined;
      return `Main could not be fetched in ${checkout}: ${lastLines(fetched)}`;
    }

    this.#failedFetches = 0;

    const main = (await this.#git(checkout, 'rev-parse', MAIN)).stdout.trim();

    if (commit === null || !(await this.#holds(checkout, main, commit))) {
      // A branch's build that holds all of main misses nothing.
      return commit !== null && (await this.#holds(checkout, commit, main)) ? null : 'This server runs a build that is not on main, so Follow main does not update the server. To get updates again, install main.';
    }

    const installed = installedBuild();
    const own = this.#installed !== null && this.#installed.build === installed ? this.#installed : null;

    if (own === null && this.#replaces(installed, build)) return OTHER_BUILD;

    const changed = await this.#git(checkout, 'diff', '--name-only', '--no-renames', own?.commit ?? commit, main);

    if (!changed.stdout.split('\n').some((path) => path !== '' && changesBuild(path))) {
      return own === null ? null : `The build installed at ${own.at.toLocaleTimeString()} has not started. See the server log.`;
    }

    const unfit = await this.#unfit(checkout, main);

    if (unfit !== null) return `Main has new commits, but ${checkout} ${unfit}, so the checkout was not updated.`;

    return this.ports.run('main is being installed', () => this.#install(checkout, main, installed));
  }

  /** Whether another build than the running one is installed and waits for the server to be quiet. */
  #replaces(installed: string | null, running: string): boolean {
    return installed !== null && installed !== running;
  }

  /** Why the checkout is left alone, or null. */
  async #unfit(checkout: string, main: string): Promise<string | null> {
    if ((await this.#git(checkout, 'symbolic-ref', '--short', '-q', 'HEAD')).stdout.trim() !== 'main') return 'is not on its main branch';

    // Also where Git's settings hide untracked files.
    const status = await this.#git(checkout, 'status', '--porcelain', '--untracked-files=normal');

    if (status.code !== 0) throw new Failed(`Main was not installed: git status failed: ${lastLines(status)}`);
    if (status.stdout !== '') return 'has uncommitted changes';
    return (await this.#holds(checkout, main, 'HEAD')) ? null : 'has commits that are not on origin';
  }

  /** Pulls, builds and installs `main` for this server's home, while the build installed stays `installed`. */
  async #install(checkout: string, main: string, installed: string | null): Promise<string | null> {
    const { home, installedBuild } = this.ports.server;

    this.ports.log.info(`installing main at ${main.slice(0, 9)} from ${checkout}`);
    await this.#step('git merge', this.#git(checkout, 'merge', '--ff-only', '--no-overwrite-ignore', main));
    if (stalePackages(checkout)) await this.#step('npm ci', this.commands.run('npm ci', null, checkout, NPM_MS));
    await this.#step('npm run build', this.commands.run('npm run build', null, checkout, NPM_MS));

    // Work begun in the checkout during the build can be in what it built.
    const meanwhile = await this.#unfit(checkout, main);

    if (meanwhile !== null) return `Main was built, but ${checkout} now ${meanwhile}, so the build was not installed.`;

    // Someone installed another build meanwhile, such as one to test.
    if (installedBuild() !== installed) return OTHER_BUILD;

    await this.#step('the installer of the new build', this.commands.run(process.execPath, [join(checkout, 'apps', 'server', 'dist', 'install', 'server.js'), 'install', `--home=${home}`], checkout, INSTALL_MS));
    this.#installed = { build: installedBuild() ?? '', commit: main, at: new Date() };
    this.ports.log.info(`installed main at ${main.slice(0, 9)}`);
    return null;
  }

  async #step(name: string, running: Promise<Outcome>): Promise<void> {
    const outcome = await running;

    if (outcome.code === 0) return;
    if (!this.#stopped) this.ports.log.warn(`${name} failed:\n${outcome.output.slice(-4000)}`);
    throw new Failed(`Main was not installed: ${name} failed: ${lastLines(outcome)}`);
  }

  /** Whether `commit` is in the history of `tip`; false for one the checkout does not have. */
  async #holds(checkout: string, tip: string, commit: string): Promise<boolean> {
    return (await this.#git(checkout, 'merge-base', '--is-ancestor', commit, tip)).code === 0;
  }

  #git(checkout: string, ...args: string[]): Promise<Outcome> {
    return this.commands.run('git', args, checkout, GIT_MS);
  }
}

const OTHER_BUILD = 'Another build is installed. The server will restart on that build when the server finishes its current operations.';

/** Whether the checkout's packages are missing or older than its lockfile, which npm's own record of an install tells. */
function stalePackages(checkout: string): boolean {
  const changed = (file: string): number => statSync(join(checkout, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;

  return changed('node_modules/.package-lock.json') < changed('package-lock.json');
}
