// A key combination, such as the hold-to-talk key (`web.holdToTalkKey`): modifiers and one key, written `Ctrl+Space`, matched by the key's
// place on the keyboard (`KeyboardEvent.code`), so a keyboard layout does not change it.

/** The hold-to-talk key when settings.json sets none. */
export const DEFAULT_HOLD_KEY = 'Ctrl+Space';

/** A key with the exact modifiers held. */
export interface KeyCombo {
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
  /** The key's `KeyboardEvent.code`, such as `Space`, `KeyK` or `F8`. */
  readonly code: string;
}

/** What a key event (`KeyboardEvent`) says of its key and modifiers. */
export interface KeyPress {
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
}

const MODIFIERS: Readonly<Record<string, 'ctrl' | 'alt' | 'shift' | 'meta'>> = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', meta: 'meta', cmd: 'meta', command: 'meta', win: 'meta', super: 'meta' };
/** Codes of the modifier keys themselves, which a combination ends with none of. */
const MODIFIER_CODE = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;
/** Keys a combination may not use: the page's own Enter, Esc and Tab, and Backspace, which a key field clears with. */
const REFUSED_CODES = new Set(['Enter', 'NumpadEnter', 'Escape', 'Tab', 'Backspace']);

/** A key's name in a combination: a letter or digit alone, otherwise its code, such as `Space` or `F8`. */
const keyName = (code: string): string => /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : code;
/** The code a key's name stands for. */
const codeOf = (name: string): string | null =>
  /^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : /^\d$/.test(name) ? `Digit${name}` : /^[a-z][a-z0-9]*$/i.test(name) ? `${name[0]!.toUpperCase()}${name.slice(1)}` : null;

/** A combination's text, such as `Ctrl+Shift+K`, modifiers in the order Ctrl, Alt, Shift, Meta. */
export function formatKeyCombo(combo: KeyCombo): string {
  return [combo.ctrl ? 'Ctrl' : '', combo.alt ? 'Alt' : '', combo.shift ? 'Shift' : '', combo.meta ? 'Meta' : '', keyName(combo.code)].filter((part) => part !== '').join('+');
}

/** The combination text names, or null when it names none: parts joined with `+`, any modifiers first, then one key. */
export function parseKeyCombo(text: string): KeyCombo | null {
  const parts = text.split('+').map((part) => part.trim());
  const last = parts.pop() ?? '';
  const code = MODIFIERS[last.toLowerCase()] === undefined ? codeOf(last) : null;
  const combo = { ctrl: false, alt: false, shift: false, meta: false };

  if (code === null || MODIFIER_CODE.test(code)) {
    return null;
  }

  for (const part of parts) {
    const modifier = MODIFIERS[part.toLowerCase()];

    if (modifier === undefined || combo[modifier]) {
      return null;
    }

    combo[modifier] = true;
  }

  return { ...combo, code };
}

/**
 * Why a combination cannot hold to talk, or null when it can: it needs Ctrl, Alt or Meta, so it never types, or is an F-key; never Enter,
 * Esc, Tab or Backspace; and never Alt+Space, which opens the window's menu on Windows.
 */
export function keyComboRefusal(text: string): string | null {
  const combo = parseKeyCombo(text);
  const refused = 'must be a key with Ctrl, Alt or Meta, such as Ctrl+Space, or an F-key; not Enter, Esc, Tab, Backspace or Alt+Space.';

  if (combo === null || REFUSED_CODES.has(combo.code)) {
    return refused;
  }

  const fKey = /^F([1-9]|1\d|2[0-4])$/.test(combo.code);
  const altSpace = combo.alt && !combo.ctrl && !combo.meta && combo.code === 'Space';

  return (!combo.ctrl && !combo.alt && !combo.meta && !fKey) || altSpace ? refused : null;
}

/** Whether a key event is the combination's key with exactly its modifiers. */
export function matchesKeyCombo(event: KeyPress, combo: KeyCombo): boolean {
  return event.code === combo.code && event.ctrlKey === combo.ctrl && event.altKey === combo.alt && event.shiftKey === combo.shift && event.metaKey === combo.meta;
}

/** The combination a key event presses, or null for a modifier key alone. */
export function keyComboOf(event: KeyPress): KeyCombo | null {
  return MODIFIER_CODE.test(event.code) || event.code === '' ? null : { ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey, code: event.code };
}
