import { isFolder } from './computer.js';
import type { ComputerPlaces, IsFolder } from './computer.js';

/** The file system's root, and /Volumes, which holds each mounted volume, when it is there. */
export function macPlaces(folder: IsFolder = isFolder): ComputerPlaces {
  return async () => ['/', ...((await folder('/Volumes')) ? ['/Volumes'] : [])];
}
