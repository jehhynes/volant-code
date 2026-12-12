import { describe, expect, it } from 'vitest';
import { computerPlaces } from '../places.js';
import { isFolder } from '../places/computer.js';
import { linuxPlaces } from '../places/linux.js';
import { macPlaces } from '../places/macos.js';
import { windowsPlaces } from '../places/windows.js';

/** An `IsFolder` that answers for `folders` alone, recording each path it was asked. */
function folders(...paths: string[]): { folder: (path: string) => Promise<boolean>; asked: string[] } {
  const asked: string[] = [];

  return { folder: async (path) => (asked.push(path), paths.includes(path)), asked };
}

describe('windowsPlaces', () => {
  it('offers the drives from C: to Z: that answer, in order', async () => {
    const { folder, asked } = folders('Z:\\', 'C:\\', 'E:\\');

    expect(await windowsPlaces(folder)()).toEqual(['C:\\', 'E:\\', 'Z:\\']);
    expect(asked).toHaveLength(24);
    expect(asked[0]).toBe('C:\\');
    expect(asked).not.toContain('A:\\');
  });
});

describe('macPlaces', () => {
  it('offers the root, and /Volumes when it is a folder', async () => {
    expect(await macPlaces(folders('/Volumes').folder)()).toEqual(['/', '/Volumes']);
    expect(await macPlaces(folders().folder)()).toEqual(['/']);
  });
});

describe('linuxPlaces', () => {
  it('offers the root', async () => {
    expect(await linuxPlaces()).toEqual(['/']);
  });
});

describe('computerPlaces', () => {
  it("picks Linux's off Windows and macOS, and a place list of their own for those", () => {
    expect(computerPlaces('linux')).toBe(linuxPlaces);
    expect(computerPlaces('freebsd')).toBe(linuxPlaces);
    expect(computerPlaces('darwin')).not.toBe(linuxPlaces);
    expect(computerPlaces('win32')).not.toBe(linuxPlaces);
  });
});

describe('isFolder', () => {
  it('answers true for a folder and false for a file or a missing path', async () => {
    expect(await isFolder(process.cwd())).toBe(true);
    expect(await isFolder(`${process.cwd()}/package.json`)).toBe(false);
    expect(await isFolder(`${process.cwd()}/missing-${Date.now()}`)).toBe(false);
  });
});
