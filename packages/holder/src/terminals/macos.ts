import { destroyTerminal } from './linux.js';
import type { PseudoTerminals } from './terminal.js';

/**
 * macOS's terminals, destroyed as Linux's are. Only the program gets SIGHUP, from node-pty, so `hangUpGroup` hangs up its process group, which
 * the program leads, as Linux does. node-pty frees them itself.
 */
export function macTerminals(hangUpGroup: (pid: number) => void = (pid) => process.kill(-pid, 'SIGHUP')): PseudoTerminals {
  return {
    close(pty) {
      if (!destroyTerminal(pty)) {
        return false;
      }

      const pid = (pty as { pid?: unknown }).pid;

      if (typeof pid === 'number' && pid > 0) {
        try {
          hangUpGroup(pid);
        } catch {
          // The group has already ended.
        }
      }

      return true;
    },
    closeAfterOutput: false,
    release: () => [],
  };
}
