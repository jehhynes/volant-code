import { isFolder } from './computer.js';
import type { ComputerPlaces, IsFolder } from './computer.js';

const DRIVES = [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => `${letter}:\\`);

/** Windows' drives that answer, C: to Z:. */
export function windowsPlaces(folder: IsFolder = isFolder): ComputerPlaces {
  return async () => {
    const found = await Promise.all(DRIVES.map((drive) => folder(drive)));

    return DRIVES.filter((_, index) => found[index]);
  };
}
