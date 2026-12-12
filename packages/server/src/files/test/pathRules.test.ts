import { describe, expect, it } from 'vitest';
import { pathKeyOn, pathSeparators, realPathWithin, sameSpelling, sharedTempOwner } from '../pathRules.js';

describe('path rules', () => {
  it('takes a different spelling of a real path as a link only off Windows', () => {
    // A case-sensitive macOS volume can hold a link whose name differs from its target's only in case.
    expect(sameSpelling('/Users/me/Repo/src', '/Users/me/Repo/SRC', 'darwin')).toBe(false);
    expect(sameSpelling('C:\\Work\\Repo\\src', 'c:\\work\\repo\\SRC', 'win32')).toBe(true);
  });

  it('takes a real path inside a root name by name, with either slash on Windows, and leaves a match only in case to the folder identity', () => {
    expect(realPathWithin('C:\\Work\\Repo', 'C:/Work/Repo/src/', 'win32')).toBe('exact');
    expect(realPathWithin('C:\\Work\\Repo', 'C:\\Work\\Repo', 'win32')).toBe('exact');
    expect(realPathWithin('C:\\', 'C:\\Work', 'win32')).toBe('exact');
    expect(realPathWithin('\\\\host\\share', '\\\\host\\share\\Repo', 'win32')).toBe('exact');
    // A case-sensitive folder can hold `Repo` and `repo`: only their identity says whether the match in another case is the root.
    expect(realPathWithin('C:\\Work\\Repo', 'c:\\work\\repo\\src', 'win32')).toEqual({ folded: 'c:\\work\\repo' });
    expect(realPathWithin('C:\\', 'c:\\Work', 'win32')).toEqual({ folded: 'c:\\' });

    for (const outside of ['C:\\Work\\Repo2', 'C:\\Work', 'D:\\Work\\Repo']) {
      expect(realPathWithin('C:\\Work\\Repo', outside, 'win32')).toBeNull();
    }

    expect(realPathWithin('\\\\host\\share', '\\\\host\\share2\\Repo', 'win32')).toBeNull();

    for (const platform of ['darwin', 'linux'] as const) {
      expect(realPathWithin('/Users/me/Repo', '/Users/me/Repo/src', platform)).toBe('exact');
      expect(realPathWithin('/Users/me/Repo/', '/Users/me/Repo', platform)).toBe('exact');
      expect(realPathWithin('/', '/Users', platform)).toBe('exact');
      expect(realPathWithin('/Users/me/Repo', '/Users/me/Repo2', platform)).toBeNull();
      expect(realPathWithin('/Users/me/Repo', '/Users/me', platform)).toBeNull();
      // A backslash is a file name character: the root `a\b` is one folder, not `a` then `b`.
      expect(realPathWithin('/Users/me/a\\b', '/Users/me/a/b/src', platform)).toBeNull();
      expect(realPathWithin('/Users/me/a', '/Users/me/a\\b', platform)).toBeNull();
      expect(realPathWithin('/Users/me/a', '/Users/me/a/..\\x', platform)).toBe('exact');
    }

    // Linux names differ by case; a macOS volume usually ignores it, but a case-sensitive one holds both folders.
    expect(realPathWithin('/home/me/Repo', '/home/me/repo/src', 'linux')).toBeNull();
    expect(realPathWithin('/Users/me/Repo', '/Users/me/repo/src', 'darwin')).toEqual({ folded: '/Users/me/repo' });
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
