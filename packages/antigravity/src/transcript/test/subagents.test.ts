import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TranscriptFile } from '@volant/core/transcript/jsonlFile';
import { AgySubagents, INDEX_IDLE_MS, sentMessage, subagentEntries } from '../subagents.js';
import { parseStep } from '../steps.js';

const FIXTURES = join(import.meta.dirname, '..', '..', 'test', 'fixtures');
/** A recorded conversation that launched one subagent (AG26), and that subagent's own transcript (AG37). */
const PARENT = readFileSync(join(FIXTURES, 'transcript_full.jsonl'), 'utf8');
const CHILD = readFileSync(join(FIXTURES, 'subagent-child.jsonl'), 'utf8');
const PARENT_ID = 'b1380de9-27b1-4f7e-bc66-092cc3c5a42d';
const CHILD_ID = 'f077e7a8-27b6-474f-ab0c-d3dc2a902793';
const NONE = new Set<string>();

const dirs: string[] = [];
const opened: AgySubagents[] = [];

/** A brain folder holding the given conversations' transcripts, and a reader of it. */
function brain(conversations: Record<string, string>) {
  const home = mkdtempSync(join(tmpdir(), 'volant-agy-sub-'));
  const path = (conversation: string) => join(home, conversation, 'transcript_full.jsonl');

  dirs.push(home);
  for (const [conversation, text] of Object.entries(conversations)) {
    mkdirSync(join(home, conversation), { recursive: true });
    writeFileSync(path(conversation), text);
  }

  const reader = new AgySubagents(path);

  opened.push(reader);
  return { home, path, reader };
}

const step = (index: number, fields: Record<string, unknown>) =>
  JSON.stringify({
    step_index: index,
    source: 'MODEL',
    status: 'DONE',
    created_at: `2026-12-15T02:10:${String(index).padStart(2, '0')}Z`,
    ...fields,
  });
const invoke = (index: number, prompt: string, role: string) =>
  step(index, {
    type: 'PLANNER_RESPONSE',
    tool_calls: [
      {
        name: 'invoke_subagent',
        args: { Prompt: prompt, Role: role, TypeName: 'self' },
      },
    ],
  });
const created = (index: number, id: string) =>
  step(index, {
    type: 'GENERIC',
    content: `Created At: x\nCreated the following subagent:\n{\n  "conversationId":  "${id}"\n}`,
  });
const message = (index: number, sender: string, content: string) =>
  step(index, {
    source: 'SYSTEM',
    type: 'SYSTEM_MESSAGE',
    content: `<SYSTEM_MESSAGE>\n[Message] timestamp=x sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${content}\n</SYSTEM_MESSAGE>`,
  });
