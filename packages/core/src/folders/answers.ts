import { closeSync, constants, existsSync, openSync } from 'node:fs';
import { createConnection } from 'node:net';

/** How long `answers` waits for a connection before it takes the listener for a busy one. */
export const ANSWER_TIMEOUT_MS = 2_000;

/** BSD's open(2) flag for a shared flock(2) lock, which Node's fs.constants lacks. */
const O_SHLOCK = 0x10;

/**
 * Whether another process holds the flock beside a socket file, `<name>.lock` for `<name>.sock`, as a server, a holder or a supervisor does on
 * macOS for its whole life; false when there is no such file.
 */
function flockHeld(address: string): boolean {
  const lock = address.replace(/\.sock$/, '.lock');

  if (lock === address || !existsSync(lock)) {
    return false;
  }

  try {
    closeSync(openSync(lock, constants.O_RDONLY | constants.O_NONBLOCK | O_SHLOCK));
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EAGAIN' || (error as NodeJS.ErrnoException).code === 'EWOULDBLOCK';
  }
}

/**
 * Whether a process listens on the address. A listener too busy to accept, such as a hung server, still holds it: on Windows a connection to its
 * pipe waits, for about 30 seconds and then fails with ETIMEDOUT, and on Linux one to its full socket fails at once with EAGAIN. On macOS one
 * to a full socket is refused as one to a socket file nobody listens on is, so the flock its listener holds beside it decides.
 */
export function answers(address: string, timeoutMs: number = ANSWER_TIMEOUT_MS): Promise<boolean> {
  return new Promise((done) => {
    const settle = (listening: boolean): void => {
      clearTimeout(timer);
      socket.destroy();
      done(listening);
    };
    const socket = createConnection(address, () => settle(true));
    const timer = setTimeout(() => settle(true), timeoutMs);

    socket.on('error', (error: NodeJS.ErrnoException) => settle(error.code === 'EAGAIN' || error.code === 'ETIMEDOUT' || (error.code === 'ECONNREFUSED' && flockHeld(address))));
  });
}
