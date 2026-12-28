import { closeSync, constants, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answers } from '@volant/core/folders/answers';
import { lockAddress } from '@volant/core/folders/hookFolders';
import { volantFolderOf } from '@volant/core/folders/paths';
import { describe, expect, it } from 'vitest';
import { holdServerLock, releaseServerLock } from '../serverLock.js';
import { holdSupervisorLock } from '../supervise.js';
import { tempHome as makeHome } from '../../test/helpers.js';

/** A home with its Volant Code directory, as the server creates it before taking the lock. */
function tempHome(): { home: string; remove(): void } {
  const made = makeHome();

  mkdirSync(volantFolderOf(made.home), { recursive: true });

  return made;
}

describe('holdServerLock', () => {
  it('lets one holder in at a time and frees the lock on release', async () => {
    const { home, remove } = tempHome();

    try {
      const first = await holdServerLock(home);

      expect(first).not.toBeNull();
      expect(await holdServerLock(home)).toBeNull();

      await releaseServerLock(first!);

      const second = await holdServerLock(home);

      expect(second).not.toBeNull();
      await releaseServerLock(second!);
    } finally {
      remove();
    }
  });

  it('gives separate folders separate locks', async () => {
    const one = tempHome();
    const two = tempHome();

    try {
      const a = await holdServerLock(one.home);
      const b = await holdServerLock(two.home);

      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      await releaseServerLock(a!);
      await releaseServerLock(b!);
    } finally {
      one.remove();
      two.remove();
    }
  });

  it.runIf(process.platform !== 'win32' && process.platform !== 'linux')('takes the lock over the socket file a crashed server left, and leaves a held one in place, under the flock beside it', async () => {
    const { home, remove } = tempHome();

    try {
      writeFileSync(lockAddress(home), '');

      const first = await holdServerLock(home);

      expect(first).not.toBeNull();
      expect(await holdServerLock(home)).toBeNull();
      expect(await answers(lockAddress(home))).toBe(true);
      await releaseServerLock(first!);
    } finally {
      remove();
    }
  });

  it.runIf(process.platform === 'darwin')("takes the server's and the supervisor's lock while a check of the lock holds its flock shared for a moment", async () => {
    const { home, remove } = tempHome();
    const O_SHLOCK = 0x10;

    try {
      for (const [name, take] of [['server', () => holdServerLock(home)], ['supervisor', () => holdSupervisorLock(home, () => {})]] as const) {
        const check = openSync(join(volantFolderOf(home), `${name}.lock`), constants.O_RDONLY | constants.O_CREAT | O_SHLOCK, 0o600);
        const taking = take();

        setTimeout(() => closeSync(check), 20);

        const held = await taking;

        expect(held, name).not.toBeNull();
        await releaseServerLock(held!);
      }
    } finally {
      remove();
    }
  });
});
