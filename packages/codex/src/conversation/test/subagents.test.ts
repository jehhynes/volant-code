import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptFile } from '@volant/core/transcript/jsonlFile';
import type { Subagent } from '@volant/domain/conversation/subagents';
import { CodexSubagents, NO_BOUNDARY, UNREADABLE_TASK } from '../subagents.js';

const FIXTURES = join(import.meta.dirname, '../../test/fixtures/subagents');
const P = '01a30000-0000-7000-8000-000000000001';
const A = '01a30000-0000-7000-8000-00000000000a';
const B = '01a30000-0000-7000-8000-00000000000b';
const N = '01a30000-0000-7000-8000-00000000000c';
const X = '01a30000-0000-7000-8000-00000000000d';

let home: string;
let readers: CodexSubagents;

/** The session's subagents, failing the test when the read fails. */
async function list(session: { nativeSessionId: string | null; state: 'running' | 'ended' }, from = readers): Promise<Subagent[]> {
  const read = await from.subagents(session);

  if ('error' in read) throw new Error(read.error);
  return read;
}
const live = { nativeSessionId: P, state: 'running' as const };
const ended = { nativeSessionId: P, state: 'ended' as const };

/** Where Codex keeps thread `id`'s rollout in `home`. */
const pathOf = (id: string): string => join(home, 'sessions', '2026', '12', '17', `rollout-2026-12-17T16-00-00-${id}.jsonl`);
const place = (fixture: string, id: string): void => copyFileSync(join(FIXTURES, fixture), pathOf(id));
/** A rollout line in the shape the fixtures hold. */
const line = (type: string, payload: Record<string, unknown>): string => `${JSON.stringify({ timestamp: '2026-12-17T16:10:00.000Z', type, payload })}\n`;
const activity = (kind: string, child: string, path: string): string =>
  line('event_msg', {
    type: 'item_completed',
    thread_id: P,
    turn_id: 'turn-2',
    item: {
      type: 'SubAgentActivity',
      id: `call_${kind}`,
      kind,
      agent_thread_id: child,
      agent_path: path,
    },
  });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'volant-codex-subagents-'));
  mkdirSync(join(home, 'sessions', '2026', '12', '17'), { recursive: true });
  place('parent.jsonl', P);
  place('child-forked.jsonl', A);
  place('child-fresh.jsonl', B);
  place('child-nested.jsonl', N);
  place('child-stray.jsonl', X);
  readers = new CodexSubagents(home);
});

afterEach(() => {
  readers.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});

describe('CodexSubagents.subagents', () => {
  it("lists the session's threads with nested ones after their parent, never a sibling a fork copied in or a thread another lister started", async () => {
    expect(await readers.subagents(live)).toEqual([
      {
        id: A,
        label: 'Kepler · worker',
        task: '/root/review',
        parent: null,
        startedAt: expect.any(Number),
        state: 'unknown',
      },
      {
        id: B,
        label: 'Lorentz · explorer',
        task: '/root/lint',
        parent: null,
        startedAt: expect.any(Number),
        state: 'running',
      },
      {
        id: N,
        label: 'Hubble · worker',
        task: '/root/review/check',
        parent: A,
        startedAt: expect.any(Number),
        state: 'finished',
      },
    ]);
  });

  it('is finished only once its last turn completed and its parent last recorded it completed, and never running once its session ended', async () => {
    // A completed, was given more work (interacted) and its turn completed: not finished until the parent records it.
    expect((await list(live)).find((one) => one.id === A)?.state).toBe('unknown');

    appendFileSync(pathOf(P), activity('completed', A, '/root/review'));
    expect((await list(live)).find((one) => one.id === A)?.state).toBe('finished');

    // B's open turn is no evidence that it runs after its session ended.
    expect((await list(ended)).find((one) => one.id === B)?.state).toBe('unknown');
  });

  it('lists nothing for a session that never started a thread, and says why when its rollout is gone', async () => {
    expect(await readers.subagents({ nativeSessionId: null, state: 'ended' })).toEqual([]);
    expect(
      await readers.subagents({
        nativeSessionId: '01a30000-0000-7000-8000-0000000000ff',
        state: 'running',
      }),
    ).toEqual({
      error: expect.stringMatching(/^Codex has no rollout of thread 01a30000-0000-7000-8000-0000000000ff; it may have been deleted\. Look for it under /),
    });
  });

  it('finds a rollout Codex moved to archived_sessions, with a warm reader and a cold one, and says why once it is gone from both', async () => {
    const archived = (id: string) => join(home, 'archived_sessions', '2026', '12', '17', `rollout-2026-12-17T16-00-00-${id}.jsonl`);
    const move = (id: string) => {
      mkdirSync(join(home, 'archived_sessions', '2026', '12', '17'), { recursive: true });
      copyFileSync(pathOf(id), archived(id));
      rmSync(pathOf(id));
    };
    const ids = async (from: CodexSubagents) => (await list(live, from)).map((one) => one.id);
    const before = await ids(readers);

    move(P);
    move(A);
    expect(await ids(readers)).toEqual(before);
    expect(await readers.conversation(live, A, null)).toMatchObject({ entries: expect.any(Array) });

    const cold = new CodexSubagents(home);

    expect(await ids(cold)).toEqual(before);
    cold.close();

    rmSync(archived(P));
    expect(await readers.subagents(live)).toEqual({ error: expect.stringContaining(`Codex has no rollout of thread ${P}`) });
  });
});

