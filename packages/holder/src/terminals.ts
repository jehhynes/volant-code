import { linuxTerminals } from './terminals/linux.js';
import { macTerminals } from './terminals/macos.js';
import type { PseudoTerminals } from './terminals/terminal.js';
import { windowsTerminals } from './terminals/windows.js';

export type { PseudoTerminals } from './terminals/terminal.js';

/** The pseudo-terminal close and release of `platform`: Windows', macOS's, and elsewhere Linux's. `hangUpGroup` replaces macOS's group hang-up in tests. */
export function pseudoTerminals(platform: NodeJS.Platform, hangUpGroup?: (pid: number) => void): PseudoTerminals {
  return platform === 'win32' ? windowsTerminals : platform === 'darwin' ? macTerminals(hangUpGroup) : linuxTerminals;
}
