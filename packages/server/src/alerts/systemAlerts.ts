import type { LogLevel } from '@volant/domain/contract/log';
import { spawn } from 'node:child_process';
import { launchEnvironment } from '../launch.js';
import { linuxAlerts } from './notifiers/linux.js';
import { macAlerts } from './notifiers/macos.js';
import { windowsAlerts } from './notifiers/windows.js';

export { NOTIFY_SCRIPT } from './notifiers/linux.js';
export { TOAST_APP_ID, TOAST_APP_NAME, TOAST_SCRIPT, toastInput, toastXml } from './notifiers/windows.js';

/** A needs-you alert shown as a system notification: the ticket's title, why it needs the operator, and the page URL a click opens. */
export interface SystemAlert {
  workItemId: number;
  title: string;
  reason: string;
  url: string;
}

/** Shows needs-you alerts as system notifications, one per work item; `sound` lets the system play its notification sound. */
export interface SystemNotifier {
  notify(alerts: readonly SystemAlert[], sound: boolean): void;
}

/** How the notifier runs a helper program, writing `input` to its standard input: its exit code and output; rejects when it cannot start. */
export type RunHelper = (file: string, args: string[], env: NodeJS.ProcessEnv, input?: string) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export const runHelper: RunHelper = (file, args, env, input) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env, shell: false });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });

/** How the notifier starts a helper that outlives the server; calls `failed` when it cannot start. */
export type DetachHelper = (file: string, args: string[], env: NodeJS.ProcessEnv, failed: (error: Error) => void) => void;

/** Starts `file` in its own process group, unreferenced, so it outlives the server. */
export const detachHelper: DetachHelper = (file, args, env, failed) => {
  const child = spawn(file, args, { stdio: 'ignore', detached: true, env, shell: false });

  child.once('error', failed);
  child.unref();
};

/** What a platform's notifier uses to show alerts: its helper runners, the environment helpers get, and how a failing helper is logged. */
export interface NotifyTools {
  run: RunHelper;
  detach: DetachHelper;
  /** The server's environment, as given. */
  env: NodeJS.ProcessEnv;
  /** The environment a helper gets (`launchEnvironment`). */
  clean: NodeJS.ProcessEnv;
  /** Logs a helper's failing exit, or why it could not start, for the helper named `what`. */
  failed(what: string): (result: unknown) => void;
}

/** Shows alerts as one platform's system notifications; one implementation per OS. */
export type ShowAlerts = (alerts: readonly SystemAlert[], sound: boolean, tools: NotifyTools) => void;

/** This platform's notifications: Windows' toasts, Linux's notify-send and macOS's osascript; null where there are none. */
export function showAlerts(platform: NodeJS.Platform = process.platform): ShowAlerts | null {
  return platform === 'win32' ? windowsAlerts : platform === 'linux' ? linuxAlerts : platform === 'darwin' ? macAlerts : null;
}

/**
 * The notifier that runs this computer's notification helper: Windows PowerShell's WinRT toast on Windows,
 * `notify-send` on Linux, run detached, whose Open action opens the URL, and `osascript` on macOS, whose notification opens nothing. A helper that fails is
 * logged; the alert is not retried.
 */
export function systemNotifier(
  log: (line: string, level?: LogLevel) => void,
  run: RunHelper = runHelper,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  detach: DetachHelper = detachHelper,
): SystemNotifier {
  const clean = launchEnvironment(env);
  /** Logs a helper's failing exit, or why it could not start. */
  const failed = (what: string) => (result: unknown) => {
    const exit = result as { code?: unknown; stderr?: unknown } | null;
    const detail = typeof exit === 'object' && exit !== null && 'code' in exit ? `exit ${String(exit.code)}: ${String(exit.stderr).trim().slice(0, 300)}` : String(result);

    log(`system notification not shown (${what}): ${detail}`, 'warn');
  };

  const show = showAlerts(platform);
  const tools: NotifyTools = { run, detach, env, clean, failed };

  return {
    notify(alerts, sound) {
      if (alerts.length === 0) {
        return;
      }

      if (show === null) {
        log(`system notification not shown: none on ${platform}`, 'warn');
        return;
      }

      show(alerts, sound, tools);
    },
  };
}
