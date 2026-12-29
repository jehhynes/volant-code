import { t } from '@volant/shared/language/serverTexts';
import { describe, expect, it } from 'vitest';
import { KEY_TRIES, runsVariant, statusModel, switchVariant } from '../switch.js';
import { COMMAND, SWITCHED, T0, TYPED, agy, paste, rows, showing } from './agyTerminal.js';

describe('statusModel and runsVariant', () => {
  it("read the model and effort at the status line's right, after any mode, and match a variant by its effort and the label's words", () => {
    expect(statusModel(SWITCHED)).toEqual({ label: 'Gemini Hydrogen', effort: 'medium' });
    expect(statusModel(TYPED)).toEqual({ label: 'Gemini Neon', effort: 'medium' });
    expect(statusModel(rows('idle'))).toEqual({ label: 'Gemini 4 Hydrogen', effort: 'low' });
    expect(runsVariant(SWITCHED, 'gemini-4-hydrogen-medium')).toBe(true);
    expect(runsVariant(SWITCHED, 'gemini-4-hydrogen-low')).toBe(false);
    expect(runsVariant(SWITCHED, 'gemini-4-neon-medium')).toBe(false);
    expect(runsVariant(rows('idle'), 'gemini-4-hydrogen-low')).toBe(true);
    expect(runsVariant(showing(SWITCHED, 'Claude Sonnet 5.5 · low'), 'claude-sonnet-5-5-low')).toBe(true);
  });
});

describe('switchVariant', () => {
  it('types /model with the variant and Enter, and counts once the status line names it', async () => {
    const terminal = agy();

    expect(await switchVariant('gemini-4-neon-high', terminal.io())).toBeNull();
    expect(terminal.written).toEqual([paste(COMMAND), '\r']);
  });

  it('refuses where the status line never names the variant, whatever reply shows above, clearing a command left after a dropped Enter', async () => {
    const other = agy({ runs: 'Gemini Neon · medium' });

    expect(await switchVariant('gemini-4-neon-high', other.io())).toBe(`Antigravity did not show gemini-4-neon-high running, so Volant Code recorded no change. Check the Console for its answer to ${COMMAND}.`);

    const dropped = agy({ ignores: ['\r'] });

    expect(await switchVariant('gemini-4-neon-high', dropped.io())).toBe(`Antigravity did not show gemini-4-neon-high running, so Volant Code recorded no change and cleared ${COMMAND} from the input box. Check the Console.`);
    expect(dropped.written).toEqual([paste(COMMAND), '\r', '\u0015']);
    expect(dropped.shown()).toEqual(SWITCHED);
  });

  it('presses neither Enter nor Ctrl+U once the operator types after the paste, and says to clear the command', async () => {
    const terminal = agy({ typedAt: T0 + 1 });

    expect(await switchVariant('gemini-4-neon-high', terminal.io())).toBe(`Antigravity did not show gemini-4-neon-high running, so Volant Code recorded no change. If ${COMMAND} is still in the input box in the Console, clear the box.`);
    expect(terminal.written).toEqual([paste(COMMAND)]);
  });

  it('presses no Enter on a turn that started after the paste, whatever completion row shows above the box, and counts no status line without an idle input box', async () => {
    const turn = agy({ pasted: (rows) => rows.filter((row) => !row.startsWith('> Gemini')) });

    expect((await switchVariant('gemini-4-neon-high', turn.io()))).toContain('recorded no change');
    expect(turn.written).not.toContain('\r');

    // The variant's completion row in earlier output above the box is not the completion.
    const earlier = agy({ pasted: (rows) => ['> Gemini Neon (High)  gemini-4-neon-high', ...rows.filter((row) => !row.startsWith('> Gemini'))] });

    expect(await switchVariant('gemini-4-neon-high', earlier.io())).toContain('recorded no change');
    expect(earlier.written).not.toContain('\r');

    // Already on the variant, with no input box drawn after Enter.
    const boxless = agy({ runs: 'Gemini Hydrogen · medium' });
    const io = boxless.io();
    const snapshot = io.snapshot;

    io.snapshot = async () => {
      const shot = await snapshot();
      return boxless.written.includes('\r') ? { ...shot, data: SWITCHED.filter((row) => !/^(>|─)/.test(row)).join('\r\n') } : shot;
    };
    expect(await switchVariant('gemini-4-hydrogen-medium', io)).toContain('recorded no change');
  });

  it('writes nothing while a turn runs, a prompt shows, the box holds a draft, a key was just typed, or the lane is refused or lost', async () => {
    const status = (text: string) => SWITCHED.map((row, at) => (at === SWITCHED.length - 1 ? row.replace('? for shortcuts', text) : row));
    const cases: Array<[ReturnType<typeof agy>, Parameters<ReturnType<typeof agy>['io']>[0], string]> = [
      [agy({ screen: status('esc to cancel  ') }), {}, 'Antigravity is working. Switch once its turn ends.'],
      [agy({ screen: rows('permission') }), {}, 'Antigravity shows a prompt. Answer the prompt in the Console, then switch.'],
      [agy({ screen: rows('draft') }), {}, 'The input box in the Console holds a draft. Send or clear the draft, then switch.'],
      [agy({ keyAt: T0 - 500 }), {}, 'A key was just typed in the terminal. Try again in a moment.'],
      [agy(), { refused: 'The session ended.' }, 'The session ended.'],
      [agy(), { current: () => false }, t('harness.superseded.error')],
      [agy(), { check: () => 'The page now shows another conversation.' }, 'The page now shows another conversation.'],
    ];

    for (const [terminal, more, why] of cases) {
      expect(await switchVariant('gemini-4-neon-high', terminal.io(more))).toBe(why);
      expect(terminal.written).toEqual([]);
    }
  });

  it('presses neither Enter nor Ctrl+U once a prompt shows after the paste', async () => {
    const permission = rows('permission');
    const terminal = agy({ pasted: () => permission });

    expect(await switchVariant('gemini-4-neon-high', terminal.io())).toBe(`Antigravity did not show ${COMMAND} in its input box, so Volant Code recorded no change. If ${COMMAND} is still in the input box in the Console, clear the box.`);
    expect(terminal.written).toEqual([paste(COMMAND)]);
  });

  it('writes each key again on a fresh screen after a redraw, and gives up on a screen that keeps redrawing', async () => {
    const terminal = agy({ redraws: 3 });

    expect(await switchVariant('gemini-4-neon-high', terminal.io())).toBeNull();

    const busy = agy({ redraws: KEY_TRIES });

    expect(await switchVariant('gemini-4-neon-high', busy.io())).toBe(`The terminal changed before ${COMMAND} was typed. Try again.`);
    expect(busy.written).toEqual([]);
  });
});
