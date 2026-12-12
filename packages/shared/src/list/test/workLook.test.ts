import { describe, expect, it } from 'vitest';
import { defaultLetter, tileLetter } from '../workLook.js';

describe('tileLetter', () => {
  it('keeps up to two characters as the eye counts them, in capitals, without spaces', () => {
    expect(tileLetter('r')).toBe('R');
    expect(tileLetter('  v 2 ')).toBe('V2');
    expect(tileLetter('wmx')).toBe('WM');
    expect(tileLetter('日本語')).toBe('日本');
    expect(tileLetter('ж')).toBe('Ж');
    expect(tileLetter('👩‍💻🚀x')).toBe('👩‍💻🚀');
    expect(tileLetter('  ')).toBe('');
  });
});

describe('defaultLetter', () => {
  it('takes the first letter, else the first digit, in capitals', () => {
    expect(defaultLetter('release 4.2')).toBe('R');
    expect(defaultLetter('[bug] login loop')).toBe('B');
    expect(defaultLetter('2FA for admins')).toBe('F');
    expect(defaultLetter('#42')).toBe('4');
    expect(defaultLetter('—')).toBe('');
  });
});
