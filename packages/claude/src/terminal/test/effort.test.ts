import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUPERSEDED } from '@volant/domain/harnesses/sessionWrites';
import { KEY_TRIES, effortConfirmed, readEffortPicker, switchEffort } from '../effort.js';
import { CLEAR_LINE } from '../input.js';
import { screenRows } from '../prompt.js';
import { CONFIRMED, ESC, IDLE, LEFT, PASTE_EFFORT, PICKER, PICKER_MAX, RIGHT, T0, effortTerminal, idleWith } from './effortTerminal.js';

/** The switch's ports over a fake terminal, with the session's lane. */
function io(terminal: ReturnType<typeof effortTerminal>, { refused = null as string | null, lost = false, check = () => null as string | null, current = () => !lost } = {}) {
  /** `writtenAtRelease`: how many keys were written when the lane was released. */
  const lane = { taken: 0, released: 0, writtenAtRelease: -1 };

  return {
    lane,
    io: {
      snapshot: terminal.snapshot,
      write: terminal.write,
      check,
      reserve: async () => (refused !== null ? { refused } : (lane.taken++, { current, release: () => void (lane.released++, (lane.writtenAtRelease = terminal.written.length)) })),
      now: terminal.now,
      sleep: terminal.sleep,
    },
  };
}

describe('readEffortPicker and effortConfirmed', () => {
  it("reads the recorded picker's levels and marked level, and the session-only line after the last /effort", () => {
    expect(readEffortPicker(PICKER)).toEqual({ levels: ['low', 'medium', 'high', 'xhigh', 'max'], marked: 'high' });
    // On max the footer offers Enter for this session only, and no s.
    expect(readEffortPicker(PICKER_MAX)).toEqual({ levels: ['low', 'medium', 'high', 'xhigh', 'max'], marked: 'max' });
    expect(readEffortPicker(IDLE)).toBeNull();
    expect(readEffortPicker(CONFIRMED)).toBeNull();
    // The scale after five ←, as recorded.
    expect(readEffortPicker(PICKER.map((row) => (row.includes('▲') ? row.replace('▲', '─').replace(/^(\s{39})─/, '$1─▲').replace('─▲─', '─▲') : row)))?.marked).toBe('low');

    expect(effortConfirmed(CONFIRMED, 'low')).toBe(true);
    expect(effortConfirmed(CONFIRMED, 'high')).toBe(false);
    expect(effortConfirmed(PICKER, 'low')).toBe(false);
    // A line from an earlier /effort, above the last one, confirms nothing.
    expect(effortConfirmed([...CONFIRMED, '', '❯ /effort', '  ⎿  Effort level unchanged'], 'low')).toBe(false);
  });

  it('takes a picker quoted in the transcript above the input box for none', () => {
    const at = CONFIRMED.findIndex((row) => row.startsWith('❯ Reply OK'));
    const quoted = [...CONFIRMED.slice(0, at), '● The picker reads: low  medium  high', '  ▲', '  low  medium  high', '  enter to use this session only', ...CONFIRMED.slice(at)];

    expect(readEffortPicker(quoted)).toBeNull();
    expect(effortConfirmed(quoted, 'low')).toBe(true);
  });
});

