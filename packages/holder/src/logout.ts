import { runFile } from './processes/tree.js';
import type { RunFile } from './processes/tree.js';

/** How often a process checks that the macOS login session it was started in still runs. */
export const LOGOUT_CHECK_MS = 2_000;

export interface LogoutDeps {
  uid: number;
  run: RunFile;
  /** `process.kill`, which with signal 0 only tests for a process. */
  kill(pid: number, signal: 0): unknown;
  checkMs: number;
}

/** The pid of the user's `loginwindow`, which runs for as long as that user is logged in to the desktop; null when `ps` lists none. */
async function loginWindow({ run, uid }: LogoutDeps): Promise<number | null> {
  // `uid` is the effective user: the real user of every loginwindow is root.
  const { stdout } = await run('/bin/ps', ['-axo', 'pid=,uid=,comm='], 30_000);

  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(?:.*\/)?loginwindow\s*$/.exec(line);

    if (match !== null && Number(match[2]) === uid) {
      return Number(match[1]);
    }
  }

  return null;
}

/**
 * Calls `loggedOut` once the user logs out of the macOS desktop this process was started in. macOS leaves a detached process running after a
 * logout, but without the login session's services, such as the Keychain and certificate checks, and a later login does not give them back. So
 * Volant Code stops at logout, as Windows makes it do (operator decision, 2026-12-28). Switching users and locking the screen are no logout.
 * Does nothing on another system, nor in a process started outside the desktop, such as over SSH.
 */
export async function onLogout(platform: NodeJS.Platform, loggedOut: () => void, log: (line: string, level: 'warn') => void, options: Partial<LogoutDeps> = {}): Promise<void> {
  const deps: LogoutDeps = { uid: process.getuid?.() ?? -1, run: runFile, kill: (pid, signal) => process.kill(pid, signal), checkMs: LOGOUT_CHECK_MS, ...options };

  if (platform !== 'darwin' || (await deps.run('/bin/launchctl', ['managername'], 30_000)).stdout.trim() !== 'Aqua') {
    return;
  }

  const pid = await loginWindow(deps);

  if (pid === null) {
    log('The loginwindow process of this macOS login was not found, so Volant Code will not stop when you log out.', 'warn');
    return;
  }

  const timer = setInterval(() => {
    try {
      deps.kill(pid, 0);
    } catch (error) {
      // EPERM is the usual answer while loginwindow runs, since its real user is root.
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
        clearInterval(timer);
        loggedOut();
      }
    }
  }, deps.checkMs);

  timer.unref();
}
