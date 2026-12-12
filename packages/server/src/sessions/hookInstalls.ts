import type { Exec, HarnessKind, Launch } from '@volant/domain/contract/harness';
import type { Settings } from '@volant/domain/settings/settings';
import type { Registry } from '@volant/shared/registry';
import { executableDirOnPath } from '@volant/core/exec';
import { PATH_KEY, harnessValues } from '@volant/domain/harnesses/harness';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Track } from '../activity.js';

/** How long `<sessions.nodePath> --version` may take. */
const NODE_CHECK_TIMEOUT_MS = 10_000;

/** What hook installs read: the Node.js and hooks switch, and each harness's program path. */
type HookSettings = Pick<Settings, 'sessions' | 'harnesses'>;

/** What checking Node.js and installing the harnesses' hooks reach. */
export interface HookInstallsDeps {
  harnesses: Pick<Registry<Pick<HarnessKind, 'program' | 'settings' | 'installHooks' | 'removeHooks'>>, 'all'>;
  settings(): HookSettings;
  exec: Exec;
  /**
   * The launch of each harness's program that detection found, whose folder starts the PATH its sessions get; null until it finds one, and a
   * harness's hooks wait for it, so a trust never runs an unresolved command.
   */
  launch(harness: string): Launch | null;
  track: Track;
  /** The errors changed, so the web page needs a new snapshot. */
  changed(): void;
  log(line: string, level?: LogLevel): void;
}

/** Checks that `sessions.nodePath` runs and installs each harness's hooks, at the start and when settings change, and keeps their errors. */
export class HookInstalls {
  /** Each harness's hook error from its last install, by its ID. */
  private hookErrors: Record<string, string | null> = {};
  /** Why `sessions.nodePath` cannot run, which the hooks and session reports need; shown with the hook errors. */
  private nodeError: string | null = null;
  /** Counts Node.js checks, so only the latest one sets `nodeError`. */
  private nodeChecks = 0;
  /** Each harness's latest hook install; installs of one harness run in turn, so an older result never replaces a newer one. */
  private readonly installs = new Map<string, Promise<void>>();
  /** The harnesses whose hooks this server installed, whose entries it removes when it stops for good. */
  private readonly installed = new Set<string>();

  constructor(private readonly deps: HookInstallsDeps) {}

  errors(): { nodeError: string | null; hookErrors: Record<string, string | null> } {
    return { nodeError: this.nodeError, hookErrors: { ...this.hookErrors } };
  }

  async startup(): Promise<void> {
    await this.checkNode();

    if (this.deps.settings().sessions.installHooks) {
      await this.install();
    }
  }

  /** Hook commands name the Node.js, and a harness's trust may need its CLI; each change, and turning hooks on or off, applies without a server restart. */
  reload(before: HookSettings): void {
    const after = this.deps.settings();
    const programs = ({ sessions, harnesses }: HookSettings) => JSON.stringify([sessions.nodePath, ...this.deps.harnesses.all().map(([id, kind]) => harnessValues(harnesses, id)[PATH_KEY])]);
    const paths = programs(after) !== programs(before);

    if (paths) {
      this.deps.track('Node.js is being checked', () => this.checkNode());
    }

    if (after.sessions.installHooks) {
      if (!before.sessions.installHooks || paths) {
        this.deps.track('hooks are being installed', () => this.install());
      }
    } else if (before.sessions.installHooks) {
      // The hooks stay installed but their markers are no longer read, so an install error no longer applies.
      this.deps.track('hooks are being installed', () => this.clear());
    }
  }

  /**
   * Detection found a harness's program, first or elsewhere: Node.js is checked again on the PATH its sessions now get, and its hooks, whose trust
   * may run the program, are installed. Until then its hooks wait, so startup's install leaves out the harnesses detection has not found yet.
   */
  launchChanged(harness: string): void {
    this.deps.track('Node.js is being checked', () => this.checkNode());

    if (this.deps.settings().sessions.installHooks) {
      this.deps.track('hooks are being installed', () => this.install(harness));
    }
  }

