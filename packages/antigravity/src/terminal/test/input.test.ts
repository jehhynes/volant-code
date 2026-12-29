import { t } from '@volant/shared/language/serverTexts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { DeliveryOutcome, SendGuard } from '@volant/domain/contract/conversation';
import { NotWritten } from '@volant/domain/harnesses/sessionWrites';
import { AgyInput, CONFIRM_MS, INPUT_BOX_WAIT_MS, interruptAgy, pasteText } from '../input.js';

const FIXTURES = join(import.meta.dirname, '..', '..', 'test', 'fixtures');
/** A recorded screen as the holder's snapshot data: its rows, drawn with line ends. */
const data = (name: string) => readFileSync(join(FIXTURES, `screen-${name}.txt`), 'utf8').trimEnd().split('\n').join('\r\n');

/** A session whose screens follow `screens` (the last repeats) and whose transcript confirms a message once `confirmAfter` writes happened. */
function session(screens: string[], options: { confirmAfter?: number; write?: (data: string, ifRev?: number) => Promise<{ rev: number }> } = {}) {
  let at = 0;
  const shown = [...screens];
  const writes: Array<{ data: string; ifRev?: number }> = [];
  const input = new AgyInput('s1', {
    snapshot: async () => ({ data: data(shown.length > 1 ? shown.shift()! : shown[0]!), cols: 120, rows: 40, rev: 3, keyAt: null }),
    write:
      options.write ??
      (async (written, ifRev) => {
        writes.push({ data: written, ...(ifRev === undefined ? {} : { ifRev }) });
        return { rev: 4 };
      }),
    confirmed: () => options.confirmAfter !== undefined && writes.length >= options.confirmAfter,
    now: () => at,
    sleep: async (ms) => void (at += ms),
    log: () => {},
  });

  return { input, writes };
}

const guard = (patch: Partial<SendGuard> = {}): SendGuard => ({ check: () => null, reserve: async () => ({ current: () => true, release: () => {} }), ...patch });

async function send(input: AgyInput, text: string, given = guard()): Promise<DeliveryOutcome> {
  let outcome: DeliveryOutcome | null = null;

  await input.send(text, (one) => void (outcome = one), given);

  return outcome!;
}

describe('AgyInput', () => {
  it('pastes on the screen it read under the reservation, then submits, and counts the message sent once its step shows', async () => {
    const { input, writes } = session(['idle'], { confirmAfter: 2 });
    const pasting = vi.fn();

    expect(await send(input, 'Line one\r\nline\ttwo\u0007', guard({ pasting }))).toEqual({ delivery: 'sent' });
    expect(writes).toEqual([{ data: '\u001b[200~Line one\nline two\u001b[201~', ifRev: 3 }, { data: '\r' }]);
    expect(pasting).toHaveBeenCalledTimes(1);
  });

  it('hands a message back while a prompt, a draft or a turn holds it, and the messages behind it too', async () => {
    expect(await send(session(['permission']).input, 'hi')).toEqual({ delivery: 'held', hold: { on: 'session', reason: 'a prompt is open in the terminal' } });
    expect(await send(session(['draft']).input, 'hi')).toEqual({ delivery: 'held', hold: { on: 'session', reason: "the terminal's input box holds a draft" } });

    const running = session(['running']);
    const outcomes: DeliveryOutcome[] = [];
    const first = running.input.send('one', (one) => outcomes.push(one), guard());
    const second = running.input.send('two', (one) => outcomes.push(one), guard());

    await Promise.all([first, second]);
    expect(outcomes).toEqual([{ delivery: 'held', hold: { on: 'session', reason: 'Antigravity is in its turn' } }, { delivery: 'held', hold: { on: 'queue' } }]);
    expect(running.writes).toEqual([]);
  });

  it('holds back for what the server says under its reservation, and types nothing for a refused reservation or an ended session', async () => {
    const blocked = session(['idle']);

    expect(await send(blocked.input, 'hi', guard({ blocked: () => ({ on: 'session', reason: 'An answer is open.' }) }))).toEqual({ delivery: 'held', hold: { on: 'session', reason: 'An answer is open.' } });
    expect(await send(session(['idle']).input, 'hi', guard({ reserve: async () => ({ refused: 'Stopped.' }) }))).toEqual({ delivery: 'not-sent', error: 'Stopped.' });
    expect(await send(session(['idle']).input, 'hi', guard({ check: () => 'The session ended.' }))).toEqual({ delivery: 'not-sent', error: 'The session ended.' });
    expect(blocked.writes).toEqual([]);
  });

  it('waits for an empty input box, and gives up when none shows', async () => {
    const waiting = session(['escAgain', 'escAgain', 'idle'], { confirmAfter: 2 });

    expect(await send(waiting.input, 'hi')).toEqual({ delivery: 'sent' });

    const none = new AgyInput('s1', { snapshot: async () => ({ data: 'starting', cols: 40, rows: 4, rev: 1, keyAt: null }), write: async () => ({ rev: 1 }), confirmed: () => false, now: (() => { let at = 0; return () => (at += 1_000); })(), sleep: async () => {}, log: () => {} });

    expect(await send(none, 'hi')).toEqual({ delivery: 'not-sent', error: expect.stringContaining(`within ${INPUT_BOX_WAIT_MS / 1000} seconds`) });
  });

  it('settles a message as uncertain, never typed again, when its step never shows or a write after the paste fails', async () => {
    expect(await send(session(['idle']).input, 'hi')).toEqual({ delivery: 'uncertain', error: t('antigravity.unconfirmed.error') });
    expect(CONFIRM_MS).toBeGreaterThan(0);

    let writes = 0;
    const failing = session(['idle'], { write: async () => (++writes === 2 ? Promise.reject(new Error('lost')) : { rev: 4 }) });

    expect(await send(failing.input, 'hi')).toEqual({ delivery: 'uncertain', error: `${t('antigravity.unconfirmed.error')} lost` });
  });

  it('reads the screen again after the holder refused a stale paste, and pastes on the new one', async () => {
    let tries = 0;
    const stale = session(['idle'], { confirmAfter: 0, write: async (_data, ifRev) => (ifRev !== undefined && ++tries === 1 ? Promise.reject(new NotWritten('moved')) : { rev: 4 }) });

    expect(await send(stale.input, 'hi')).toEqual({ delivery: 'sent' });
    expect(tries).toBe(2);
    expect(pasteText('  /x\u0000 ')).toBe('/x');
  });
});

describe('interruptAgy', () => {
  it('sends one Esc while a turn runs, and refuses on a prompt or with no turn', async () => {
    let at = 0;
    const screens = ['running', 'interrupted'];
    const writes: string[] = [];
    const io = (first: string) => ({
      snapshot: async () => ({ data: data(screens.length > 0 && first === 'running' ? screens.shift()! : first), cols: 120, rows: 40, rev: 1, keyAt: null }),
      write: async (written: string) => void writes.push(written),
      check: () => null,
      reserve: async () => ({ current: () => true, release: () => {} }),
      now: () => at,
      sleep: async (ms: number) => void (at += ms),
    });

    expect(await interruptAgy(io('running'))).toBeNull();
    expect(writes).toEqual(['\u001b']);
    expect(await interruptAgy(io('permission'))).toBe('Antigravity shows a prompt. Answer the prompt, or press Esc in the Console.');
    expect(await interruptAgy(io('idle'))).toBe('No turn is running.');
  });
});
