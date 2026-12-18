import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NotWritten } from '@volant/domain/harnesses/sessionWrites';
import { CLEAR_LINE } from '../input.js';
import { TranscriptFile } from '../../transcript/file.js';

const screens = join(import.meta.dirname, 'fixtures', 'screens');
const screen = (name: string): string[] => readFileSync(join(screens, name), 'utf8').replace(/\r?\n$/, '').split(/\r?\n/);

/**
 * Claude Code 2.1.353 at rest after a turn, asking "Switch model?" after `/model claude-sonnet-5-5`, and after that switch and `/effort low`
 * (recorded at 140×45, blank rows collapsed).
 */
export const IDLE = screen('command-idle.txt');
export const ASKS = screen('command-asks.txt');
export const SWITCHED = screen('command-switched.txt');
export const COLS = 140;
export const ROWS = 45;
export const ESC = '\u001b';
export const T0 = Date.parse('2026-12-18T12:00:00Z');

/** The paste of `command`. */
export const paste = (command: string): string => `\u001b[200~${command}\u001b[201~`;

/** The idle screen with `box` in the input box. */
export function idleWith(box: string, base = IDLE): string[] {
  return base.map((row) => (/^❯\s*$/.test(row) ? `❯ ${box}` : row));
}

/** Claude Code's reply to a command that took. */
function replyTo(command: string): string {
  const [name, arg] = command.split(' ');

  return name === '/model' ? `Set model to ${arg} and saved as your default for new sessions` : `Set effort level to ${arg} (saved as your default for new sessions)`;
}

export interface FakeCommandTerminal {
  shown: () => string[];
  snapshot: () => Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null }>;
  write: (data: string, rev?: number) => Promise<{ rev: number }>;
  written: string[];
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** The session's transcript, where a command that ran records itself and its reply as Claude Code 2.1.353 does; null until written with `unwritten`. */
  transcript: () => TranscriptFile | null;
}

/** The transcript entries Claude Code 2.1.353 writes for a command it ran (M202). */
export function commandEntries(command: string, reply: string): string {
  const [name, ...args] = command.split(' ');
  const user = (content: string) => `${JSON.stringify({ type: 'user', message: { role: 'user', content }, timestamp: new Date(T0).toISOString() })}\n`;

  return user(`<command-name>${name}</command-name>\n            <command-message>${name!.slice(1)}</command-message>\n            <command-args>${args.join(' ')}</command-args>`) + user(`<local-command-stdout>${reply}</local-command-stdout>`);
}

/** Where the fake asks a question after Enter: on commands starting `on` (`/model `), showing `screen` (`ASKS`), noting a key typed with `typed`. */
export interface FakeQuestion {
  on?: string;
  screen?: string[];
  typed?: true;
}

/**
 * A Claude Code terminal that takes typed commands: a paste shows in the box, Enter runs it, recording it in the transcript and adding its echo
 * and reply above the box `lag` reads after it clears the box, or first asks a question (`asks`), which Enter answers and Esc cancels; Ctrl+U
 * clears the box. Writes are revision-checked. `unwritten` has no transcript until the first command runs; `path` names its file. `replies` overrides a command's reply; `revealed` is the screen Enter shows until the command
 * runs, as a resize bringing back an earlier reply; `scrolled` keeps a run's echo off the screen; `pasted` redraws the screen once a paste
 * shows; `ignores` lists keys it takes without effect, as a key Claude Code dropped; `redraws` refuses that many writes, as a redraw between read
 * and write.
 */
export function commandTerminal(
  options: {
    screen?: string[];
    asks?: FakeQuestion;
    replies?: Record<string, string>;
    keyAt?: number | null;
    ignores?: string[];
    redraws?: number;
    lag?: number;
    revealed?: string[];
    scrolled?: true;
    unwritten?: true;
    path?: string;
    pasted?: (rows: string[]) => string[];
  } = {},
): FakeCommandTerminal {
  const file = new TranscriptFile(options.path ?? join(mkdtempSync(join(tmpdir(), 'claude-command-')), 'session.jsonl'));
  mkdirSync(dirname(file.path), { recursive: true });
  const transcript = (): TranscriptFile | null => (options.unwritten === true && !existsSync(file.path) ? null : file);
  const ignores = new Set(options.ignores ?? []);
  let redraws = options.redraws ?? 0;
  let base = options.screen ?? IDLE;
  let draft = '';
  let asking: string | null = null;
  let pending: { command: string; reads: number } | null = null;
  let keyAt = options.keyAt ?? null;
  let rev = 1;
  let clock = T0;
  const written: string[] = [];
  const shown = (): string[] => (asking !== null ? (options.asks?.screen ?? ASKS) : draft === '' ? base : (options.pasted ?? ((rows) => rows))(idleWith(draft, base)));
  const echo = (command: string): void => {
    const box = base.map((row) => /^❯\s*$/.test(row)).lastIndexOf(true) - 1;
    const reply = options.replies?.[command] ?? replyTo(command);

    appendFileSync(file.path, commandEntries(command, reply));
    if (options.scrolled !== true) base = [...base.slice(0, box), `❯ ${command}`, `  ⎿  ${reply}`, '', ...base.slice(box)];
  };
  const run = (command: string): void => {
    draft = '';
    base = options.revealed ?? base;
    if ((options.lag ?? 0) === 0) echo(command);
    else pending = { command, reads: options.lag! };
  };

  return {
    shown,
    snapshot: async () => {
      if (pending !== null && pending.reads-- <= 0) {
        echo(pending.command);
        pending = null;
        rev++;
      }

      return { data: shown().join('\r\n'), cols: COLS, rows: ROWS, rev, keyAt };
    },
    write: async (data, at) => {
      if (at !== undefined && redraws > 0) {
        redraws--;
        rev++;
      }

      if (at !== undefined && at !== rev) throw new NotWritten('The screen changed.');
      written.push(data);
      rev++;
      if (ignores.has(data)) return { rev };

      const pasted = /^\u001b\[200~(.*)\u001b\[201~$/.exec(data);

      if (asking !== null) {
        if (data === '\r') run(asking);
        if (data === '\r' || data === ESC) asking = null;
      } else if (pasted !== null && draft === '') draft = pasted[1]!;
      else if (data === CLEAR_LINE) draft = '';
      else if (data === '\r' && draft !== '') {
        if (options.asks !== undefined && draft.startsWith(options.asks.on ?? '/model ')) {
          [asking, draft] = [draft, ''];
          if (options.asks.typed === true) keyAt = clock;
        } else run(draft);
      }

      return { rev };
    },
    written,
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    transcript,
  };
}
