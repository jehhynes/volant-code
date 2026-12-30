import { t } from '@volant/shared/language/serverTexts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { KEY_TRIES, commandOutput, typeCommands } from '../command.js';
import type { CommandStep } from '../command.js';
import { CLEAR_LINE } from '../input.js';
import { ASKS, IDLE, SWITCHED, T0, commandEntries, commandTerminal, idleWith, paste } from './commandTerminal.js';

/** The switch's ports over a fake terminal, with the session's lane. */
function io(terminal: ReturnType<typeof commandTerminal>, { refused = null as string | null, lost = false, check = () => null as string | null, current = () => !lost } = {}) {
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

const MODEL: CommandStep = { command: '/model claude-sonnet-5-5', took: (reply) => reply.startsWith('Set model to ') };
const EFFORT: CommandStep = { command: '/effort low', took: (reply) => reply.startsWith('Set effort level to low (') };

describe('commandOutput', () => {
  it("reads the first line of the reply recorded after the command's own entry, only from what the transcript gained since it began", () => {
    const transcript = commandTerminal().transcript()!;
    const said = 'Set effort level to low (saved as your default for new sessions): Quick, straightforward implementation with minimal overhead';

    appendFileSync(transcript.path, commandEntries('/effort low', said));

    const output = commandOutput(() => transcript, '/effort low');

    expect(output.reply()).toBeNull();
    appendFileSync(transcript.path, commandEntries('/effort high', 'Set effort level to high (saved as your default for new sessions)'));
    expect(output.reply()).toBeNull();
    appendFileSync(transcript.path, commandEntries('/effort low', `${said}\nsecond line`));
    expect(output.reply()).toBe(said);
    output.close();
  });
});

describe('typeCommands', () => {
  it('types each command and Enter under one hold of the lane, and answers "Switch model?" with Enter', async () => {
    const terminal = commandTerminal({ asks: {} });
    const { io: ports, lane } = io(terminal);

    expect(await typeCommands([MODEL, EFFORT], ports, terminal.transcript)).toEqual({ took: 2, why: null });
    expect(terminal.written).toEqual([paste(MODEL.command), '\r', '\r', paste(EFFORT.command), '\r']);
    expect(lane).toMatchObject({ taken: 1, released: 1 });
  });

  it("types nothing in a subagent's view, where the command would go to the subagent", async () => {
    const terminal = commandTerminal({ screen: idleWith('\u001b[2mMessage @general-purpose…\u001b[22m') });
    const { io: ports } = io(terminal);
    const { took, why } = await typeCommands([MODEL], ports, terminal.transcript);

    expect([took, why, terminal.written]).toEqual([0, t('claude.switchSubagent.error'), []]);
  });

  it('takes /effort max, which Claude Code applies for this session only', async () => {
    const max: CommandStep = { command: '/effort max', took: (reply) => reply.startsWith('Set effort level to max (') };
    const terminal = commandTerminal({ replies: { '/effort max': 'Set effort level to max (this session only): Maximum capability with deepest reasoning.' } });

    expect(await typeCommands([max], io(terminal).io, terminal.transcript)).toEqual({ took: 1, why: null });
  });

  it('stops at a reply that says the command did not take, saying what took before', async () => {
    const terminal = commandTerminal({ replies: { '/effort low': 'CLAUDE_CODE_EFFORT_LEVEL=high overrides this session — clear it and low takes over' } });

    expect(await typeCommands([MODEL, EFFORT], io(terminal).io, terminal.transcript)).toEqual({
      took: 1,
      why: 'Claude Code answered /effort low with "CLAUDE_CODE_EFFORT_LEVEL=high overrides this session — clear it and low takes over", so Volant Code recorded no effort change. The new model applies.',
    });

    const silent = commandTerminal();
    const ports = io(silent).io;
    const write = ports.write;

    // The effort's Enter is dropped after the model took.
    ports.write = (data: string, rev?: number) => (data === '\r' && silent.written.includes(paste(EFFORT.command)) ? (silent.written.push(data), Promise.resolve({ rev: rev! })) : write(data, rev));
    expect(await typeCommands([MODEL, EFFORT], ports, silent.transcript)).toEqual({ took: 1, why: 'Claude Code did not answer /effort low, so Volant Code recorded no effort change. Check the Console. The new model applies.' });

    const refused = commandTerminal({ replies: { '/model claude-sonnet-5-5': 'API error: 400 unknown provider for model claude-sonnet-5-5 · model not changed' } });

    expect((await typeCommands([MODEL, EFFORT], io(refused).io, refused.transcript)).took).toBe(0);
    expect(refused.written).toEqual([paste(MODEL.command), '\r']);
  });

  it('writes nothing while a turn runs, a prompt shows, the box holds a draft, a key was just typed, or the lane is refused or lost', async () => {
    const working = readFileSync(join(import.meta.dirname, 'fixtures', 'screens', 'focus-working.txt'), 'utf8').split(/\r?\n/);
    const cases: Array<[ReturnType<typeof commandTerminal>, Parameters<typeof io>[1], string]> = [
      [commandTerminal({ screen: working }), {}, 'Claude is working. Switch once its turn ends.'],
      [commandTerminal({ screen: ASKS }), {}, 'Claude Code shows a prompt. Answer the prompt in the Console, then switch.'],
      [commandTerminal({ screen: idleWith('half typed') }), {}, 'The input box in the Console holds a draft. Send or clear the draft, then switch.'],
      [commandTerminal({ keyAt: T0 - 500 }), {}, 'A key was just typed in the terminal. Try again in a moment.'],
      [commandTerminal(), { refused: 'The session ended.' }, 'The session ended.'],
      [commandTerminal(), { lost: true }, t('harness.superseded.error')],
      [commandTerminal(), { check: () => 'The page now shows another conversation.' }, 'The page now shows another conversation.'],
    ];

    for (const [terminal, options, why] of cases) {
      expect(await typeCommands([EFFORT], io(terminal, options).io, terminal.transcript)).toEqual({ took: 0, why });
      expect(terminal.written).toEqual([]);
    }
  });

  it('clears a command Claude Code did not run from the input box', async () => {
    const terminal = commandTerminal({ ignores: ['\r'] });

    expect(await typeCommands([EFFORT], io(terminal).io, terminal.transcript)).toEqual({ took: 0, why: 'Claude Code did not answer /effort low, so Volant Code recorded no effort change. Check the Console.' });
    expect(terminal.written).toEqual([paste(EFFORT.command), '\r', CLEAR_LINE]);
    expect(terminal.shown()).toEqual(IDLE);
  });

  it("takes only this run's reply from the transcript, whatever the recorded screen shows of an earlier run's", async () => {
    const earlier = (terminal: ReturnType<typeof commandTerminal>): void => appendFileSync(terminal.transcript()!.path, commandEntries(EFFORT.command, 'Set effort level to low (saved as your default for new sessions)'));
    // The earlier reply scrolls off as this one is drawn, and the screen shows neither.
    const scrolled = commandTerminal({ screen: SWITCHED, scrolled: true });

    earlier(scrolled);
    expect(await typeCommands([EFFORT], io(scrolled).io, scrolled.transcript)).toEqual({ took: 1, why: null });

    // An earlier reply comes into view while this run is slow, or never runs.
    for (const [lag, took] of [[5, 1], [1e9, 0]] as const) {
      const revealed = commandTerminal({ revealed: SWITCHED, lag });

      earlier(revealed);
      expect((await typeCommands([EFFORT], io(revealed).io, revealed.transcript)).took).toBe(took);
    }

    const dropped = commandTerminal({ screen: SWITCHED, ignores: ['\r'] });

    earlier(dropped);
    expect(await typeCommands([EFFORT], io(dropped).io, dropped.transcript)).toEqual({ took: 0, why: 'Claude Code did not answer /effort low, so Volant Code recorded no effort change. Check the Console.' });
    expect(dropped.written).toEqual([paste(EFFORT.command), '\r', CLEAR_LINE]);

    const refused = commandTerminal({ screen: SWITCHED, replies: { '/effort low': 'Unknown option: low' } });

    earlier(refused);
    expect(await typeCommands([EFFORT], io(refused).io, refused.transcript)).toEqual({ took: 0, why: 'Claude Code answered /effort low with "Unknown option: low", so Volant Code recorded no effort change.' });
  });

  it("reads a transcript Claude Code first writes for the command from its start", async () => {
    const terminal = commandTerminal({ unwritten: true });

    expect(terminal.transcript()).toBeNull();
    expect(await typeCommands([EFFORT], io(terminal).io, terminal.transcript)).toEqual({ took: 1, why: null });
  });

  it('presses no Enter or Ctrl+U once a turn or a prompt shows after the paste', async () => {
    const turn = commandTerminal({ pasted: (rows) => [...rows.slice(0, -1), `${rows.at(-1)} · esc to interrupt`] });

    expect(await typeCommands([EFFORT], io(turn).io, turn.transcript)).toEqual({ took: 0, why: 'Claude Code did not answer /effort low, so Volant Code recorded no effort change. Check the Console.' });
    expect(turn.written).toEqual([paste(EFFORT.command)]);

    const prompt = commandTerminal({ pasted: (rows) => [...rows.slice(0, -4), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'] });

    expect((await typeCommands([EFFORT], io(prompt).io, prompt.transcript)).took).toBe(0);
    expect(prompt.written).toEqual([paste(EFFORT.command)]);
  });

  it('answers only the recorded "Switch model?" question, only for /model, and not after a key typed in the terminal', async () => {
    const unrelated = ASKS.map((row) => (row.trim() === 'Switch model?' ? '  Run the migration?' : row));
    const cases: Array<[ReturnType<typeof commandTerminal>, CommandStep]> = [
      [commandTerminal({ asks: { screen: unrelated } }), MODEL],
      [commandTerminal({ asks: { on: '/effort ' } }), EFFORT],
      [commandTerminal({ asks: { typed: true } }), MODEL],
    ];

    for (const [terminal, step] of cases) {
      expect((await typeCommands([step], io(terminal).io, terminal.transcript)).took).toBe(0);
      expect(terminal.written).toEqual([paste(step.command), '\r']);
    }
  });

  it('writes each key again on a fresh screen after a redraw, and gives up on a screen that keeps redrawing', async () => {
    const terminal = commandTerminal({ redraws: 3 });

    expect(await typeCommands([EFFORT], io(terminal).io, terminal.transcript)).toEqual({ took: 1, why: null });
    expect(terminal.written).toEqual([paste(EFFORT.command), '\r']);

    const busy = commandTerminal({ redraws: KEY_TRIES });

    expect(await typeCommands([EFFORT], io(busy).io, busy.transcript)).toEqual({ took: 0, why: 'The terminal changed before /effort low was typed. Try again.' });
    expect(busy.written).toEqual([]);
  });

  it('writes nothing more once the lane is lost while a screen is read', async () => {
    // The paste is refused as a redraw, and the lane is lost during the fresh read it is retried on.
    let reads = 0;
    const terminal = commandTerminal({ redraws: 1 });
    const snapshot = terminal.snapshot;
    const ports = io(terminal, { current: () => reads < 2 }).io;

    expect(await typeCommands([EFFORT], { ...ports, snapshot: () => (reads++, snapshot()) }, terminal.transcript)).toEqual({ took: 0, why: t('harness.superseded.error') });
    expect(terminal.written).toEqual([]);
  });
});
