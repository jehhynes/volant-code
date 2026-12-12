import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { goneFolders, isProfileFolder, sameScript, serverRunning, lockAddress, scriptFolder, withSettingsLock } from '../hookFolders.js';

describe('scriptFolder', () => {
  it('reads the Volant Code folder of each script Volant Code installs, with either slash and any case on Windows', () => {
    expect(scriptFolder('C:/Temp/vc-live-folder-a/.volant/hook.mjs', 'win32')).toBe('C:/Temp/vc-live-folder-a/.volant');
    expect(scriptFolder('C:\\Users\\me\\.volant\\hook.mjs', 'win32')).toBe('C:/Users/me/.volant');
    expect(scriptFolder('C:/Users/me/.Volant/CONTRACT.MJS', 'win32')).toBe('C:/Users/me/.Volant');
    expect(scriptFolder('/folder/me/.volant/contract.mjs', 'linux')).toBe('/folder/me/.volant');
  });

  it('reads no folder from another script or a folder not named .volant', () => {
    expect(scriptFolder('C:/Users/me/.other-tool/hook.mjs', 'win32')).toBeNull();
    expect(scriptFolder('C:/Users/me/.volant/server.js', 'win32')).toBeNull();
    expect(scriptFolder('C:/Users/me/.volant/tools/hook.mjs', 'win32')).toBeNull();
    expect(scriptFolder('C:/Users/me/my.volant/hook.mjs', 'win32')).toBeNull();
    expect(scriptFolder('/folder/me/.volant/CONTRACT.MJS', 'linux')).toBeNull();
  });

  it('reads no folder from a path that is relative on the platform', () => {
    expect(scriptFolder('./tools/.volant/hook.mjs', 'win32')).toBeNull();
    expect(scriptFolder('tools/.volant/contract.mjs', 'linux')).toBeNull();
    expect(scriptFolder('C:/Users/me/.volant/hook.mjs', 'linux')).toBeNull();
    expect(scriptFolder('/Users/me/.volant/hook.mjs', 'win32')).toBeNull();
  });
});

describe('sameScript', () => {
  it('matches either slash only on Windows and any case on Windows and macOS; elsewhere a backslash is part of a name', () => {
    expect(sameScript('C:/Temp/Home/.volant/hook.mjs', 'c:\\temp\\home\\.volant\\hook.mjs', 'win32')).toBe(true);
    expect(sameScript('/tmp/Home/.volant/hook.mjs', '/tmp/home/.volant/hook.mjs', 'linux')).toBe(false);
    expect(sameScript('/tmp/a\\b/.volant/hook.mjs', '/tmp/a/b/.volant/hook.mjs', 'linux')).toBe(false);
    expect(sameScript('/tmp/home/.volant/hook.mjs', '/tmp/home/.volant/contract.mjs', 'win32')).toBe(false);
    expect(sameScript('/Users/Me/.volant/hook.mjs', '/users/me/.volant/hook.mjs', 'darwin')).toBe(true);
    expect(sameScript('/Users/a\\b/.volant/hook.mjs', '/Users/a/b/.volant/hook.mjs', 'darwin')).toBe(false);
  });
});

describe('lockAddress', () => {
  it('names one pipe per profile on Windows, whatever the case and slashes, and a socket in the Volant Code folder elsewhere', () => {
    expect(lockAddress('C:/Users/Me', 'win32')).toBe(lockAddress('c:\\users\\me', 'win32'));
    expect(lockAddress('C:/Users/me', 'win32')).toMatch(/^\\\\\.\\pipe\\volant-[0-9a-f]{16}$/);
    expect(lockAddress('C:/Users/me', 'win32')).not.toBe(lockAddress('C:/Users/you', 'win32'));
    expect(lockAddress('/folder/me', 'linux')).toBe(join('/folder/me', '.volant', 'server.sock'));
  });
});

