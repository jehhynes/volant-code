import { describe, expect, it, vi } from 'vitest';
import { NotWritten } from '@volant/domain/harnesses/sessionWrites';
import { escapeOnce, INTERRUPT_TRIES, INTERRUPT_WAIT_MS } from '../escape.js';
import type { EscapeRules, InterruptIo } from '../escape.js';

/** A screen as the test's rules read it: its data is the state. */
const RULES: EscapeRules<string> = {
  program: 'Acme',
  runningText: 'esc to stop',
  read: async (snapshot) => snapshot.data,
  refusal: (screen) => (screen === 'menu' ? 'A menu is open.' : screen === 'idle' ? 'No turn runs.' : null),
  running: (screen) => screen === 'running',
};

function io(screens: string[], patch: Partial<InterruptIo> = {}) {
  let at = 0;
  const released = vi.fn();
  const writes: Array<{ data: string; rev: number }> = [];
  const shown = [...screens];

  return {
    released,
    writes,
    io: {
      snapshot: async () => ({ data: shown.length > 1 ? shown.shift()! : shown[0]!, cols: 10, rows: 2, rev: 7, keyAt: null }),
      write: async (data: string, rev: number) => void writes.push({ data, rev }),
      check: () => null,
      reserve: async () => ({ current: () => true, release: released }),
      now: () => at,
      sleep: async (ms: number) => void (at += ms),
      ...patch,
    } satisfies InterruptIo,
  };
}

describe('escapeOnce', () => {
  it('sends one Esc on the screen it read and holds the lane until the turn shows ended', async () => {
    const t = io(['running', 'running', 'idle']);

    expect(await escapeOnce(t.io, RULES)).toBeNull();
    expect(t.writes).toEqual([{ data: '\u001b', rev: 7 }]);
    expect(t.released).toHaveBeenCalledTimes(1);
  });

  it('refuses what the screen refuses, a key just typed, a refused reservation and an unread screen, writing nothing', async () => {
    expect(await escapeOnce(io(['menu']).io, RULES)).toBe('A menu is open.');
    expect(await escapeOnce(io(['running'], { snapshot: async () => ({ data: 'running', cols: 1, rows: 1, rev: 1, keyAt: 0 }) }).io, RULES)).toBe('A key was just typed in the terminal. Try again in a moment.');
    expect(await escapeOnce(io(['running'], { reserve: async () => ({ refused: 'Busy.' }) }).io, RULES)).toBe('Busy.');
    expect(await escapeOnce(io(['running'], { snapshot: async () => null }).io, RULES)).toBe('The terminal host did not show the screen. Press Esc in the Console.');
  });

  it('tries again on a fresh screen while the holder refuses a stale one, then gives up', async () => {
    const t = io(['running'], { write: () => Promise.reject(new NotWritten('moved')) });

    expect(await escapeOnce(t.io, RULES)).toBe('Acme kept redrawing its screen, so no Esc was sent. Press Esc in the Console.');
    expect(INTERRUPT_TRIES).toBeGreaterThan(1);
    expect(await escapeOnce(io(['running'], { write: () => Promise.reject(new Error('lost')) }).io, RULES)).toBe('Whether Acme got the Esc is unknown: lost');
  });

  it('writes nothing once the session ended or a Stop took the lane during the read, and stops waiting when the screen is gone after the Esc', async () => {
    let checks = 0;
    const ended = io(['running'], { check: () => (checks++ === 0 ? null : 'Session ended.') });

    expect(await escapeOnce(ended.io, RULES)).toBe('Session ended.');
    expect(ended.writes).toEqual([]);

    let reads = 0;
    const gone = io(['running'], { snapshot: async () => (reads++ === 0 ? { data: 'running', cols: 10, rows: 2, rev: 7, keyAt: null } : null) });

    expect(await escapeOnce(gone.io, RULES)).toBe('The terminal host did not show the screen. Press Esc in the Console.');
    expect(gone.writes).toEqual([{ data: '\u001b', rev: 7 }]);
    expect(gone.released).toHaveBeenCalledTimes(1);
  });

  it('says so when the turn still runs after the wait', async () => {
    expect(await escapeOnce(io(['running']).io, RULES)).toBe(`Acme still said "esc to stop" ${INTERRUPT_WAIT_MS / 1000} seconds after the Esc. Check the Console.`);
  });
});
