import { NotWritten, SUPERSEDED, TYPING_PAUSE_MS } from '@volant/domain/harnesses/sessionWrites';
import { screenLines } from '@volant/core/terminal/screenLines';
import { CLEAR_LINE, GUARD_POLL_MS, inputScreen, menuLines, screenState } from './input.js';
import type { InputScreen, InterruptIo } from './input.js';

/**
 * Switching a terminal session's effort in place through Claude Code's effort picker (M196): `/effort` alone opens it, ← and → move its marker,
 * and `s` applies the marked level to this session only, writing no settings. Enter in the picker, a typed `/effort <level>` and
 * `/effort auto` save the operator's default, and Tab toggles Ultracode, so none is ever sent.
 */

/**
 * The picker's footer: "←/→ to adjust · s to use this session only · enter to save · esc to cancel", or on `max`, which is never saved,
 * "←/→ to adjust · enter to use this session only · esc to cancel", where `s` still applies it for this session only.
 */
const PICKER_FOOTER = /to use this session only/;
/** The row of a typed `/effort` above its output. */
const EFFORT_COMMAND = /^[❯>]\s*\/effort\s*$/;
const LEFT = '\u001b[D';
const RIGHT = '\u001b[C';
const ESC = '\u001b';
/** How long after its `s` the switch waits for Claude Code to confirm it. */
export const EFFORT_CONFIRM_MS = 5_000;

/** The picker's levels as it shows them, lowest first, and the one its marker is on. */
export interface EffortPicker {
  levels: string[];
  marked: string;
}

/**
 * Claude Code's effort picker on the screen, or null while none shows or its scale cannot be read: the labels row ("low  medium  high  xhigh  max",
 * then "tab to toggle"), under the scale whose "▲" marks the level nearest it.
 */
export function readEffortPicker(screen: readonly string[]): EffortPicker | null {
  // The picker is drawn in the input box's place; a quoted one above the box is the transcript's.
  const rows = menuLines(screen);
  const footer = lastRow(rows, (row) => PICKER_FOOTER.test(row));

  for (let at = footer - 1; at > 0 && at >= footer - 8; at--) {
    const column = rows[at - 1]!.indexOf('▲');

    if (column < 0) continue;

    const labels = [...rows[at]!.replace(/\s{2,}tab to toggle.*$/, '').matchAll(/\S+/g)];
    const off = (label: RegExpExecArray) => Math.abs(label.index + (label[0].length - 1) / 2 - column);

    return labels.length === 0 ? null : { levels: labels.map((label) => label[0]), marked: labels.reduce((best, one) => (off(one) < off(best) ? one : best))[0] };
  }

  return null;
}

/** The index of the last row that passes `test`, or -1. */
function lastRow(rows: readonly string[], test: (row: string) => boolean): number {
  for (let at = rows.length - 1; at >= 0; at--) if (test(rows[at]!)) return at;
  return -1;
}

/** Whether the screen shows the picker closed with "Set effort level to <level> (this session only)" as the output of the last `/effort`. */
export function effortConfirmed(rows: readonly string[], level: string): boolean {
  const command = lastRow(rows, (row) => EFFORT_COMMAND.test(row.trim()));
  const said = lastRow(rows, (row) => row.includes('Set effort level to '));

  return !menuLines(rows).some((row) => PICKER_FOOTER.test(row)) && command >= 0 && said > command && rows[said]!.includes(`Set effort level to ${level} (this session only)`);
}

/** A screen read for the switch: its plain rows, as the picker is read, and the input box as typing reads it. */
interface EffortScreen {
  rows: readonly string[];
  rev: number;
  keyAt: number | null;
  input: InputScreen;
}

/** How many fresh screens a key is tried on, since Claude Code can redraw between a read and the revision-checked write. */
export const KEY_TRIES = 10;
/** How long a key waits for the screen to show it took; the closing `s` waits `EFFORT_CONFIRM_MS`. */
export const KEY_TOOK_MS = 2_000;
/** How often a key's wait reads the screen; the closing `s`'s, `GUARD_POLL_MS`. */
const KEY_POLL_MS = 50;
/** The pause before the Esc that leaves the picker, so it does not reach Claude Code right behind another key, as part of a key sequence. */
export const ESC_PAUSE_MS = 300;

/**
 * Switches a terminal session to effort `level` for this session only, under the session's input lane, each key written with the holder's
 * revision-checked write on a fresh screen that shows the state the key before left, and seen to take before the next: `/effort` and Enter,
 * only on a screen with no turn, menu or draft and no key just typed in a terminal, as the composer's Stop; ← once fewer than the picker's
 * levels, which reaches its lowest; → once per level up to `level`; then `s`. A switch the screen does not confirm presses Esc once while the
 * picker still shows, or clears the `/effort` it typed. Resolves why not, or null.
 */
