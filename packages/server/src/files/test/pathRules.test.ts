import { describe, expect, it } from 'vitest';
import { pathKeyOn, pathSeparators, sameRealPath, sameSpelling, sharedTempOwner } from '../pathRules.js';

describe('path rules', () => {
  it('compares real paths in any case where the volumes ignore it, but takes a different spelling as a link only off Windows', () => {
    expect(sameRealPath('/Users/Me/Repo', '/users/me/repo', 'darwin')).toBe(true);
    expect(sameRealPath('/home/Me/repo', '/home/me/repo', 'linux')).toBe(false);
    // A case-sensitive macOS volume can hold a link whose name differs from its target's only in case.
    expect(sameSpelling('/Users/me/Repo/src', '/Users/me/Repo/SRC', 'darwin')).toBe(false);
    expect(sameSpelling('C:\\Work\\Repo\\src', 'c:\\work\\repo\\SRC', 'win32')).toBe(true);
  });

  it('keys worktree paths exactly off Windows, macOS included, dropping only a trailing slash', () => {
    expect(pathKeyOn('darwin')('/Users/me/Wt/')).toBe('/Users/me/Wt');
    expect(pathKeyOn('win32')('D:\\Work\\Wt\\')).toBe('d:/work/wt');
  });

  it('splits a path at either slash only on Windows, and names the shared temporary folder by user off Windows', () => {
    expect('a\\b/c'.split(pathSeparators('win32'))).toEqual(['a', 'b', 'c']);
    expect('a\\b/c'.split(pathSeparators('darwin'))).toEqual(['a\\b', 'c']);
    expect(sharedTempOwner('win32', 501)).toBeUndefined();
    expect(sharedTempOwner('darwin', 501)).toBe(501);
  });
});
