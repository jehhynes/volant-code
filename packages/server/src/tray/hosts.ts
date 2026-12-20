import { windowsHost } from './hosts/windows.js';
import type { TrayIcon } from './state.js';

/** The program that draws the tray icon and its menu, run with no shell, speaking JSON lines on stdin and stdout (`runTray`). */
export interface HostCommand {
  command: string;
  args: string[];
  /** Each icon state's image file in the format this host draws, in base64. */
  icons: Record<TrayIcon, string>;
}

/** This platform's tray host, or why there is none: Windows has one; Linux and macOS have none yet. */
export function trayHost(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): HostCommand | { unsupported: string } {
  return platform === 'win32' ? windowsHost(env) : { unsupported: `the tray icon works on Windows, not yet on ${platform}` };
}