const reply = (index: number, content: string) => step(index, { type: 'PLANNER_RESPONSE', content });
const lines = (...all: string[]) => `${all.join('\n')}\n`;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const reader of opened.splice(0)) reader.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("an Antigravity session's subagents (AG37)", () => {
  it('lists the subagent its invoke_subagent call made, by its role, type and creation time, finished once its parent holds its message and its turn ended', async () => {
    const { reader } = brain({ [PARENT_ID]: PARENT, [CHILD_ID]: CHILD });

    expect(await reader.subagents({ nativeSessionId: PARENT_ID }, NONE)).toEqual([
      {
        id: CHILD_ID,
        label: 'Single-Word Responder',
        task: 'self',
        parent: null,
        startedAt: Date.parse('2026-12-15T02:07:00Z'),
        state: 'finished',
      },
    ]);
  });

  it("reads running from the launch's hooks, and unknown when neither the hooks nor the transcripts show it working or done", async () => {
    const { reader } = brain({
      [PARENT_ID]: lines(invoke(1, 'Count files', 'Counter'), created(2, 'kid')),
      kid: lines(
        message(0, PARENT_ID, 'Count files'),
        step(1, {
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls' } }],
        }),
      ),
    });
    const states = async (running: ReadonlySet<string>) => ((await reader.subagents({ nativeSessionId: PARENT_ID }, running)) as Array<{ state: string }>).map((one) => one.state);

    expect(await states(new Set(['kid']))).toEqual(['running']);
    expect(await states(NONE)).toEqual(['unknown']);
  });

  it('lists a subagent before its transcript is written, and the subagents a subagent started under it', async () => {
    const { reader } = brain({
      [PARENT_ID]: lines(invoke(1, 'Plan', 'Planner'), created(2, 'planner'), invoke(3, 'Later', 'Late'), created(4, 'late')),
      planner: lines(message(0, PARENT_ID, 'Plan'), invoke(1, 'Check', 'Checker'), created(2, 'checker')),
      checker: lines(message(0, 'planner', 'Check'), reply(1, 'Checked.')),
    });

    expect(((await reader.subagents({ nativeSessionId: PARENT_ID }, NONE)) as Array<{ id: string; parent: string | null }>).map((one) => [one.id, one.parent])).toEqual([
      ['planner', null],
      ['checker', 'planner'],
      ['late', null],
    ]);
  });

  it('skips a created step whose conversation ID is not one a subagent may have, and lists nothing for a session with no conversation yet', async () => {
    const { reader } = brain({
      [PARENT_ID]: lines(invoke(1, 'x', 'Bad'), created(2, '../escape'), invoke(3, 'y', 'Good'), created(4, 'good')),
    });

    expect(((await reader.subagents({ nativeSessionId: PARENT_ID }, NONE)) as Array<{ id: string }>).map((one) => one.id)).toEqual(['good']);
    expect(await reader.subagents({ nativeSessionId: null }, NONE)).toEqual([]);
  });

  it("says why when the session's own transcript is missing", async () => {
    const { reader } = brain({});

    expect(await reader.subagents({ nativeSessionId: 'gone' }, NONE)).toEqual({
      error: expect.stringContaining('could not be read'),
    });
  });

  it("reads a subagent's conversation: its parent's prompt first, not again from its own transcript, and the message it sent as its answer", async () => {
    const { reader } = brain({ [PARENT_ID]: PARENT, [CHILD_ID]: CHILD });
    const read = await reader.conversation({ nativeSessionId: PARENT_ID }, CHILD_ID, null, NONE);

    expect(read).toMatchObject({
      subagent: { id: CHILD_ID, state: 'finished' },
      revision: expect.any(String),
    });
    expect((read as { entries: unknown[] }).entries).toEqual([
      { role: 'user', text: 'Reply with the single word: done' },
      { role: 'assistant', text: 'done' },
      { role: 'assistant', text: 'done' },
    ]);
  });

  it('answers the current state without entries while its transcript still matches the revision the caller has, and entries again once it grows', async () => {
    const { reader, path } = brain({ [PARENT_ID]: PARENT, [CHILD_ID]: CHILD });
    const first = (await reader.conversation({ nativeSessionId: PARENT_ID }, CHILD_ID, null, NONE)) as { revision: string };
    const again = await reader.conversation({ nativeSessionId: PARENT_ID }, CHILD_ID, first.revision, new Set([CHILD_ID]));

    expect(again).toEqual({
      subagent: expect.objectContaining({ state: 'running' }),
      revision: first.revision,
    });

    appendFileSync(path(CHILD_ID), `${reply(9, 'Also this.')}\n`);
    expect(await reader.conversation({ nativeSessionId: PARENT_ID }, CHILD_ID, first.revision, NONE)).toMatchObject({
      entries: expect.arrayContaining([{ role: 'assistant', text: 'Also this.' }]),
    });
  });

  it('gives the revision of what it read, so a step the child writes during the read comes with the next one', async () => {
    const { reader, path } = brain({ [PARENT_ID]: PARENT, [CHILD_ID]: CHILD });
    const first = (await reader.conversation({ nativeSessionId: PARENT_ID }, CHILD_ID, null, NONE)) as { revision: string };
    const read = TranscriptFile.prototype.read;
    let appended = false;

    // The child writes its last reply just after this read of its transcript, before the answer is made.
    vi.spyOn(TranscriptFile.prototype, 'read').mockImplementation(async function (this: TranscriptFile, ...args: Parameters<TranscriptFile['read']>) {
      await read.apply(this, args);
      if (!appended && this.path === path(CHILD_ID)) {
        appended = true;
        appendFileSync(path(CHILD_ID), `${reply(9, 'The late reply.')}\n`);
      }
    });

    const during = (await reader.conversation({ nativeSessionId: PARENT_ID }, CHILD_ID, first.revision, NONE)) as { revision: string };

    vi.restoreAllMocks();
    expect(during).not.toHaveProperty('entries');
    expect(during.revision).toBe(first.revision);
    expect(await reader.conversation({ nativeSessionId: PARENT_ID }, CHILD_ID, during.revision, NONE)).toMatchObject({
      entries: expect.arrayContaining([{ role: 'assistant', text: 'The late reply.' }]),
    });
  });

  it('changes the revision when the transcript is replaced by one of the same length after its index was dropped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const { reader, path } = brain({ [PARENT_ID]: PARENT, [CHILD_ID]: `${CHILD}${reply(9, 'Alpha.')}\n` });
    const first = (await reader.conversation({ nativeSessionId: PARENT_ID }, CHILD_ID, null, NONE)) as { revision: string };

    vi.advanceTimersByTime(INDEX_IDLE_MS + 1);
    writeFileSync(path(CHILD_ID), `${CHILD}${reply(9, 'Omega.')}\n`);

    const next = await reader.conversation({ nativeSessionId: PARENT_ID }, CHILD_ID, first.revision, NONE);

    expect(next).toMatchObject({ entries: expect.arrayContaining([{ role: 'assistant', text: 'Omega.' }]) });
    expect((next as { revision: string }).revision).not.toBe(first.revision);
  });

  it("refuses an ID that is not one of the session's subagents before it builds any path from it", async () => {
    const { reader } = brain({ [PARENT_ID]: PARENT, [CHILD_ID]: CHILD });

    for (const id of ['../x', '..', 'a/b', 'other']) {
      expect(await reader.conversation({ nativeSessionId: PARENT_ID }, id, null, NONE)).toEqual({ error: expect.stringContaining('No subagent') });
    }
  });

  it("keeps a failed call's error and gives each later message the subagent was sent", () => {
    const steps = [
      message(0, 'p', 'Run it'),
      step(1, {
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }],
      }),
      step(2, {
        type: 'GENERIC',
        exit_code: 1,
        content: 'Command exited with code 1.',
      }),
      message(3, 'p', 'Try again'),
      reply(4, 'Fixed.'),
    ].map((line) => parseStep(JSON.parse(line) as Record<string, unknown>)!);

    expect(subagentEntries(steps, 'Run it')).toEqual([
      { role: 'user', text: 'Run it' },
      {
        role: 'tool',
        text: 'run_command: npm test',
        error: 'Command exited with code 1.',
      },
      { role: 'user', text: 'Try again' },
      { role: 'assistant', text: 'Fixed.' },
    ]);
    expect(sentMessage(parseStep(JSON.parse(message(0, 'system', 'restart')) as Record<string, unknown>)!)).toBeNull();
  });
});

