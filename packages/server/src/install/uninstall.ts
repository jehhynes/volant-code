import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { volantFolderOf } from '@volant/core/folders/paths';
import type { HolderControl } from '../sessions/holderCli.js';

export const UNINSTALL_USAGE = 'Usage: server.js uninstall [--yes] [--home=<dir>]\n';

/** How long the terminal host has to exit once asked. */
const HOLDER_EXIT_MS = 10_000;

/** What `install` and the running server put in the Volant Code folder that is program, not data; everything else there stays. */
const PROGRAM_FILES = ['web', 'included', 'holder', 'staging', 'hook.mjs', 'contract.mjs', 'agy.mjs', 'run-hidden.js', 'server.js'];

export interface UninstallDeps {
  /** The Volant Code folder's parent. */
  home: string;
  /** Whether a server is installed there. */
  installed: boolean;
  /** The terminal host, or null when none answers; `holderLocked` then says whether one runs. */
  holder(): Promise<HolderControl | null>;
  holderLocked(): Promise<boolean>;
  /** `server.js holder stop --all --yes`: ends the open sessions and the terminal host; its exit code. */
  stopSessions(): Promise<number>;
  /** The stored sessions in a turn (`workingSessions`). */
  working(): number;
  autostartOn(): Promise<boolean>;
  /** `server.js autostart on` or `off`; its exit code. */
  autostart(on: boolean): Promise<number>;
  /** Quits the tray and waits until it has; what starts it again. */
  quitTray(): Promise<() => void>;
  /** Stops the server: whether one ran, or why it still does. */
  stopServer(): Promise<{ ran: boolean } | { error: string }>;
  /** `server.js start`; its exit code. */
  startServer(): Promise<number>;
  /** Removes each harness's hook entries of this folder. */
  removeHooks(): void;
  sleep(ms: number): Promise<void>;
  out(text: string): void;
  err(text: string): void;
}

/** How many sessions `volant.db` holds in a turn, one that waits for an answer included; 0 without a database. */
export function workingSessions(database: string): number {
  if (!existsSync(database)) return 0;

  const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
  const db = new Database(database, { readOnly: true });

  try {
    return (db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE state IN ('starting', 'running', 'waiting')").get() as { count: number }).count;
  } finally {
    db.close();
  }
}

/**
 * Why a session in a turn outside the terminal host, as a Codex thread is in Codex's own daemon, keeps Volant Code from
 * being uninstalled, or null. It goes on while no server runs, so the states a stopped server left count too.
 */
function workingBusy(deps: UninstallDeps): string | null {
  const count = deps.working();

  return count === 0 ? null : `${count} session${count === 1 ? '' : 's'} outside the terminal host, such as in Codex, ${count === 1 ? 'is' : 'are'} recorded as active. If Volant Code is stopped, start Volant Code, which updates the record. Then stop each session that the web UI still shows as active.`;
}

/** Why the terminal host keeps Volant Code from being uninstalled, or null when none runs or it holds no open session. */
async function holderBusy(deps: UninstallDeps): Promise<string | null> {
  const holder = await deps.holder();

  if (holder === null) {
    return (await deps.holderLocked()) ? 'The terminal host runs but does not answer, so its open sessions are unknown.' : null;
  }

  try {
    const live = (await holder.list()).filter((one) => one.exitedAt === null).length;

    return live === 0 ? null : `${live} open session${live === 1 ? ' runs' : 's run'}. First stop the session${live === 1 ? '' : 's'}, or add --yes to end the session${live === 1 ? '' : 's'}.`;
  } catch (error) {
    return `The terminal host did not list its open sessions: ${(error as Error).message}.`;
  } finally {
    holder.close();
  }
}

/** Ends an idle terminal host, which refuses while it holds a live session, so one started since the last look is never cut off; why not, or null. */
async function endHolder(deps: UninstallDeps): Promise<string | null> {
  const busy = await holderBusy(deps);

  if (busy !== null) return busy;

  const holder = await deps.holder();

  if (holder !== null) {
    try {
      await holder.shutdown();
    } catch (error) {
      return `The terminal host did not end: ${(error as Error).message}.`;
    } finally {
      holder.close();
    }
  }

  for (let waited = 0; await deps.holderLocked(); waited += 100) {
    if (waited >= HOLDER_EXIT_MS) return `The terminal host did not exit within ${HOLDER_EXIT_MS / 1000} seconds.`;
    await deps.sleep(100);
  }

  return null;
}

/**
 * `server.js uninstall`: removes the program, the login entries and the harness hooks, and keeps the database, settings and logs. Open sessions
 * stop it unless `--yes` ends them; a turn outside the terminal host stops it either way. The supervisor, the tray and the server stop before the terminal host is asked for the last time, since any of
 * them could start a session meanwhile; what was running is started again when that then stops the uninstall. Exit codes: 0 done, 1
 * usage or none installed, 3 stopped, with nothing removed, or a file could not be removed.
 */
export async function runUninstall(rest: readonly string[], deps: UninstallDeps): Promise<number> {
  if (rest.some((argument) => argument !== '--yes')) {
    deps.err(UNINSTALL_USAGE);
    return 1;
  }

  const folder = volantFolderOf(deps.home);

  if (!deps.installed) {
    deps.err(`Volant Code is not installed in ${folder}.\n`);
    return 1;
  }

  const yes = rest.includes('--yes');

  if (yes) {
    // While the server runs, so each session's stop is recorded.
    await deps.stopSessions();
  }

  const busy = (await holderBusy(deps)) ?? workingBusy(deps);

  if (busy !== null) {
    deps.err(`${busy} Nothing was removed.\n`);
    return 3;
  }

  const autostarted = await deps.autostartOn();

  if ((await deps.autostart(false)) !== 0) {
    deps.err('Nothing was removed.\n');
    return 3;
  }

  const startTray = await deps.quitTray();
  const stopped = await deps.stopServer();

  if (yes && !('error' in stopped)) await deps.stopSessions();

  const refused = 'error' in stopped ? stopped.error : (workingBusy(deps) ?? (await endHolder(deps)));

  if (refused !== null) {
    deps.err(`${refused} Nothing was removed.\n`);
    if (!('error' in stopped) && stopped.ran) await deps.startServer();
    if (autostarted) await deps.autostart(true);
    startTray();
    return 3;
  }

  deps.removeHooks();

  try {
    for (const name of PROGRAM_FILES) {
      // Windows lets go of a program's files a moment after it exits.
      rmSync(join(folder, name), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  } catch (error) {
    deps.err(`${(error as Error).message}\nRun the command again to remove the rest.\n`);
    return 3;
  }

  deps.out(`Uninstalled Volant Code. Your work items, settings and logs are still in ${folder}. To remove them too, delete that folder. If you moved the config folder, your settings and themes are in that folder. It can contain other files, so delete only files that you know belong to Volant Code.\n`);
  return 0;
}
