import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onLogout } from '../logout.js';

// `ps -axo pid=,uid=,comm=` on macOS 26 with two users logged in.
const PS = [
  '    1     0 /sbin/launchd',
  '20818   501 /System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow',
  '21493   502 /System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow',
  '21139   501 /opt/homebrew/bin/node',
  '',
].join('\n');

const failure = (code: string): Error => Object.assign(new Error(code), { code });

describe('onLogout', () => {
  /** The processes that run; loginwindow answers a signal with EPERM, as its real user is root. */
  let running: Set<number>;
  let loggedOut: ReturnType<typeof vi.fn<() => void>>;
  let log: ReturnType<typeof vi.fn<(line: string, level: 'warn') => void>>;

  const watch = (manager: { code: number; stdout: string }, ps = PS, platform: NodeJS.Platform = 'darwin'): Promise<void> =>
    onLogout(platform, loggedOut, log, {
      uid: 501,
      run: async (file) => ({ stderr: '', ...(file === '/bin/launchctl' ? manager : { code: 0, stdout: ps }) }),
      kill: (pid) => {
        throw failure(running.has(pid) ? 'EPERM' : 'ESRCH');
      },
      checkMs: 1_000,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    running = new Set([20818, 21493]);
    loggedOut = vi.fn<() => void>();
    log = vi.fn<(line: string, level: 'warn') => void>();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports the logout of this user once, and not that of another user', async () => {
    await watch({ code: 0, stdout: 'Aqua\n' });
    vi.advanceTimersByTime(60_000);
    running.delete(21493);
    vi.advanceTimersByTime(60_000);
    expect(loggedOut).not.toHaveBeenCalled();

    running.delete(20818);
    vi.advanceTimersByTime(60_000);
    expect(loggedOut).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ['over SSH', { code: 0, stdout: 'Background\n' }, 'darwin' as const],
    ['where launchctl names no session', { code: 1, stdout: '' }, 'darwin' as const],
    ['on Linux', { code: 0, stdout: 'Aqua\n' }, 'linux' as const],
  ])('does not watch in a process started %s', async (_where, manager, platform) => {
    await watch(manager, PS, platform);
    running.clear();
    vi.advanceTimersByTime(60_000);
    expect(loggedOut).not.toHaveBeenCalled();
  });

  it('warns when the login has no loginwindow process', async () => {
    await watch({ code: 0, stdout: 'Aqua\n' }, '    1     0 /sbin/launchd\n');
    running.clear();
    vi.advanceTimersByTime(60_000);
    expect(loggedOut).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
  });
});
