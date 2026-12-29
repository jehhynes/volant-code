import { cpSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectSlug } from '../../sessions/transcript.js';
import { TranscriptFile } from '../file.js';
import { ClaudeSubagents, NOTHING_RUNNING, claudeSubagents } from '../subagents.js';

const FIXTURES = join(import.meta.dirname, 'fixtures/subagents');
const CWD = 'D:/git/widgets';
const CURRENT = '5b0f0d1e-0000-4000-8000-0000000000c1';
const RETIRED = '5b0f0d1e-0000-4000-8000-0000000000c0';
const session = { nativeSessionId: CURRENT, retiredIds: [RETIRED], cwd: CWD };

let projects: string;
let project: string;

/** Puts a fixture session's transcript and `subagents` folder where Claude Code keeps session `id`'s. */
function place(fixture: string, id: string): void {
  writeFileSync(join(project, `${id}.jsonl`), '');
  cpSync(join(FIXTURES, fixture), join(project, id), { recursive: true });
}

beforeEach(() => {
  projects = mkdtempSync(join(tmpdir(), 'volant-subagents-'));
  project = join(projects, projectSlug(CWD));
  mkdirSync(project);
  place('cur', CURRENT);
  place('old', RETIRED);
});

afterEach(() => rmSync(projects, { recursive: true, force: true }));

const byId = (list: Awaited<ReturnType<typeof claudeSubagents>>) => {
  if ('error' in list) throw new Error(list.error);
  return Object.fromEntries(list.map((one) => [one.id, one]));
};

describe('claudeSubagents', () => {
  it("lists the subagents of the session's current and retired copies from their records, skipping a file whose ID is not one", async () => {
    const list = byId(await claudeSubagents(projects, session, NOTHING_RUNNING));

    expect(Object.keys(list).sort()).toEqual(['a1fore', 'a2back', 'a3nest', 'a4old', 'a5orphan', 'r1old']);
    expect(list['a1fore']).toMatchObject({ label: 'Explore agent', task: 'Map the upload code', parent: null, state: 'finished' });
    expect(list['r1old']).toMatchObject({ label: 'Explore agent', task: 'Read the change log', state: 'finished' });
    expect(typeof list['a1fore']!.startedAt).toBe('number');
  });

  it('nests a subagent under the listed subagent that started it, and not under one no record lists', async () => {
    const list = byId(await claudeSubagents(projects, session, NOTHING_RUNNING));

    expect(list['a3nest']!.parent).toBe('a2back');
    expect(list['a5orphan']!.parent).toBeNull();
  });

  it('reads running only from what the launch shows: a running background task or an open Agent call; else unknown, an old record without `finished` too', async () => {
    const quiet = byId(await claudeSubagents(projects, session, NOTHING_RUNNING));

    expect([quiet['a2back']!.state, quiet['a3nest']!.state, quiet['a4old']!.state]).toEqual(['unknown', 'unknown', 'unknown']);

    const busy = byId(await claudeSubagents(projects, session, { tasks: new Set(['a2back']), agentCalls: new Set(['toolu_nest']), recent: null }));

    expect([busy['a2back']!.state, busy['a3nest']!.state, busy['a4old']!.state]).toEqual(['running', 'running', 'unknown']);
    // A finished record stays finished whatever the launch shows.
    expect(byId(await claudeSubagents(projects, session, { tasks: new Set(['a1fore']), agentCalls: new Set(), recent: null }))['a1fore']!.state).toBe('finished');
  });

  it("counts a subagent of the current copy as working once its transcript changed in the last 30 s and since the running turn began, and no other", async () => {
    const transcript = join(project, CURRENT, 'subagents', 'agent-a1fore.jsonl');
    const meta = join(project, CURRENT, 'subagents', 'agent-a1fore.meta.json');
    const retired = join(project, RETIRED, 'subagents', 'agent-r1old.jsonl');
    const turn = Date.now() - 10_000;
    const state = async (id: string, recent: number | null) => byId(await claudeSubagents(projects, session, { ...NOTHING_RUNNING, recent }))[id]!.state;

    writeFileSync(meta, JSON.stringify({ agentType: 'Explore', description: 'Look', toolUseId: 'toolu_1', spawnDepth: 1 }));
    writeFileSync(join(project, RETIRED, 'subagents', 'agent-r1old.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Old', spawnDepth: 1 }));
    utimesSync(transcript, new Date(), new Date());
    utimesSync(retired, new Date(), new Date());
    expect(await state('a1fore', turn)).toBe('running');
    // A copy a /clear or /resume retired is never this launch's work, nor is a write from before the turn, nor one while no turn runs.
    expect(await state('r1old', turn)).toBe('unknown');
    expect(await state('a1fore', Date.now() + 1_000)).toBe('unknown');
    expect(await state('a1fore', null)).toBe('unknown');

    const old = new Date(Date.now() - 60_000);

    utimesSync(transcript, old, old);
    expect(await state('a1fore', 0)).toBe('unknown');

    // Before the current copy's transcript is written, the last retired copy is still not the current one.
    rmSync(join(project, `${CURRENT}.jsonl`));
    utimesSync(retired, new Date(), new Date());
    expect(await state('r1old', turn)).toBe('unknown');
  });

  it('lists from records alone: a subagent whose transcript cannot be read still lists', async () => {
    const transcript = join(project, CURRENT, 'subagents', 'agent-a1fore.jsonl');

    rmSync(transcript);
    mkdirSync(transcript);
    expect(byId(await claudeSubagents(projects, session, NOTHING_RUNNING))['a1fore']).toBeDefined();
  });

  it('lists none for a session that never started or whose copies have no subagents folder', async () => {
    expect(await claudeSubagents(projects, { ...session, nativeSessionId: null, retiredIds: [] }, NOTHING_RUNNING)).toEqual([]);
    expect(await claudeSubagents(projects, { nativeSessionId: 'other', retiredIds: [], cwd: CWD }, NOTHING_RUNNING)).toEqual([]);
  });
});