describe('CodexSubagents.conversation', () => {
  it("shows a forked child's own part only: each task from its parent with the parent's readable message, its replies and tool calls", async () => {
    const read = await readers.conversation(live, A, null);

    expect(read).toEqual({
      subagent: expect.objectContaining({ id: A, label: 'Kepler · worker' }),
      revision: expect.any(String),
      entries: [
        {
          role: 'user',
          text: 'New task from /root:\n\nReview the diff in upload.ts.',
        },
        { role: 'assistant', text: 'I will read the diff.' },
        { role: 'tool', text: 'Subagent: /root/review/check' },
        { role: 'tool', text: 'Shell: git diff upload.ts' },
        { role: 'assistant', text: 'The diff looks right.' },
        { role: 'user', text: 'Message from /root:\n\nAlso check the tests.' },
        // A sibling's message has no call in the parent: it takes none of the parent's messages.
        {
          role: 'user',
          text: `Message from /root/lint:\n\n${UNREADABLE_TASK}`,
        },
        { role: 'assistant', text: 'The tests pass.' },
      ],
    });
    expect(JSON.stringify(read)).not.toContain('Inherited');
  });

  it("gives each thread only its own parent's calls, and says a task is not readable when Codex encrypted it", async () => {
    expect(await readers.conversation(live, B, null)).toMatchObject({
      entries: [
        { role: 'user', text: `New task from /root:\n\n${UNREADABLE_TASK}` },
        { role: 'assistant', text: 'Linting upload.ts.' },
        { role: 'user', text: `Message from /root:\n\n${UNREADABLE_TASK}` },
      ],
    });
    expect(await readers.conversation(live, N, null)).toMatchObject({
      entries: [
        {
          role: 'user',
          text: `New task from /root/review:\n\n${UNREADABLE_TASK}`,
        },
        { role: 'assistant', text: 'Checked the tests.' },
      ],
    });
  });

  it('answers the current state and no entries while the rollout still matches the revision, and entries again once it changes', async () => {
    const first = await readers.conversation(live, B, null);
    const revision = 'revision' in first ? first.revision : '';

    expect(await readers.conversation(live, B, revision)).toEqual({
      subagent: expect.objectContaining({ id: B, state: 'running' }),
      revision,
    });

    // A turn's end changes its state alone: the same entries, so no entries again.
    appendFileSync(pathOf(B), line('event_msg', { type: 'task_complete', turn_id: 'turn' }));
    expect(await readers.conversation(live, B, revision)).toEqual({ subagent: expect.objectContaining({ id: B, state: 'unknown' }), revision });

    appendFileSync(pathOf(B), line('event_msg', { type: 'item_completed', thread_id: B, item: { type: 'AgentMessage', id: 'more', content: [{ type: 'Text', text: 'More.' }] } }));
    const next = await readers.conversation(live, B, revision);

    expect(next).toMatchObject({ entries: expect.any(Array) });
    expect('revision' in next && next.revision).not.toBe(revision);
  });

  it('gives the revision of the lines it read, so lines a child writes during the read come with the next one', async () => {
    const first = await readers.conversation(live, B, null);
    const revision = 'revision' in first ? first.revision : '';
    const read = TranscriptFile.prototype.read;
    let appended = false;

    // The child writes its last reply just after this read of its rollout, before the answer is made.
    vi.spyOn(TranscriptFile.prototype, 'read').mockImplementation(async function (this: TranscriptFile, ...args: Parameters<TranscriptFile['read']>) {
      await read.apply(this, args);
      if (!appended && this.path === pathOf(B)) {
        appended = true;
        appendFileSync(
          pathOf(B),
          line('event_msg', { type: 'item_completed', thread_id: B, item: { type: 'AgentMessage', id: 'late', content: [{ type: 'Text', text: 'The late reply.' }] } }),
        );
      }
    });

    const during = await readers.conversation(live, B, revision);
    const duringRevision = 'revision' in during ? during.revision : '';

    vi.restoreAllMocks();

    const after = await readers.conversation(live, B, duringRevision);

    // The reply came after the read, so this answer's revision is the one of what it read, and the next read brings the reply.
    expect(duringRevision).toBe(revision);
    expect(after).toMatchObject({ entries: expect.any(Array) });
    expect('entries' in after && after.entries!.some((entry) => entry.text === 'The late reply.')).toBe(true);
  });

  it("changes the revision when a rollout is replaced by one of the same length after its reader was dropped, or the parent's task text changes", async () => {
    readers.close();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    readers = new CodexSubagents(home, 1_000);

    const first = await readers.conversation(live, A, null);
    const revision = 'revision' in first ? first.revision : '';

    // The same length, other words: the reader that read the old one is gone by then.
    vi.advanceTimersByTime(2_000);
    writeFileSync(pathOf(A), readFileSync(pathOf(A), 'utf8').replace('I will read the diff.', 'I will read the code.'));

    const replaced = await readers.conversation(live, A, revision);

    expect(replaced).toMatchObject({ entries: expect.arrayContaining([{ role: 'assistant', text: 'I will read the code.' }]) });
    expect('revision' in replaced && replaced.revision).not.toBe(revision);

    // The parent's task to the child says something else, its call count unchanged.
    const now = 'revision' in replaced ? replaced.revision : '';

    vi.advanceTimersByTime(2_000);
    writeFileSync(pathOf(P), readFileSync(pathOf(P), 'utf8').replace('Review the diff in upload.ts.', 'Review the code in upload.ts.'));

    const retasked = await readers.conversation(live, A, now);

    expect(retasked).toMatchObject({ entries: expect.arrayContaining([{ role: 'user', text: 'New task from /root:\n\nReview the code in upload.ts.' }]) });
    expect('revision' in retasked && retasked.revision).not.toBe(now);
  });

  it("refuses an ID that is not one of the session's subagents or not an ID at all", async () => {
    expect(await readers.conversation(live, X, null)).toEqual({
      error: 'No such subagent.',
    });
    expect(await readers.conversation(live, '../parent', null)).toEqual({
      error: 'No such subagent.',
    });
  });

  it('says why instead of guessing when a forked child has no line where its own part starts', async () => {
    const lines = readFileSync(pathOf(A), 'utf8').split('\n');

    writeFileSync(
      pathOf(A),
      `${lines
        .slice(
          0,
          lines.findIndex((one) => one.includes('thread_settings_applied')),
        )
        .join('\n')}\n`,
    );

    expect(await readers.conversation(live, A, null)).toEqual({
      error: NO_BOUNDARY,
    });
    // Its inherited history starts nothing of its own: the nested thread is not listed under it.
    expect((await list(live)).map((one) => one.id)).toEqual([A, B]);
  });
});