describe('switchEffort', () => {
  it.each([
    ['low', 0],
    ['medium', 1],
    ['high', 2],
    ['xhigh', 3],
    ['max', 4],
  ])('switches to %s with /effort, Enter, four ←, %i →, then s, never Tab or Enter in the picker', async (level, rights) => {
    const terminal = effortTerminal();
    const { io: ports, lane } = io(terminal);

    expect(await switchEffort(level, ports)).toBeNull();
    expect(terminal.written).toEqual([PASTE_EFFORT, '\r', LEFT, LEFT, LEFT, LEFT, ...Array<string>(rights).fill(RIGHT), 's']);
    expect(terminal.written).not.toContain('\t');
    expect(effortConfirmed(terminal.shown(), level)).toBe(true);
    expect(lane).toMatchObject({ taken: 1, released: 1 });
  });

  it("counts the steps from the picker's own levels, never assuming five", async () => {
    const terminal = effortTerminal({ levels: ['low', 'medium', 'high'], start: 'medium' });

    expect(await switchEffort('high', io(terminal).io)).toBeNull();
    expect(terminal.written).toEqual([PASTE_EFFORT, '\r', LEFT, LEFT, RIGHT, RIGHT, 's']);

    const fewer = effortTerminal({ levels: ['low', 'medium', 'high'] });

    expect(await switchEffort('max', io(fewer).io)).toBe("Claude Code's effort picker offers no max effort here (low, medium, high), so Volant Code recorded no change. Volant Code pressed Esc to leave the effort picker.");
    expect(fewer.written).toEqual([PASTE_EFFORT, '\r', ESC]);
  });

  it('writes nothing while a turn runs, a prompt shows, the box holds a draft, a key was just typed, or the lane is refused or lost', async () => {
    const working = readFileSync(join(import.meta.dirname, 'fixtures', 'screens', 'focus-working.txt'), 'utf8').split(/\r?\n/);
    const cases: Array<[ReturnType<typeof effortTerminal>, Parameters<typeof io>[1], string]> = [
      [effortTerminal({ screen: working }), {}, 'Claude is working. Change the effort once its turn ends.'],
      [effortTerminal({ screen: [...IDLE.slice(0, 10), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'] }), {}, 'Claude Code shows a prompt. Answer it in the Console, then change the effort.'],
      [effortTerminal({ screen: PICKER }), {}, 'Claude Code shows a prompt. Answer it in the Console, then change the effort.'],
      [effortTerminal({ screen: idleWith('half typed') }), {}, 'The input box in the Console holds a draft. Send or clear it, then change the effort.'],
      [effortTerminal({ keyAt: T0 - 500 }), {}, 'A key was just typed in the terminal. Try again in a moment.'],
      [effortTerminal(), { refused: 'The session ended.' }, 'The session ended.'],
      [effortTerminal(), { lost: true }, SUPERSEDED],
      [effortTerminal(), { check: () => 'The page shows another conversation now.' }, 'The page shows another conversation now.'],
    ];

    for (const [terminal, options, why] of cases) {
      expect(await switchEffort('low', io(terminal, options).io)).toBe(why);
      expect(terminal.written).toEqual([]);
    }
  });

  it('presses Esc once to leave the picker when Claude Code does not confirm, and says so, holding the lane until it has', async () => {
    const terminal = effortTerminal({ ignores: ['s'] });
    const { io: ports, lane } = io(terminal);

    expect(await switchEffort('low', ports)).toBe('Claude Code did not confirm low effort, so Volant Code recorded no change. Volant Code pressed Esc to leave the effort picker.');
    expect(terminal.written).toEqual([PASTE_EFFORT, '\r', LEFT, LEFT, LEFT, LEFT, 's', ESC]);
    expect(lane).toMatchObject({ released: 1, writtenAtRelease: 8 });
    expect(readEffortPicker(terminal.shown())).toBeNull();
  });

  it('stops at an arrow the picker did not take, and leaves the picker with one Esc, before any s', async () => {
    const terminal = effortTerminal({ ignores: [RIGHT] });

    expect(await switchEffort('max', io(terminal).io)).toBe('The effort picker did not move to medium, so Volant Code recorded no change. Volant Code pressed Esc to leave the effort picker.');
    expect(terminal.written).toEqual([PASTE_EFFORT, '\r', LEFT, LEFT, LEFT, LEFT, RIGHT, ESC]);
  });

  it('clears the /effort it typed when the picker does not open', async () => {
    const terminal = effortTerminal({ ignores: ['\r'] });

    expect(await switchEffort('low', io(terminal).io)).toBe('Claude Code did not open its effort picker, so Volant Code recorded no change. Check the Console.');
    expect(terminal.written).toEqual([PASTE_EFFORT, '\r', CLEAR_LINE]);
    expect(terminal.shown()).toEqual(IDLE);
  });

  it('writes each key again on a fresh screen after a redraw, and gives up on a screen that keeps redrawing', async () => {
    const terminal = effortTerminal({ redraws: 3 });

    expect(await switchEffort('low', io(terminal).io)).toBeNull();
    expect(terminal.written).toEqual([PASTE_EFFORT, '\r', LEFT, LEFT, LEFT, LEFT, 's']);

    const busy = effortTerminal({ redraws: KEY_TRIES });

    expect(await switchEffort('low', io(busy).io)).toBe('The terminal changed before /effort was typed. Try again.');
    expect(busy.written).toEqual([]);
  });

  it('writes nothing more once the lane is lost while a screen is read', async () => {
    // The paste is refused as a redraw, and the lane is lost during the fresh read it is retried on.
    let reads = 0;
    const terminal = effortTerminal({ redraws: 1 });
    const snapshot = terminal.snapshot;
    const ports = io(terminal, { current: () => reads < 2 }).io;

    terminal.snapshot = () => (reads++, snapshot());
    expect(await switchEffort('low', { ...ports, snapshot: terminal.snapshot })).toBe(SUPERSEDED);
    expect(terminal.written).toEqual([]);
  });

  it('reads the recorded screens through the terminal emulator as the switch does', async () => {
    const rows = await screenRows({ data: PICKER.join('\r\n'), cols: 140, rows: 45 });

    expect(readEffortPicker(rows)?.marked).toBe('high');
  });
});
