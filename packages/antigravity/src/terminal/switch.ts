import { screenLines } from '@volant/core/terminal/screenLines';
import { NotWritten, SUPERSEDED, TYPING_PAUSE_MS } from '@volant/domain/harnesses/sessionWrites';
import type { InterruptIo } from '@volant/core/terminal/escape';
import { splitVariant } from '../models.js';
import { belowBox, boxText, readScreen } from './screen.js';
import type { AgyScreen } from './screen.js';

/** How long a paste waits to show in the input box, and Enter for the status line to show the variant. */
export const PASTE_WAIT_MS = 2_000;
export const SWITCH_WAIT_MS = 10_000;
/** How many fresh screens a key is tried on, since `agy` can redraw between a read and the revision-checked write. */
export const KEY_TRIES = 10;
const POLL_MS = 100;
/** Ctrl+U, which empties `agy`'s input box, its completion list too (AG35). */
const CLEAR_LINE = '\u0015';
const EFFORTS = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']);

/**
 * The model and effort the status line names at its right, as `agy` 1.6.1 draws them ("Gemini Hydrogen · medium"), after any mode ("accept-edits ·
 * Gemini 4 Hydrogen · low", 1.5.31); null without one.
 */
export function statusModel(rows: readonly string[]): { label: string; effort: string | null } | null {
  const status = [...rows].reverse().find((row) => row.trim() !== '') ?? '';
  const parts = (status.trim().split(/\s{2,}/).at(-1) ?? '').split(' · ');
  const effort = parts.length > 1 && EFFORTS.has(parts.at(-1)!) ? parts.pop()! : null;
  const label = parts.at(-1) ?? '';

  return label === '' || /^\? for shortcuts|^esc to cancel/.test(label) ? null : { label, effort };
}

/** Whether the status line names `variant`: its effort, and a label whose words, "5.5" as "5" and "5", are all in the model's ID. */
export function runsVariant(rows: readonly string[], variant: string): boolean {
  const shown = statusModel(rows);
  const { model, effort } = splitVariant(variant);
  const parts = new Set(model.split('-'));

  return shown !== null && shown.effort === effort && shown.label.toLowerCase().split(/[\s.]+/).every((word) => parts.has(word));
}

interface Screen {
  rows: readonly string[];
  rev: number;
  keyAt: number | null;
  agy: AgyScreen;
}

/**
 * Switches a terminal session to `variant` as the operator would in its Console (operator decision 2026-12-18): `/model <variant>` typed into
 * the empty input box and Enter, which also saves `agy`'s default model in its settings (AG31, AG35). Under the session's input lane, each key
 * written with the holder's revision-checked write: the paste only on a screen with no turn, prompt or draft and no key just typed, as Stop; Enter
 * while the box holds the command alone over its completion and no prompt or turn shows. It counts once the input box shows idle and the status
 * line names the variant (`runsVariant`), which shows what runs now wherever the reply scrolled to. Resolves why not, or null.
 */
export async function switchVariant(variant: string, io: InterruptIo): Promise<string | null> {
  const reservation = await io.reserve();

  if ('refused' in reservation) return reservation.refused;

  const command = `/model ${variant}`;
  const began = io.now();
  let last: Screen | null = null;
  let written = 0;
  const check = (): string | null => (reservation.current() ? io.check() : SUPERSEDED);
  const read = async (): Promise<Screen | null> => {
    const snapshot = await io.snapshot().catch(() => null);
    const rows = snapshot === null ? null : (await screenLines(snapshot)).drawn;

    return (last = snapshot === null || rows === null ? null : { rows, rev: snapshot.rev, keyAt: snapshot.keyAt, agy: readScreen(rows) });
  };
  const typed = (screen: Screen): boolean => screen.keyAt !== null && (screen.keyAt >= began || io.now() - screen.keyAt < TYPING_PAUSE_MS);
  const blocked = (screen: Screen): string | null =>
    screen.agy.waits !== null
      ? 'Antigravity shows a prompt. Answer it in the Console, then switch.'
      : screen.agy.turn
        ? 'Antigravity is working. Switch once its turn ends.'
        : screen.agy.draft !== ''
          ? 'The input box in the Console holds a draft. Send or clear it, then switch.'
          : !screen.agy.box || !screen.agy.ready
            ? 'Antigravity has not shown an empty input box yet.'
            : typed(screen)
              ? 'A key was just typed in the terminal. Try again in a moment.'
              : null;
  /** `agy`'s completion row for the variant under the box ("> Gemini Hydrogen (Medium)  gemini-4-hydrogen-medium"), which says "esc to cancel" too. */
  const completes = (screen: Screen): boolean => belowBox(screen.rows).some((row) => /^>\s.*\S\s{2,}(\S+)\s*$/.exec(row.trimEnd())?.[1] === variant);
  // A turn's "esc to cancel" refuses Enter, as `agy` runs a slash command mid-turn; the completion's does not.
  const holds = (screen: Screen): boolean => screen.agy.waits === null && boxText(screen.rows) === command && (!screen.agy.turn || completes(screen));
  /** Why the switch failed, with the command cleared from the box by Ctrl+U where it alone is there and the operator typed nothing (AG35). */
  const failed = async (what: string): Promise<string> => {
    const why = check();

    if (why !== null) return why;

    const screen = await read();

    if (screen !== null && boxText(screen.rows) === '') return `${what}, so Volant Code recorded no change. Check the Console for its answer to ${command}.`;
    if (screen !== null && (await press(CLEAR_LINE, holds, (now) => boxText(now.rows) === '', PASTE_WAIT_MS))) return `${what}, so Volant Code recorded no change and cleared ${command} from the input box. Check the Console.`;
    return check() ?? `${what}, so Volant Code recorded no change. Clear ${command} from the input box in the Console if it is still there.`;
  };
  /** Writes `data` on the screen last read, or on a fresh one after a redraw, while `ready` accepts it; then waits up to `ms` for `took`. */
  const press = async (data: string, ready: (screen: Screen) => boolean, took: (screen: Screen) => boolean, ms: number): Promise<boolean> => {
    for (let tries = 1; ; tries++) {
      const screen = check() !== null ? null : tries === 1 && last !== null ? last : await read();

      if (screen === null || check() !== null || typed(screen) || !ready(screen)) return false;

      try {
        await io.write(data, screen.rev);
        written++;
        break;
      } catch (error) {
        if (!(error instanceof NotWritten) || tries >= KEY_TRIES) return false;
      }
    }

    for (const until = io.now() + ms; ; await io.sleep(POLL_MS)) {
      const screen = await read();

      if (check() !== null) return false;
      if (screen !== null && took(screen)) return true;
      if (io.now() >= until) return false;
    }
  };

  try {
    const first = await read();

    if (first === null) return check() ?? 'The terminal host did not show the screen. Try again.';

    const refused = check() ?? blocked(first);

    if (refused !== null) return refused;
    if (!(await press(`\u001b[200~${command}\u001b[201~`, (screen) => blocked(screen) === null, holds, PASTE_WAIT_MS))) {
      return written === 0 ? (check() ?? `The terminal changed before ${command} was typed. Try again.`) : await failed(`Antigravity did not show ${command} in its input box`);
    }

    // Counted only on an idle, empty input box, so a redraw without one is never taken for the switch.
    if (await press('\r', holds, (screen) => screen.agy.box && screen.agy.ready && runsVariant(screen.rows, variant), SWITCH_WAIT_MS)) return null;

    return await failed(`Antigravity did not show ${variant} running`);
  } finally {
    reservation.release();
  }
}
