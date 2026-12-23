import { describe, expect, it, vi } from 'vitest';
import plugin from '../server.js';
import { DictationLog, endLine, LINE_CHARS, lineQueue, LINES_WAITING, TRACE_CHARS } from '../dictationLog.js';
import type { Line, LoggedEnd } from '../dictationLog.js';

const END: LoggedEnd = { reason: 'failed', cause: 'error:network', ms: 61_250, sinceResultMs: 820, finals: 14, detail: 'results=14 held=reused', notable: true, trace: '+0 start +5 end:error:network' };
const settle = () => new Promise((done) => setTimeout(done, 0));

describe("a dictation's lines for the server log", () => {
  it('say how it ended, the page around it and, for one to diagnose, its trace', () => {
    expect(endLine(END, 'browser="x"')).toBe('Dictation ended: reason=failed cause=error:network ran=61.3s sinceResult=0.8s finals=14 results=14 held=reused browser="x" trace="+0 start +5 end:error:network"');
    expect(endLine({ ...END, sinceResultMs: null, detail: '', trace: '' }, 'browser="x"')).toBe('Dictation ended: reason=failed cause=error:network ran=61.3s sinceResult=none finals=14 browser="x"');
  });

  it('keep the newest events that fit', () => {
    const page = { listening: vi.fn(), interim: vi.fn(), final: vi.fn(), notice: vi.fn(), ended: vi.fn() };
    const log = new DictationLog(page, { now: () => 0, ended: () => {}, noticed: () => {} });

    for (let i = 0; i < 200; i++) log.note(`an event with a long enough name ${i}`);
    expect(log.trace().length).toBeLessThanOrEqual(TRACE_CHARS + 1);
    expect(log.trace()).toMatch(/^… \+0 an event .*name 199$/);
  });

  it('go in order, those with no answer again before the next one, the oldest of too many dropped', async () => {
    const sent: string[] = [];
    let up = false;
    const add = lineQueue(async ({ text }) => {
      if (!up) throw new Error('offline');
      sent.push(text);
    });

    for (let i = 0; i < LINES_WAITING + 2; i++) add({ text: `line ${i}`, warn: false });
    await settle();
    up = true;
    add({ text: 'a "quoted"\nline', warn: true });
    await settle();
    expect(sent).toHaveLength(LINES_WAITING);
    expect([sent[0], sent.at(-1)]).toEqual(['line 3', 'a "quoted"-line']);
  });

  it('are written by the server module at their level, refusing text that could forge a line', async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const write = plugin.create!({}, { log } as never).routes!['log']!;

    await write({ text: 'one', warn: false } satisfies Line, null as never);
    await write({ text: 'two', warn: true } satisfies Line, null as never);
    expect([log.info.mock.calls, log.warn.mock.calls]).toEqual([[['one']], [['two']]]);
    for (const text of ['a\nforged', 'x'.repeat(LINE_CHARS + 1), '', 5]) await expect(write({ text }, null as never)).rejects.toThrow('Expected');
  });
});
