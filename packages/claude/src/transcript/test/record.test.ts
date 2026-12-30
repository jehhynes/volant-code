import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { recordItems } from '../record.js';

const FIXTURES = join(import.meta.dirname, '../../test/fixtures/transcripts');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('recordItems', () => {
  it("reads the messages and replies of each copy in order, a reply's blocks joined under its first line, progress as an aside", async () => {
    const items = (await recordItems([join(FIXTURES, 'handoff-retired.jsonl'), join(FIXTURES, 'handoff.jsonl')]))!;

    expect(items.slice(0, 3)).toEqual([
      { type: 'message', nativeId: 'r1', text: 'Read the upload code.', at: Date.parse('2026-12-10T21:00:00.000Z') },
      { type: 'reply', nativeId: 'r2', text: 'It sends one request per file.', at: Date.parse('2026-12-10T21:00:05.000Z') },
      { type: 'message', nativeId: 'r3', text: '/clear', at: Date.parse('2026-12-10T21:00:10.000Z') },
    ]);
    expect(items.slice(3).map((item) => [item.type, item.text])).toEqual([
      ['message', 'Add a retry to the upload.'],
      ['reply', 'I will look at the upload code first.'],
      // Thinking that Claude Code displays as an update, which the conversation shows as a reply.
      ['reply', 'The upload sends once; a loop with a counter fits.'],
      ['reply', 'The upload has no retry.\n\nI am adding one with three tries.'],
      ['message', 'Also log each try.'],
      ['reply', 'Each try is logged now.'],
    ]);
  });

  it('counts a line a later copy repeats once, and marks text before a tool call as progress', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'volant-record-'));
    const line = (uuid: string, stop: string | null) => JSON.stringify({ type: 'assistant', uuid, timestamp: '2026-12-10T21:00:00.000Z', message: { id: `msg-${uuid}`, role: 'assistant', stop_reason: stop, content: [{ type: 'text', text: uuid }] } });
    const [first, second] = [join(dir, 'a.jsonl'), join(dir, 'b.jsonl')];

    dirs.push(dir);
    writeFileSync(first, `${line('a1', 'tool_use')}\n`);
    writeFileSync(second, `${line('a1', 'tool_use')}\n${line('a2', 'end_turn')}\n`);
    expect((await recordItems([first, second]))!.map((item) => [item.nativeId, item.aside])).toEqual([['a1', true], ['a2', undefined]]);
    // An earlier copy may be gone; without the current one, there is no record rather than an empty one.
    expect(await recordItems([join(dir, 'gone.jsonl'), second])).toHaveLength(2);
    expect(await recordItems([first, join(dir, 'gone.jsonl')])).toBeNull();
  });
});
