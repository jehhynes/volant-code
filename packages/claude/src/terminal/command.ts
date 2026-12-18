import { NotWritten, SUPERSEDED, TYPING_PAUSE_MS } from '@volant/domain/harnesses/sessionWrites';
import { screenLines } from '@volant/core/terminal/screenLines';
import { CLEAR_LINE, inputScreen, menuLines } from './input.js';
import type { InputScreen, InterruptIo } from './input.js';
import type { TranscriptCursor, TranscriptFile } from '../transcript/file.js';

/**
 * Switching a terminal session's model or effort as the operator would in its console (operator decision 2026-12-18): `/model <id>` or
 * `/effort <level>` typed into the idle input box, then Enter. As typed there, `/model` and `/effort <level>` save Claude Code's default for new
 * sessions, except `/effort max`, which holds for this session only (M196, M202).
 */

/** A command to type and whether Claude Code's reply to it, the first line after "⎿" under its echo, says it took. */
export interface CommandStep {
  command: string;
  took(reply: string): boolean;
}

/** How long a key waits for the screen to show it took; an Enter waits `REPLY_WAIT_MS` for the reply, since `/model` checks the model first. */
export const KEY_WAIT_MS = 2_000;
export const REPLY_WAIT_MS = 10_000;
/** How many fresh screens a key is tried on, since Claude Code can redraw between a read and the revision-checked write. */
export const KEY_TRIES = 10;
const POLL_MS = 50;

/**
 * Follows the transcript from its end now for Claude Code's record of running `command`: a user entry naming it in `<command-name>` and
 * `<command-args>`, then the `<local-command-stdout>` entry after it, whose first line `reply` returns; null until both are written. A
 * transcript Claude Code had not written yet, as before a new session's first entry, is read from its start once it shows. The transcript is
 * ordered and complete where the screen can scroll a reply away or show an earlier one (M202).
 */
export function commandOutput(transcript: () => TranscriptFile | null, command: string): { reply(): string | null; close(): void } {
  const [name, ...args] = command.split(' ');
  let ran = false;
  let reply: string | null = null;
  const follow = (file: TranscriptFile, at: number): TranscriptCursor =>
    file.cursor({ at }, (lines) => {
      for (const line of lines) {
        const entry = line.json as { type?: unknown; message?: { content?: unknown } } | null;
        const content = entry?.type === 'user' ? entry.message?.content : undefined;

        if (typeof content !== 'string' || reply !== null) continue;
        if (!ran) ran = content.includes(`<command-name>${name}</command-name>`) && /<command-args>([\s\S]*?)<\/command-args>/.exec(content)?.[1]?.trim() === args.join(' ');
        else reply = /^<local-command-stdout>([\s\S]*?)<\/local-command-stdout>$/.exec(content.trim())?.[1]?.trim().split('\n')[0] ?? null;
      }
    });
  let file = transcript();
  let cursor = file === null ? null : follow(file, file.size());

  return {
    reply: () => {
      if (cursor === null && (file = transcript()) !== null) cursor = follow(file, 0);
      while (reply === null && cursor !== null && file!.readBatch(cursor));
      return reply;
    },
    close: () => cursor?.close(),
  };
}

/** Whether the screen shows the question `/model` asks before re-reading a cached conversation: "Switch model?", its cursor on "Yes, switch to". */
function asksToSwitch(rows: readonly string[]): boolean {
  const menu = menuLines(rows);

  return menu.some((row) => row.trim() === 'Switch model?') && menu.some((row) => /^\s*❯\s*1\.\s*Yes, switch to /.test(row));
}

/** The setting a command switches: `model` or `effort`. */
function setting(command: string): string {
  return command.slice(1).split(' ')[0]!;
}

interface Screen {
  rows: readonly string[];
  rev: number;
  keyAt: number | null;
  input: InputScreen;
}

/**
 * Types each command in turn under one hold of the session's input lane, each key written with the holder's revision-checked write on a fresh
 * screen with no turn or menu and no key just typed, as the composer's Stop: the command as a paste on an empty input box; then Enter while the
 * box holds it alone; then for `/model`, Enter on its "Switch model?" question, since the operator's switch is the answer. Stops at the first
 * command whose reply in the transcript (`commandOutput`) does not say it took, with why, and clears a command left in the input box. Resolves how many took.
 */