describe("CodexSubagents' readers", () => {
  it('reads a line only once it is whole', async () => {
    const started = activity('started', '01a30000-0000-7000-8000-0000000000aa', '/root/late');

    await readers.subagents(live);
    appendFileSync(pathOf(P), started.slice(0, 40));
    expect(await list(live)).toHaveLength(3);

    copyFileSync(join(FIXTURES, 'child-fresh.jsonl'), pathOf('01a30000-0000-7000-8000-0000000000aa'));
    writeFileSync(
      pathOf('01a30000-0000-7000-8000-0000000000aa'),
      readFileSync(pathOf('01a30000-0000-7000-8000-0000000000aa'), 'utf8').replaceAll(B, '01a30000-0000-7000-8000-0000000000aa'),
    );
    appendFileSync(pathOf(P), started.slice(40));
    expect((await list(live)).map((one) => one.id)).toContain('01a30000-0000-7000-8000-0000000000aa');
  });

  it('reads a replaced rollout again from its start, dropping what the old one said', async () => {
    expect(await list(live)).toHaveLength(3);

    // A new rollout under the same name, longer than the old one, that starts only B.
    const lines = readFileSync(join(FIXTURES, 'parent.jsonl'), 'utf8').split('\n');
    const replaced = [
      lines[0]!.replace('2026-12-17T16:00', '2026-12-17T17:00'),
      ...lines.filter((one) => one.includes(B)),
      ...Array.from({ length: 20 }, () => lines.at(-2)!),
    ].join('\n');

    writeFileSync(pathOf(P), `${replaced}\n`);
    expect((await list(live)).map((one) => one.id)).toEqual([B]);
  });

  it('shares one read of a rollout between calls that come together', async () => {
    await readers.subagents(live);
    appendFileSync(pathOf(P), activity('completed', A, '/root/review'));

    const read = vi.spyOn(TranscriptFile.prototype, 'read');
    const [one, two] = await Promise.all([readers.subagents(live), readers.subagents(live)]);

    expect(one).toEqual(two);
    expect(read.mock.contexts.filter((file) => (file as TranscriptFile).path === pathOf(P))).toHaveLength(1);
  });

  it('drops a reader once it is not read for its idle time, and every reader on close', async () => {
    const cursors = vi.spyOn(TranscriptFile.prototype, 'cursor');

    readers.close();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    readers = new CodexSubagents(home, 1_000);
    await readers.subagents(live);
    // The session's rollout and each thread it started, the stray one too, which is read to learn its parent.
    expect(cursors).toHaveBeenCalledTimes(5);

    // Read again within the idle time: no new reader.
    vi.advanceTimersByTime(900);
    await readers.subagents(live);
    expect(cursors).toHaveBeenCalledTimes(5);

    vi.advanceTimersByTime(1_000);
    await readers.subagents(live);
    expect(cursors).toHaveBeenCalledTimes(10);

    readers.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drops a reader whose read was under way when it closed, keeping no timer', async () => {
    readers.close();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    readers = new CodexSubagents(home);

    const pending = readers.subagents(live);

    readers.close();
    expect(await pending).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });
});