describe('the transcript indexes', () => {
  it('waits for a last line still being written, then reads it once its line end comes', async () => {
    const { reader, path } = brain({
      [PARENT_ID]: lines(invoke(1, 'a', 'A'), created(2, 'a')),
    });
    const ids = async () => ((await reader.subagents({ nativeSessionId: PARENT_ID }, NONE)) as Array<{ id: string }>).map((one) => one.id);

    expect(await ids()).toEqual(['a']);
    const next = `${invoke(3, 'b', 'B')}\n${created(4, 'b')}`;

    appendFileSync(path(PARENT_ID), next.slice(0, next.length - 10));
    expect(await ids()).toEqual(['a']);
    appendFileSync(path(PARENT_ID), `${next.slice(next.length - 10)}\n`);
    expect(await ids()).toEqual(['a', 'b']);
  });

  it('drops what it read from a replaced transcript, of the same size or larger', async () => {
    const { reader, path } = brain({
      [PARENT_ID]: lines(invoke(1, 'a', 'A'), created(2, 'aaaa')),
    });
    const ids = async () => ((await reader.subagents({ nativeSessionId: PARENT_ID }, NONE)) as Array<{ id: string }>).map((one) => one.id);

    expect(await ids()).toEqual(['aaaa']);
    rmSync(path(PARENT_ID));
    writeFileSync(path(PARENT_ID), lines(invoke(1, 'b', 'B'), created(2, 'bbbb')));
    expect(await ids()).toEqual(['bbbb']);
    writeFileSync(path(PARENT_ID), lines(invoke(1, 'c', 'C'), created(2, 'cccc'), invoke(3, 'd', 'D'), created(4, 'dddd')));
    expect(await ids()).toEqual(['cccc', 'dddd']);
  });

  it('answers requests at once alike, drops an index 10 minutes after its last read, and closes every index on close', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { reader, path } = brain({ [PARENT_ID]: PARENT, [CHILD_ID]: CHILD });
      const session = { nativeSessionId: PARENT_ID };
      const [one, two] = await Promise.all([reader.subagents(session, NONE), reader.conversation(session, CHILD_ID, null, NONE)]);

      expect(one).toEqual([expect.objectContaining({ id: CHILD_ID })]);
      expect(two).toMatchObject({ subagent: { id: CHILD_ID } });
      expect(vi.getTimerCount()).toBe(2);

      // With no read for the idle time each index is dropped by its own timer, so a replacement in between is read whole.
      vi.advanceTimersByTime(INDEX_IDLE_MS);
      expect(vi.getTimerCount()).toBe(0);
      writeFileSync(path(PARENT_ID), lines(invoke(1, 'n', 'New'), created(2, 'fresh')));
      expect(((await reader.subagents(session, NONE)) as Array<{ id: string }>).map((each) => each.id)).toEqual(['fresh']);
      expect(vi.getTimerCount()).toBe(1);

      reader.close();
      expect(vi.getTimerCount()).toBe(0);
      expect(await reader.subagents(session, NONE)).toEqual({ error: expect.stringContaining('could not be read') });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pairs each invoke_subagent call with its own result: a failed call makes no subagent and takes no later one', async () => {
    const failed = step(2, { type: 'GENERIC', status: 'ERROR', content: 'invoke_subagent failed: no such type' });
    const { reader } = brain({
      [PARENT_ID]: lines(invoke(1, 'Wrong prompt', 'Failed role'), failed, invoke(3, 'Right prompt', 'Good role'), created(4, 'good')),
      good: lines(reply(1, 'Done.')),
    });
    const session = { nativeSessionId: PARENT_ID };

    expect(await reader.subagents(session, NONE)).toEqual([expect.objectContaining({ id: 'good', label: 'Good role' })]);
    expect(await reader.conversation(session, 'good', null, NONE)).toMatchObject({
      entries: [
        { role: 'user', text: 'Right prompt' },
        { role: 'assistant', text: 'Done.' },
      ],
    });
  });
});
