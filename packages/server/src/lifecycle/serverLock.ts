import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { answers } from '@volant/core/folders/answers';
import { lockAddress } from '@volant/core/folders/hookFolders';
import { volantFolderOf } from '@volant/core/folders/paths';
import { PROBE_WAIT_MS, takeLock } from './processLock.js';

function listenOn(address: string): Promise<Server | null> {
  return new Promise((done, fail) => {
    const socketServer = createServer((socket) => socket.destroy());

    socketServer.once('error', (error: NodeJS.ErrnoException) => (error.code === 'EADDRINUSE' ? done(null) : fail(error)));
    socketServer.listen(address, () => {
      socketServer.unref();
      done(socketServer);
    });
  });
}

/**
 * Hold the server lock for a Volant Code folder, or null when another live process holds it. On macOS, whose busy socket can refuse a
 * connection as if nothing listened, the socket file is replaced only by the holder of the flock `server.lock` beside it, which the system
 * releases with its process; closing the socket releases the flock.
 */
export async function holdServerLock(home: string, platform: NodeJS.Platform = process.platform): Promise<Server | null> {
  const address = lockAddress(home, platform);

  if (platform !== 'win32' && platform !== 'linux') {
    return guardedListen(volantFolderOf(home), 'server', address, platform);
  }

  const held = await listenOn(address);

  if (held !== null || platform === 'win32') {
    return held;
  }

  // A socket file outlives a crashed process; remove it only when nothing answers on it.
  if (await answers(address)) {
    return null;
  }

  rmSync(address, { force: true });

  return listenOn(address);
}

/** Listens on the socket file `address` while holding the flock `name` in `folder`: null when another process holds the flock. */
export async function guardedListen(folder: string, name: string, address: string, platform: NodeJS.Platform = process.platform): Promise<Server | null> {
  mkdirSync(folder, { recursive: true });

  const guard = await takeLock(folder, name, PROBE_WAIT_MS, platform);

  if (guard === null) {
    return null;
  }

  try {
    rmSync(address, { force: true });

    const held = await listenOn(address);

    if (held === null) {
      await guard.release();
    } else {
      held.once('close', () => void guard.release());
    }

    return held;
  } catch (error) {
    await guard.release();
    throw error;
  }
}

export function releaseServerLock(lock: Server): Promise<void> {
  return new Promise((done) => lock.close(() => done()));
}
