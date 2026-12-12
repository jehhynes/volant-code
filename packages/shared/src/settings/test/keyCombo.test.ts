import { describe, expect, it } from 'vitest';
import { formatKeyCombo, keyComboOf, matchesKeyCombo, parseKeyCombo } from '../keyCombo.js';

const press = (code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean } = {}) => ({ code, ctrlKey: mods.ctrl === true, altKey: mods.alt === true, shiftKey: mods.shift === true, metaKey: mods.meta === true });

describe('key combinations', () => {
  it('reads a combination by the key it names, a letter or digit alone, and writes it back with its modifiers in order', () => {
    expect(parseKeyCombo('Ctrl+Space')).toEqual({ ctrl: true, alt: false, shift: false, meta: false, code: 'Space' });
    expect(parseKeyCombo('shift + win + k')).toEqual({ ctrl: false, alt: false, shift: true, meta: true, code: 'KeyK' });
    expect(parseKeyCombo('Alt+7')?.code).toBe('Digit7');
    expect(formatKeyCombo(parseKeyCombo('meta+shift+alt+ctrl+f8')!)).toBe('Ctrl+Alt+Shift+Meta+F8');
  });

  it('names no combination for a modifier alone, a repeated or unknown modifier, or a key name that is no code', () => {
    for (const text of ['Ctrl', 'Alt+Shift', 'Ctrl+ControlLeft', 'Ctrl+Ctrl+K', 'Hyper+K', 'Ctrl+', 'Ctrl+Page Up', '']) {
      expect(parseKeyCombo(text), text).toBeNull();
    }
  });

  it('matches a key event with exactly its modifiers', () => {
    const combo = parseKeyCombo('Ctrl+Space')!;

    expect(matchesKeyCombo(press('Space', { ctrl: true }), combo)).toBe(true);
    expect(matchesKeyCombo(press('Space', { ctrl: true, shift: true }), combo)).toBe(false);
    expect(matchesKeyCombo(press('Space'), combo)).toBe(false);
    expect(matchesKeyCombo(press('KeyK', { ctrl: true }), combo)).toBe(false);
  });

  it('takes the combination a key event presses, but not a modifier pressed alone', () => {
    expect(formatKeyCombo(keyComboOf(press('KeyK', { ctrl: true, shift: true }))!)).toBe('Ctrl+Shift+K');
    expect(keyComboOf(press('ShiftLeft', { shift: true }))).toBeNull();
    expect(keyComboOf(press('MetaRight', { meta: true }))).toBeNull();
  });
});
