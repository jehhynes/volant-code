import { t } from '@volant/shared/language/serverTexts';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptFile } from '@volant/core/transcript/jsonlFile';
import type { Subagent } from '@volant/domain/conversation/subagents';
import { CodexSubagents } from '../subagents.js';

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
      error: expect.stringMatching(/^Codex has no rollout of thread 01a30000-0000-7000-8000-0000000000ff, which may have been deleted\. Look for the rollout under /),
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
    expect(await readers.conversation(live, A)).toMatchObject({ entries: expect.any(Array) });

    const cold = new CodexSubagents(home);

    expect(await ids(cold)).toEqual(before);
    cold.close();

    rmSync(archived(P));
    expect(await readers.subagents(live)).toEqual({ error: expect.stringContaining(`Codex has no rollout of thread ${P}`) });
  });
});

describe('CodexSubagents.conversation', () => {
  it("shows a forked child's own part only: each task it received by its header, its replies and tool calls, each with its time", async () => {
    const read = await readers.conversation(live, A);

    expect(read).toEqual({
      subagent: expect.objectContaining({ id: A, label: 'Kepler · worker' }),
      identity: expect.any(String),
      entries: [
        { role: 'user', text: `New task from /root:\n\n${t('codex.unreadableTask.note')}`, at: Date.parse('2026-12-17T16:00:27.000Z') },
        { role: 'assistant', text: 'I will read the diff.', at: Date.parse('2026-12-17T16:00:28.000Z') },
        { role: 'tool', text: 'Subagent: /root/review/check', at: Date.parse('2026-12-17T16:00:30.000Z') },
        { role: 'tool', text: 'Shell: git diff upload.ts', at: Date.parse('2026-12-17T16:00:31.000Z') },
        { role: 'assistant', text: 'The diff looks right.', at: Date.parse('2026-12-17T16:00:33.000Z') },
        { role: 'user', text: `Message from /root:\n\n${t('codex.unreadableTask.note')}`, at: Date.parse('2026-12-17T16:00:36.000Z') },
        { role: 'user', text: `Message from /root/lint:\n\n${t('codex.unreadableTask.note')}`, at: Date.parse('2026-12-17T16:00:37.000Z') },
        { role: 'assistant', text: 'The tests pass.', at: Date.parse('2026-12-17T16:00:38.000Z') },
      ],
    });
    expect(JSON.stringify(read)).not.toContain('Inherited');
    expect(await readers.conversation(live, N)).toMatchObject({
      entries: [
        { role: 'user', text: `New task from /root/review:\n\n${t('codex.unreadableTask.note')}` },
        { role: 'assistant', text: 'Checked the tests.' },
      ],
    });
  });

  it('adds what a child appends under the same identity, reading only past what it read, and its state with it', async () => {
    const first = await readers.conversation(live, B);
    const cursors = vi.spyOn(TranscriptFile.prototype, 'cursor');

    expect(first).toMatchObject({ subagent: expect.objectContaining({ id: B, state: 'running' }) });
    expect('entries' in first && first.entries).toHaveLength(3);
    appendFileSync(pathOf(B), line('event_msg', { type: 'item_completed', thread_id: B, item: { type: 'AgentMessage', id: 'more', content: [{ type: 'Text', text: 'More.' }] } }));
    appendFileSync(pathOf(B), line('event_msg', { type: 'task_complete', turn_id: 'turn' }));

    const next = await readers.conversation(live, B);

    // The reader it made at first goes on from where it stopped: no new reader starts the rollout over.
    expect(cursors).not.toHaveBeenCalled();
    expect(next).toMatchObject({
      subagent: expect.objectContaining({ id: B, state: 'unknown' }),
      identity: 'identity' in first ? first.identity : '',
      entries: [...('entries' in first ? first.entries : []), { role: 'assistant', text: 'More.' }],
    });
  });

  it('gives a replaced rollout a new identity, with what the new one says', async () => {
    const first = await readers.conversation(live, A);

    // A new rollout under the same name: its first line differs, as Codex writes a new thread's.
    writeFileSync(pathOf(A), readFileSync(pathOf(A), 'utf8').replace('2026-12-17T16:', '2026-12-17T17:').replace('I will read the diff.', 'I will read the code now, then the tests.'));

    const replaced = await readers.conversation(live, A);

    expect(replaced).toMatchObject({ entries: expect.arrayContaining([expect.objectContaining({ role: 'assistant', text: 'I will read the code now, then the tests.' })]) });
    expect('identity' in replaced && replaced.identity).not.toBe('identity' in first ? first.identity : '');
  });

  it("refuses an ID that is not one of the session's subagents or not an ID at all", async () => {
    expect(await readers.conversation(live, X)).toEqual({
      error: 'No such subagent.',
    });
    expect(await readers.conversation(live, '../parent')).toEqual({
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

    expect(await readers.conversation(live, A)).toEqual({
      error: t('codex.noBoundary.error'),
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
