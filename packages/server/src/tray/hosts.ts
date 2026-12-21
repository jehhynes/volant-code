import { linuxHost } from './hosts/linux.js';
import { windowsHost } from './hosts/windows.js';
import type { TrayIcon } from './state.js';

/** The program that draws the tray icon and its menu, run with no shell, speaking JSON lines on stdin and stdout (`runTray`). */
export interface HostCommand {
  command: string;
  args: string[];
  /** Each icon state's image file in the format this host draws, in base64. */
  icons: Record<TrayIcon, string>;
}

/** This platform's tray host, or why there is none: Windows and Linux in a desktop session have one; macOS has none yet. */
export function trayHost(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): HostCommand | { unsupported: string } {
  if (platform === 'win32') {
    return windowsHost(env);
  }

  if (platform === 'linux') {
    // Without a display, as over SSH, the host could not start.
    return env['WAYLAND_DISPLAY'] || env['DISPLAY'] ? linuxHost() : { unsupported: 'no desktop session (neither WAYLAND_DISPLAY nor DISPLAY is set)' };
  }

  return { unsupported: `the tray icon works on Windows and Linux, not yet on ${platform}` };
}
