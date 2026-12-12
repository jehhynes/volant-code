import { existsSync } from 'node:fs';
import type { FindBash } from './bash/finder.js';
import { linuxBash } from './bash/linux.js';
import { macBash } from './bash/macos.js';
import { windowsBash } from './bash/windows.js';

/** How `platform` finds the bash that runs source commands: Git Bash on Windows, `bash` on PATH elsewhere. */
export function bashFinder(platform: NodeJS.Platform = process.platform): FindBash {
  return platform === 'win32' ? windowsBash : platform === 'darwin' ? macBash : linuxBash;
}

/** The bash that runs source commands on `platform`, which the composition root finds once and gives the source loader. */
export function findBash(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string {
  return bashFinder(platform)(env, exists);
}
