import type { AutostartSystem } from '../autostart.js';
import { linuxAutostart } from './linux.js';
import { macAutostart } from './macos.js';
import { windowsAutostart } from './windows.js';

/** This platform's autostart registrations: Windows', Linux's and macOS's; null where there are none. */
export function autostartSystem(platform: NodeJS.Platform = process.platform): AutostartSystem | null {
  return platform === 'win32' ? windowsAutostart : platform === 'linux' ? linuxAutostart : platform === 'darwin' ? macAutostart : null;
}