describe('serverRunning', () => {
  let profile: string;

  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'volant-hook-folder-'));
    mkdirSync(join(profile, '.volant'));
  });

  afterEach(() => {
    rmSync(profile, { recursive: true, force: true });
  });

  it("is true while a process holds the Volant Code folder's lock, as a starting server does before it writes server.json, and false after", async () => {
    const volantFolder = join(profile, '.volant').replaceAll('\\', '/');
    const lock = createServer((socket) => socket.destroy());

    expect(await serverRunning(volantFolder)).toBe(false);
    await new Promise<void>((done) => lock.listen(lockAddress(profile), done));
    expect(await serverRunning(volantFolder)).toBe(true);
    await new Promise((done) => lock.close(done));
    expect(await serverRunning(volantFolder)).toBe(false);
  });
});

describe('goneFolders', () => {
  const profile = 'C:/Users/me';

  it('runs the plan once to learn the folders, and returns those that no longer exist and whose server does not run, checking each once', async () => {
    const asked: string[] = [];
    let plans = 0;
    const existing = new Set(['C:/b/.volant']);
    const gone = await goneFolders(
      (stale) => {
        plans++;
        // The plan's check keeps every folder while the folders are being learned.
        expect(['C:/a/.volant', 'C:/b/.volant', 'C:/c/.volant', 'C:/a/.volant'].map(stale)).toEqual([false, false, false, false]);
      },
      async (volantFolder) => (asked.push(volantFolder), volantFolder === 'C:/c/.volant'),
      profile,
      (path) => !existing.has(path),
    );

    expect(plans).toBe(1);
    expect([...gone]).toEqual(['C:/a/.volant']);
    expect(asked.sort()).toEqual(['C:/a/.volant', 'C:/c/.volant']);
  });

  it("never returns the profile's own folder, though it is missing and its server is down", async () => {
    const own = process.platform === 'win32' ? 'c:\\users\\ME\\.volant' : `${profile}/.volant`;
    const gone = await goneFolders((stale) => [own, 'C:/a/.volant'].map(stale), async () => false, profile, () => true);

    expect([...gone]).toEqual(['C:/a/.volant']);
  });
});

describe('goneFolders on disk', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'volant-gone-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('counts a folder that is not there as gone, and one that is there as kept', async () => {
    const kept = join(root, 'kept', '.volant').replaceAll('\\', '/');
    const deleted = join(root, 'deleted', '.volant').replaceAll('\\', '/');

    mkdirSync(kept, { recursive: true });
    expect([...(await goneFolders((stale) => [kept, deleted].map(stale), async () => false, join(root, 'profile')))]).toEqual([deleted]);
  });
});

describe('isProfileFolder', () => {
  it("is true only for the profile's own Volant Code folder", () => {
    expect(isProfileFolder('C:/Users/me/.volant', 'C:/Users/me')).toBe(true);
    expect(isProfileFolder('C:/Users/me/.wip/home/.volant', 'C:/Users/me')).toBe(false);
  });
});

describe('withSettingsLock', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'volant-settings-lock-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('holds the lock file while the update runs and removes it after, even when the update throws', () => {
    const file = join(dir, 'settings.json');

    expect(withSettingsLock(file, () => existsSync(`${file}.volant-lock`))).toBe(true);
    expect(existsSync(`${file}.volant-lock`)).toBe(false);
    expect(() => withSettingsLock(file, () => { throw new Error('write failed'); })).toThrow('write failed');
    expect(existsSync(`${file}.volant-lock`)).toBe(false);
  });

  it("gives up on a lock another server holds, and takes over one a process that died left", () => {
    const file = join(dir, 'settings.json');
    const lock = `${file}.volant-lock`;

    writeFileSync(lock, '');
    expect(() => withSettingsLock(file, () => 'updated', 100)).toThrow(/another Volant Code server has held .* for over 0.1 seconds/);

    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    expect(withSettingsLock(file, () => 'updated', 100)).toBe('updated');
  });
});