export async function switchEffort(level: string, io: InterruptIo): Promise<string | null> {
  const reservation = await io.reserve();

  if ('refused' in reservation) {
    return reservation.refused;
  }

  const began = io.now();
  let written = 0;
  /** The screen last read, which the next key is first tried on. */
  let last: EffortScreen | null = null;
  const check = (): string | null => (reservation.current() ? io.check() : SUPERSEDED);
  const read = async (): Promise<EffortScreen | null> => {
    const snapshot = await io.snapshot().catch(() => null);
    const lines = snapshot === null ? null : await screenLines(snapshot);

    return (last = snapshot === null || lines === null ? null : { rows: lines.drawn, rev: snapshot.rev, keyAt: snapshot.keyAt, input: inputScreen(lines) });
  };
  const typed = (screen: EffortScreen): boolean => screen.keyAt !== null && (screen.keyAt >= began || io.now() - screen.keyAt < TYPING_PAUSE_MS);
  const blocked = (screen: EffortScreen): string | null =>
    screen.input.menu
      ? 'Claude Code shows a prompt. Answer it in the Console, then change the effort.'
      : screen.input.turn
        ? 'Claude is working. Change the effort once its turn ends.'
        : screen.input.box === ''
          ? 'Claude Code has not shown its input box yet.'
          : screen.input.draft !== ''
            ? 'The input box in the Console holds a draft. Send or clear it, then change the effort.'
            : typed(screen)
              ? 'A key was just typed in the terminal. Try again in a moment.'
              : null;
  /**
   * Writes `data` on the screen last read, or after a redraw on a fresh one, while `ready` accepts it, then waits up to `ms` for the screen to show
   * it `took`.
   */
  const press = async (data: string, ready: (screen: EffortScreen) => boolean, took: (rows: readonly string[]) => boolean, ms = KEY_TOOK_MS, poll = KEY_POLL_MS): Promise<boolean> => {
    for (let tries = 1; ; tries++) {
      const screen = check() !== null ? null : tries === 1 && last !== null ? last : await read();

      // The lane may be lost while the screen is read.
      if (screen === null || check() !== null || typed(screen) || !ready(screen)) return false;

      try {
        await io.write(data, screen.rev);
        written++;
        break;
      } catch (error) {
        if (!(error instanceof NotWritten) || tries >= KEY_TRIES) return false;
      }
    }

    for (const until = io.now() + ms; ; await io.sleep(poll)) {
      const screen = await read();

      if (check() !== null) return false;
      if (screen !== null && took(screen.rows)) return true;
      if (io.now() >= until) return false;
    }
  };
  const marked = (rows: readonly string[], one: string | undefined): boolean => readEffortPicker(rows)?.marked === one;
  /** Ends a switch that wrote keys: Esc once on the picker, or the `/effort` it typed cleared, saying so. */
  const failed = async (what: string): Promise<string> => {
    const why = check();

    if (why !== null) return why;
    await io.sleep(ESC_PAUSE_MS);

    const screen = check() === null ? await read() : null;
    const before = written;

    if (screen !== null && readEffortPicker(screen.rows) !== null) {
      const left = await press(ESC, (now) => readEffortPicker(now.rows) !== null, (rows) => readEffortPicker(rows) === null);

      return `${what}, so Volant Code recorded no change. ${left ? 'Volant Code pressed Esc to leave the effort picker.' : written > before ? 'Volant Code pressed Esc, but the effort picker still shows: press Esc in the Console.' : 'Press Esc in the Console to leave the effort picker.'}`;
    }

    if (screen?.input.draft === '/effort') await press(CLEAR_LINE, (now) => now.input.draft === '/effort', () => true);
    return `${what}, so Volant Code recorded no change. Check the Console.`;
  };

  try {
    const why = check();

    if (why !== null) return why;

    const first = await read();

    if (first === null) return 'The terminal host did not show the screen. Try again.';

    const refused = blocked(first);

    if (refused !== null) return refused;

    if (!(await press('\u001b[200~/effort\u001b[201~', (screen) => blocked(screen) === null, (rows) => screenState.draft(rows.join('\n')) === '/effort'))) {
      return written === 0 ? (check() ?? 'The terminal changed before /effort was typed. Try again.') : await failed('Claude Code did not show /effort in its input box');
    }

    if (!(await press('\r', (screen) => screen.input.draft === '/effort', (rows) => readEffortPicker(rows) !== null))) return await failed('Claude Code did not open its effort picker');

    const shown = await read();
    const picker = shown === null ? null : readEffortPicker(shown.rows);

    if (picker === null) return await failed("Volant Code could not read Claude Code's effort picker");
    if (!picker.levels.includes(level)) return await failed(`Claude Code's effort picker offers no ${level} effort here (${picker.levels.join(', ')})`);

    const { levels } = picker;
    let at = levels.indexOf(picker.marked);

    for (let left = 1; left < levels.length; left++) {
      const from = levels[at];

      at = Math.max(at - 1, 0);
      if (!(await press(LEFT, (screen) => marked(screen.rows, from), (rows) => marked(rows, levels[at])))) return await failed(`The effort picker did not move to ${levels[at]}`);
    }

    while (at < levels.indexOf(level)) {
      const from = levels[at++];

      if (!(await press(RIGHT, (screen) => marked(screen.rows, from), (rows) => marked(rows, levels[at])))) return await failed(`The effort picker did not move to ${levels[at]}`);
    }

    return (await press('s', (screen) => marked(screen.rows, level), (rows) => effortConfirmed(rows, level), EFFORT_CONFIRM_MS, GUARD_POLL_MS)) ? null : await failed(`Claude Code did not confirm ${level} effort`);
  } finally {
    reservation.release();
  }
}
