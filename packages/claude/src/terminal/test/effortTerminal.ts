import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NotWritten } from '@volant/domain/harnesses/sessionWrites';
import { CLEAR_LINE } from '../input.js';

const screens = join(import.meta.dirname, 'fixtures', 'screens');
const screen = (name: string): string[] => readFileSync(join(screens, name), 'utf8').replace(/\r?\n$/, '').split(/\r?\n/);

/** Claude Code 2.1.346 at rest, with its effort picker open on `high`, and after `s` applied `low` (M196, recorded at 140×45). */
export const IDLE = screen('effort-idle.txt');
export const PICKER = screen('effort-picker.txt');
export const CONFIRMED = screen('effort-confirmed.txt');
/** The picker on `max`, whose footer offers Enter for this session only and no `s`, which still applies it so. */
export const PICKER_MAX = screen('effort-picker-max.txt');
export const COLS = 140;
export const ROWS = 45;

export const PASTE_EFFORT = '\u001b[200~/effort\u001b[201~';
export const LEFT = '\u001b[D';
export const RIGHT = '\u001b[C';
export const ESC = '\u001b';
export const T0 = Date.parse('2026-12-14T12:00:00Z');

/** The idle screen with `box` in the input box. */
export function idleWith(box: string): string[] {
  return IDLE.map((row) => (row === '❯' ? `❯ ${box}` : row));
}

/** The picker's scale and labels rows for `levels`, spaced as Claude Code draws them, with the marker on `levels[marked]`. */
function scale(levels: readonly string[], marked: number): [string, string] {
  const indent = ' '.repeat(39);
  const labels = `${indent}${levels.join('     ')}      tab to toggle`;
  const at = [...labels.matchAll(/\S+/g)][marked]!;
  const column = at.index + Math.floor((at[0].length - 1) / 2);
  const rule = [...`${indent}${'─'.repeat(42)}`];

  rule[column] = '▲';
  return [`${rule.join('')}      Ultracode  off`, labels];
}

export interface FakeEffortTerminal {
  shown: () => string[];
  snapshot: () => Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null }>;
  write: (data: string, rev?: number) => Promise<{ rev: number }>;
  written: string[];
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/**
 * A Claude Code terminal with the effort picker: a paste of `/effort` shows in the box, Enter opens the picker on `start`, ← and → move its marker
 * and stop at the ends, `s` closes it with the session-only line, Esc closes it, Ctrl+U clears the box. Writes are revision-checked.
 * `ignores` lists keys it takes without effect, as a key Claude Code dropped; `redraws` refuses that many writes, as a redraw between read and write.
 */
export function effortTerminal(options: { screen?: string[]; levels?: string[]; start?: string; keyAt?: number | null; ignores?: string[]; redraws?: number } = {}): FakeEffortTerminal {
  const levels = options.levels ?? ['low', 'medium', 'high', 'xhigh', 'max'];
  const ignores = new Set(options.ignores ?? []);
  let redraws = options.redraws ?? 0;
  let state: 'idle' | 'typed' | 'picker' | 'done' = 'idle';
  let marked = levels.indexOf(options.start ?? 'high');
  let base = options.screen ?? IDLE;
  let rev = 1;
  let clock = T0;
  const written: string[] = [];
  const shown = (): string[] => {
    if (state === 'typed') return idleWith('/effort');
    if (state === 'done') return CONFIRMED.map((row) => row.replace('Set effort level to low', `Set effort level to ${levels[marked]}`));
    if (state === 'idle') return base;

    const rows = [...PICKER];
    const at = rows.findIndex((row) => row.includes('tab to toggle'));

    [rows[at - 1], rows[at]] = scale(levels, marked);
    return levels[marked] === 'max' ? rows.map((row) => (row.includes('to adjust') ? PICKER_MAX.find((one) => one.includes('to adjust'))! : row)) : rows;
  };

  return {
    shown,
    snapshot: async () => ({ data: shown().join('\r\n'), cols: COLS, rows: ROWS, rev, keyAt: options.keyAt ?? null }),
    write: async (data, at) => {
      if (at !== undefined && redraws > 0) {
        redraws--;
        rev++;
      }

      if (at !== undefined && at !== rev) throw new NotWritten('The screen changed.');
      written.push(data);
      rev++;
      if (ignores.has(data)) return { rev };
      if (state === 'idle' && data === PASTE_EFFORT) state = 'typed';
      else if (state === 'typed' && data === '\r') state = 'picker';
      else if (state === 'typed' && data === CLEAR_LINE) state = 'idle';
      else if (state === 'picker' && data === LEFT) marked = Math.max(marked - 1, 0);
      else if (state === 'picker' && data === RIGHT) marked = Math.min(marked + 1, levels.length - 1);
      else if (state === 'picker' && data === 's') state = 'done';
      else if (state === 'picker' && data === ESC) [state, base] = ['idle', IDLE];
      return { rev };
    },
    written,
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
  };
}
