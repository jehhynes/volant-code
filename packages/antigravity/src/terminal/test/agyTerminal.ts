import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NotWritten } from '@volant/domain/harnesses/sessionWrites';

export const rows = (name: string): string[] => readFileSync(join(import.meta.dirname, '..', '..', 'test', 'fixtures', `screen-${name}.txt`), 'utf8').replace(/\n$/, '').split('\n');
/** `agy` 1.6.1 idle on Gemini Hydrogen medium after `/model gemini-4-hydrogen-medium`, and with that command typed over its completion. */
export const SWITCHED = rows('switched');
export const TYPED = rows('switchTyped');
export const T0 = Date.parse('2026-12-18T12:00:00Z');
export const COMMAND = '/model gemini-4-neon-high';
export const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;

/** The status line of `screen` naming `label`. */
export function showing(screen: readonly string[], label: string): string[] {
  return screen.map((row, at) => (at === screen.length - 1 ? row.replace(/\S.*\S\s*$/, (status) => status.replace(/\S+(?: \S+)* · \S+$/, label)) : row));
}

/**
 * A fake `agy` terminal: a paste shows in the box over its completion, Enter runs it, its status line then naming `runs` (Gemini Neon · high);
 * writes are revision-checked. `ignores` takes keys without effect; `redraws` refuses that many writes; `pasted` redraws the typed screen.
 */
export function agy(options: { screen?: string[]; runs?: string; keyAt?: number | null; typedAt?: number; ignores?: string[]; redraws?: number; pasted?: (rows: string[]) => string[] } = {}) {
  let screen = options.screen ?? SWITCHED;
  let draft = '';
  let rev = 1;
  let clock = T0;
  let redraws = options.redraws ?? 0;
  const written: string[] = [];
  const typing = (): string[] => TYPED.map((row) => (row.startsWith('> /model') ? `> ${draft}` : row.startsWith('> Gemini') ? row.replace(/\S+$/, draft.split(' ')[1]!) : row));
  const shown = (): string[] => (draft === '' ? screen : (options.pasted ?? ((one) => one))(typing()));

  return {
    written,
    shown,
    io: (more: { refused?: string; check?: () => string | null; current?: () => boolean } = {}) => ({
      snapshot: async () => ({ data: shown().join('\r\n'), cols: 120, rows: 40, rev, keyAt: draft !== '' && options.typedAt !== undefined ? options.typedAt : (options.keyAt ?? null) }),
      write: async (data: string, at: number) => {
        if (redraws > 0) [redraws, rev] = [redraws - 1, rev + 1];
        if (at !== rev) throw new NotWritten('The screen changed.');
        written.push(data);
        rev++;
        if (options.ignores?.includes(data)) return { rev };
        if (data.startsWith('\u001b[200~')) draft = data.slice(6, -6);
        else if (data === '\u0015') draft = '';
        else if (data === '\r' && draft !== '') [screen, draft] = [showing(screen, options.runs ?? 'Gemini Neon · high'), ''];
        return { rev };
      },
      check: more.check ?? (() => null),
      reserve: async () => (more.refused !== undefined ? { refused: more.refused } : { current: more.current ?? (() => true), release: () => {} }),
      now: () => clock,
      sleep: async (ms: number) => void (clock += ms),
    }),
  };
}

