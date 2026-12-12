import type { ComputerPlaces } from './places/computer.js';
import { linuxPlaces } from './places/linux.js';
import { macPlaces } from './places/macos.js';
import { windowsPlaces } from './places/windows.js';

export type { ComputerPlaces } from './places/computer.js';

/** The places New session offers on `platform` besides the home folder: Windows' drives, macOS's root and /Volumes, and elsewhere the root. */
export function computerPlaces(platform: NodeJS.Platform = process.platform): ComputerPlaces {
  return platform === 'win32' ? windowsPlaces() : platform === 'darwin' ? macPlaces() : linuxPlaces;
}
