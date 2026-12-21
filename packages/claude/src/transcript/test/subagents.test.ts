import { cpSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectSlug } from '../../sessions/transcript.js';
import { NOTHING_RUNNING, claudeSubagentConversation, claudeSubagents } from '../subagents.js';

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

    const busy = byId(await claudeSubagents(projects, session, { tasks: new Set(['a2back']), agentCalls: new Set(['toolu_nest']) }));

    expect([busy['a2back']!.state, busy['a3nest']!.state, busy['a4old']!.state]).toEqual(['running', 'running', 'unknown']);
    // A finished record stays finished whatever the launch shows.
    expect(byId(await claudeSubagents(projects, session, { tasks: new Set(['a1fore']), agentCalls: new Set() }))['a1fore']!.state).toBe('finished');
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

describe('claudeSubagentConversation', () => {
  it("reads a subagent's prompt, replies and tool calls with the error of one that failed, though every line is a sidechain's", async () => {
    const read = await claudeSubagentConversation(projects, session, 'a1fore', null, NOTHING_RUNNING);

    expect(read).toMatchObject({ subagent: { id: 'a1fore', state: 'finished' } });
    expect('entries' in read && read.entries).toEqual([
      { role: 'user', text: 'Map the upload code and say where a retry would go.' },
      { role: 'assistant', text: 'I will read the upload module.' },
      { role: 'tool', text: 'Read: D:\\git\\widgets\\upload.ts' },
      { role: 'tool', text: 'Bash: npm test -- upload', error: 'Exit code 1 FAIL upload.test.ts' },
      { role: 'assistant', text: 'A retry belongs in `upload()`, around the request.' },
    ]);
  });

  it('answers the state alone while the transcript still matches `since`, and the entries again once it changes', async () => {
    const first = await claudeSubagentConversation(projects, session, 'a1fore', null, NOTHING_RUNNING);

    if ('error' in first) throw new Error(first.error);
    const same = await claudeSubagentConversation(projects, session, 'a1fore', first.revision, NOTHING_RUNNING);

    expect(same).toEqual({ subagent: first.subagent, revision: first.revision });

    const transcript = join(project, CURRENT, 'subagents', 'agent-a1fore.jsonl');
    const before = statSync(transcript).size;

    writeFileSync(transcript, '{"isSidechain":true,"type":"assistant","message":{"id":"msg_9","content":[{"type":"text","text":"One more thing."}]}}\n', { flag: 'a' });
    expect(statSync(transcript).size).toBeGreaterThan(before);

    const changed = await claudeSubagentConversation(projects, session, 'a1fore', first.revision, NOTHING_RUNNING);

    expect('entries' in changed && changed.entries?.at(-1)).toEqual({ role: 'assistant', text: 'One more thing.' });
  });

  it("answers no entries for a listed subagent whose transcript is not written yet, and reads a retired copy's subagent", async () => {
    expect(await claudeSubagentConversation(projects, session, 'a2back', null, NOTHING_RUNNING)).toMatchObject({ entries: [], revision: '-' });
    expect(await claudeSubagentConversation(projects, session, 'r1old', null, NOTHING_RUNNING)).toMatchObject({ entries: [{ role: 'user', text: 'Read the change log.' }] });
  });

  it('takes only an ID the records list, before building any path from it', async () => {
    for (const id of ['../cur', '..', 'a1fore/../a1fore', 'bad id', 'agone', '']) {
      expect(await claudeSubagentConversation(projects, session, id, null, NOTHING_RUNNING)).toEqual({ error: 'No such subagent.' });
    }
  });
});
