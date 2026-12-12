import { constants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { posix } from 'node:path';
import type { ProgramFiles, ProgramResolver } from './resolver.js';

/** An executable file. */
export const posixFiles: ProgramFiles = {
  runnable: async (path) => {
    try {
      await access(path, constants.X_OK);
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  },
  read: (path) => readFile(path, 'utf8'),
};

/** Linux and macOS: a path from `/`, a command's own name, and an executable file that runs as it is. */
export function posixResolver(platform: NodeJS.Platform, files: ProgramFiles = posixFiles): ProgramResolver {
  return {
    platform,
    path: posix,
    qualified: (file) => file.startsWith('/'),
    named: (full) => [full],
    order: (found) => [...found],
    runnable: (path) => files.runnable(path),
    launch: async (found) => ({ launch: { file: found, args: [], program: found } }),
  };
}
