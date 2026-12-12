import { describe, expect, it } from 'vitest';
import { caseKey, foldsPathCase } from '../pathCase.js';

describe('caseKey', () => {
  it('lower-cases a path on Windows and macOS, whose volumes ignore case, and keeps it on Linux', () => {
    expect(['win32', 'darwin', 'linux', 'freebsd', undefined].map(foldsPathCase)).toEqual([true, true, false, false, false]);
    expect(caseKey('/Users/Me/Repo', 'darwin')).toBe('/users/me/repo');
    expect(caseKey('C:\\Work\\Repo', 'win32')).toBe('c:\\work\\repo');
    expect(caseKey('/home/Me/Repo', 'linux')).toBe('/home/Me/Repo');
  });
});