describe('ClaudeSubagents', () => {
  let reads: ClaudeSubagents;

  beforeEach(() => {
    reads = new ClaudeSubagents(projects);
  });

  afterEach(() => {
    reads.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const conversation = async (id: string) => {
    const read = await reads.conversation(session, id, NOTHING_RUNNING);

    if ('error' in read) throw new Error(read.error);
    return read;
  };

  it("reads a subagent's prompt, replies and tool calls, each with its time and a failed one with its error, though every line is a sidechain's", async () => {
    const read = await conversation('a1fore');

    expect(read.subagent).toMatchObject({ id: 'a1fore', state: 'finished' });
    expect(read.entries).toEqual([
      { role: 'user', text: 'Map the upload code and say where a retry would go.', at: Date.parse('2026-12-20T10:00:00.000Z') },
      { role: 'assistant', text: 'I will read the upload module.', at: Date.parse('2026-12-20T10:00:01.000Z') },
      { role: 'tool', text: 'Read: D:\\git\\widgets\\upload.ts', at: Date.parse('2026-12-20T10:00:02.000Z') },
      { role: 'tool', text: 'Bash: npm test -- upload', error: 'Exit code 1 FAIL upload.test.ts', at: Date.parse('2026-12-20T10:00:04.000Z') },
      { role: 'assistant', text: 'A retry belongs in `upload()`, around the request.', at: Date.parse('2026-12-20T10:00:06.000Z') },
    ]);
  });

  it('reads only what was appended since its last read, under the same identity', async () => {
    const transcript = join(project, CURRENT, 'subagents', 'agent-a1fore.jsonl');
    const first = await conversation('a1fore');
    const before = statSync(transcript).size;
    const read = TranscriptFile.prototype.read;
    const offsets: number[] = [];

    vi.spyOn(TranscriptFile.prototype, 'read').mockImplementation(function (this: TranscriptFile, scope) {
      offsets.push((scope as { offset: number }).offset);
      return read.call(this, scope);
    });
    writeFileSync(transcript, '{"isSidechain":true,"type":"assistant","message":{"id":"msg_9","content":[{"type":"text","text":"One more thing."}]}}\n', { flag: 'a' });

    const next = await conversation('a1fore');

    expect(offsets[0]).toBe(before);
    expect(next.identity).toBe(first.identity);
    expect(next.entries.at(-1)).toEqual({ role: 'assistant', text: 'One more thing.' });
    expect(next.entries).toHaveLength(first.entries.length + 1);
  });

  it('starts over under a new identity when the transcript is replaced', async () => {
    const transcript = join(project, CURRENT, 'subagents', 'agent-a1fore.jsonl');
    const first = await conversation('a1fore');

    writeFileSync(transcript, '{"isSidechain":true,"type":"user","message":{"role":"user","content":"Start again."}}\n');

    const next = await conversation('a1fore');

    expect(next.identity).not.toBe(first.identity);
    expect(next.entries).toEqual([{ role: 'user', text: 'Start again.' }]);
  });

  it('drops a transcript it has not read for the idle time, and every one on close, leaving no timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    reads = new ClaudeSubagents(projects, 1_000);

    const first = await conversation('a1fore');

    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(vi.getTimerCount()).toBe(0);
    expect((await conversation('a1fore')).identity).not.toBe(first.identity);

    await conversation('r1old');
    expect(vi.getTimerCount()).toBe(2);
    reads.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers no entries for a listed subagent whose transcript is not written yet, and reads a retired copy's subagent", async () => {
    expect((await conversation('a2back')).entries).toEqual([]);
    expect((await conversation('r1old')).entries).toMatchObject([{ role: 'user', text: 'Read the change log.' }]);
  });

  it('takes only an ID the records list, before building any path from it', async () => {
    for (const id of ['../cur', '..', 'a1fore/../a1fore', 'bad id', 'agone', '']) {
      expect(await reads.conversation(session, id, NOTHING_RUNNING)).toEqual({ error: 'No such subagent.' });
    }
  });
});