export async function typeCommands(steps: readonly CommandStep[], io: InterruptIo, transcript: () => TranscriptFile | null): Promise<{ took: number; why: string | null }> {
  const reservation = await io.reserve();

  if ('refused' in reservation) return { took: 0, why: reservation.refused };

  const began = io.now();
  let written = 0;
  let last: Screen | null = null;
  const check = (): string | null => (reservation.current() ? io.check() : SUPERSEDED);
  const read = async (): Promise<Screen | null> => {
    const snapshot = await io.snapshot().catch(() => null);
    const lines = snapshot === null ? null : await screenLines(snapshot);

    return (last = snapshot === null || lines === null ? null : { rows: lines.drawn, rev: snapshot.rev, keyAt: snapshot.keyAt, input: inputScreen(lines) });
  };
  const typed = (screen: Screen): boolean => screen.keyAt !== null && (screen.keyAt >= began || io.now() - screen.keyAt < TYPING_PAUSE_MS);
  /** Why no key goes on this screen, but for its draft; null when the input box shows idle. */
  const busy = (screen: Screen): string | null =>
    screen.input.menu
      ? 'Claude Code shows a prompt. Answer it in the Console, then switch.'
      : screen.input.turn
        ? 'Claude is working. Switch once its turn ends.'
        : screen.input.box === ''
          ? 'Claude Code has not shown its input box yet.'
          : typed(screen)
            ? 'A key was just typed in the terminal. Try again in a moment.'
            : null;
  const blocked = (screen: Screen): string | null => busy(screen) ?? (screen.input.draft !== '' ? 'The input box in the Console holds a draft. Send or clear it, then switch.' : null);
  /** Whether the input box shows idle holding `command` alone. */
  const holds = (screen: Screen, command: string): boolean => busy(screen) === null && screen.input.draft === command;
  /** Writes `data` on the screen last read, or on a fresh one after a redraw, while `ready` accepts it; then waits up to `ms` for `took`. */
  const press = async (data: string, ready: (screen: Screen) => boolean, took: (screen: Screen) => boolean, ms = KEY_WAIT_MS): Promise<boolean> => {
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

    for (const until = io.now() + ms; ; await io.sleep(POLL_MS)) {
      const screen = await read();

      if (check() !== null) return false;
      if (screen !== null && took(screen)) return true;
      if (io.now() >= until) return false;
    }
  };
  /** Why `command` did not take, with it cleared from an idle input box that holds it alone. */
  const failed = async (command: string, what: string): Promise<string> => {
    const why = check();

    if (why !== null) return why;

    const screen = await read();

    if (screen !== null && holds(screen, command)) await press(CLEAR_LINE, (now) => holds(now, command), () => true);
    return `${what}, so Volant Code recorded no ${setting(command)} change. Check the Console.`;
  };
  let took = 0;
  /** Why the switch stopped, saying which commands took before it. */
  const stopped = (why: string): { took: number; why: string } =>
    ({ took, why: took === 0 ? why : `${why} The ${steps.slice(0, took).map((step) => setting(step.command)).join(' and ')} switch took.` });

  try {
    for (const { command, took: replied } of steps) {
      const why = check();

      if (why !== null) return stopped(why);

      const first = await read();

      if (first === null) return stopped('The terminal host did not show the screen. Try again.');

      const refused = blocked(first);

      if (refused !== null) return stopped(refused);

      const before = written;
      const model = command.startsWith('/model ');

      if (!(await press(`\u001b[200~${command}\u001b[201~`, (screen) => blocked(screen) === null, (screen) => screen.input.draft === command))) {
        return stopped(written === before ? (check() ?? `The terminal changed before ${command} was typed. Try again.`) : await failed(command, `Claude Code did not show ${command} in its input box`));
      }

      // Followed from before Enter, so only this run's record counts.
      const output = commandOutput(transcript, command);

      try {
        const answered = (screen: Screen): boolean => screen.input.draft === '' && output.reply() !== null;

        if (!(await press('\r', (screen) => holds(screen, command), (screen) => answered(screen) || (model && asksToSwitch(screen.rows)), REPLY_WAIT_MS))) {
          return stopped(await failed(command, `Claude Code did not answer ${command}`));
        }

        if (model && asksToSwitch(last!.rows) && !(await press('\r', (screen) => asksToSwitch(screen.rows), answered, REPLY_WAIT_MS))) {
          return stopped(await failed(command, 'Claude Code did not take the answer to its "Switch model?" question'));
        }

        const reply = output.reply()!;

        if (!replied(reply)) return stopped(`Claude Code answered ${command} with "${reply}", so Volant Code recorded no ${setting(command)} change.`);
      } finally {
        output.close();
      }

      took++;
    }

    return { took, why: null };
  } finally {
    reservation.release();
  }
}