  /**
   * Runs `<sessions.nodePath> --version` with the PATH each agent the server starts gets: the server's, with an absolute path's directory of that
   * agent first. A Claude background session started by an already running Claude service has that service's environment instead.
   */
  private async checkNode(): Promise<void> {
    const check = ++this.nodeChecks;
    const { sessions } = this.deps.settings();
    const { nodePath } = sessions;
    const envs = new Map<string, { agents: string[]; env: Record<string, string> }>();

    for (const [id, { program }] of this.deps.harnesses.all()) {
      const launch = this.deps.launch(id);

      if (launch === null) continue;

      const agent = program.name;
      const env = executableDirOnPath(launch.program);
      const key = JSON.stringify(env);
      envs.set(key, { agents: [...(envs.get(key)?.agents ?? []), agent], env });
    }

    const results = await Promise.all([...envs.values()].map(async ({ agents, env }) => ({ agents, result: await this.deps.exec(nodePath, ['--version'], { timeoutMs: NODE_CHECK_TIMEOUT_MS, env }) })));

    if (check !== this.nodeChecks) {
      return;
    }

    const missing = results.filter(({ result }) => result.missing).flatMap(({ agents }) => agents);
    const failed = results.find(({ result }) => !result.missing && result.code !== 0);

    if (missing.length > 0) {
      this.deps.log(`hooks: Node.js was not found at ${nodePath} for ${missing.join(' and ')}`, 'warn');
    }

    if (failed !== undefined) {
      this.deps.log(`hooks: ${nodePath} --version failed: ${failed.result.timedOut ? 'it did not finish' : failed.result.stderr.trim() || `exit code ${String(failed.result.code)}`}`, 'warn');
    }

    // The words name no path or output, since the notice reaches paired devices too; the log has them.
    this.nodeError =
      missing.length > 0
        ? /[\\/]/.test(nodePath)
          ? `Node.js was not found at the path set in Settings › Advanced, so Volant Code's hooks and session reports in ${missing.join(' and ')} cannot run. Correct the path.`
          : `Node.js was not found on the PATH ${missing.join(' and ')} get${missing.length === 1 ? 's' : ''} from the server, so Volant Code's hooks and session reports there cannot run. Install it, or set its path in Settings › Advanced.`
        : failed !== undefined
          ? `Node.js did not answer --version (${failed.result.timedOut ? 'it did not finish' : `exit code ${String(failed.result.code)}`}), so Volant Code's hooks and session reports may not run.`
          : null;
    this.deps.changed();
  }

  /**
   * Removes the hook entries of each harness this server installed hooks for, after any install in flight, for a server that stops for good, so
   * a test server's entries do not outlive it in the operator's CLI settings. A restart onto a new build keeps them for its successor.
   */
  async removeForGood(): Promise<void> {
    await Promise.allSettled([...this.installs.values()]);

    for (const [harness, kind] of this.deps.harnesses.all()) {
      if (!this.installed.has(harness)) {
        continue;
      }

      try {
        kind.removeHooks?.();
      } catch (error) {
        this.deps.log(`hooks: could not remove ${kind.program.name}'s hook entries: ${(error as Error).message}`, 'warn');
      }
    }
  }

  /** Clears each harness's hook error after any install in flight, so that install cannot bring its error back. */
  private async clear(): Promise<void> {
    await Promise.all(
      this.deps.harnesses.all().map(([harness]) => {
        const clear = (this.installs.get(harness) ?? Promise.resolve()).then(() => {
          delete this.hookErrors[harness];
          this.deps.changed();
        });

        this.installs.set(harness, clear);
        return clear;
      }),
    );
  }

  /** Installs the hooks of each harness whose program detection found, or only `only`'s; `launchChanged` installs another's once found. */
  private async install(only?: string): Promise<void> {
    await Promise.all(
      this.deps.harnesses.all().filter(([harness]) => only === undefined || harness === only).map(([harness, kind]) => {
        const install = (this.installs.get(harness) ?? Promise.resolve()).then(async () => {
          // Read when the install runs, after the ones before it: a path changed meanwhile is Checking again.
          if (this.deps.launch(harness) === null) return;

          this.installed.add(harness);
          const error = await kind.installHooks();

          // Logged once per new error, as each settings reload installs again.
          if (error !== null && error !== this.hookErrors[harness]) {
            this.deps.log(`hooks: ${error}`, 'warn');
          }

          this.hookErrors[harness] = error;
          this.deps.changed();
        });

        this.installs.set(harness, install.catch(() => {}));
        return install;
      }),
    );
  }
}
