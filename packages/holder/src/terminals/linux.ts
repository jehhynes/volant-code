import type { PseudoTerminals } from './terminal.js';

/**
 * Destroys a Unix terminal: closes the master side, which hangs up the terminal and sends the program SIGHUP. False when it offers no
 * destroy.
 */
export function destroyTerminal(pty: unknown): boolean {
  const unix = pty as { destroy?: unknown } | null;

  if (typeof unix?.destroy !== 'function') {
    return false;
  }

  (unix.destroy as () => void).call(unix);

  return true;
}

/** Linux's terminals, whose hang-up reaches the terminal's whole process group, the program's children included; node-pty frees them itself. */
export const linuxTerminals: PseudoTerminals = {
  close: destroyTerminal,
  closeAfterOutput: false,
  release: () => [],
};
