import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, Ticket, WorkItem } from '@volant/domain/model';
import { ClaudeConversationAdapter } from '../adapter.js';
import type { ClaudeConversationDeps } from '../adapter.js';
import { ClaudeTranscripts } from '../../transcript/file.js';
import { heldRecord } from '../../sessions/record.js';
import { projectSlug } from '../../sessions/transcript.js';
import { MemoryConversations, RecordingLog, settling } from './fakes.js';

let dir: string;
let conversations: MemoryConversations;
let sessions: Map<string, Session>;
let folder: string;
let titles: string[];
let logs: string[];
let sessionLogs: RecordingLog[];

const at = (ms: number): string => new Date(Date.UTC(2026, 11, 5, 12) + ms).toISOString();
const user = (uuid: string, text: string, ms: number): string => JSON.stringify({ type: 'user', uuid, timestamp: at(ms), message: { content: text } }) + '\n';
const reply = (uuid: string, parent: string, text: string, ms: number): string =>
  JSON.stringify({ type: 'assistant', uuid, parentUuid: parent, timestamp: at(ms), message: { id: `msg-${uuid}`, model: 'claude', content: [{ type: 'text', text }] } }) + '\n';
const call = (ms: number): string => JSON.stringify({ type: 'assistant', timestamp: at(ms), message: { model: 'claude', content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }] } }) + '\n';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-adapter-'));
  conversations = new MemoryConversations();
  sessions = new Map([['s1', { id: 's1', workItemId: 1, kind: 'task', harness: 'claude', nativeSessionId: 'native-1', shortId: null, cwd: 'D:/acme', state: 'running', stateAt: 1, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 1, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], harnessRecord: heldRecord(true) } as Session]]);
  folder = join(dir, 'projects', projectSlug('D:/acme'));
  mkdirSync(folder, { recursive: true });
  titles = [];
  logs = [];
  sessionLogs = [];
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An adapter reading transcripts in batches of `batchBytes`, with a screen read the test may hold. */
function adapter(batchBytes: number, screen: ClaudeConversationDeps['screen'] = async () => null, extra: Partial<ClaudeConversationDeps> = {}): ClaudeConversationAdapter {
  let id = 0;

  return new ClaudeConversationAdapter(
    {
      store: {
        sessions: { session: (sessionId) => sessions.get(sessionId) ?? null },
        // A session work item, whose titles Claude Code names.
        work: { workItem: (id) => (id === 1 ? ({ id: 1, ticketId: 1, playbook: null } as WorkItem) : null), ticket: (id) => (id === 1 ? ({ id: 1, source: 'adhoc' } as Ticket) : null) },
        conversations,
      },
      transcripts: new ClaudeTranscripts(join(dir, 'projects'), batchBytes),
      claudeConfig: join(dir, '.claude.json'),
      screen,
      input: { reserve: async () => ({ current: () => true, release: () => {} }), write: async () => ({ rev: 0 }), cannotType: () => null },
      now: () => Date.now(),
      newId: () => String(++id),
      harnessTitle: (_workItemId, title) => titles.push(title),
      log: (line) => logs.push(line),
      sessionLog: (session) => sessionLogs[sessionLogs.push(new RecordingLog(conversations, session.id, session.workItemId)) - 1]!,
      delivery: settling(conversations),
      ...extra,
    },
    () => {},
  );
}

const texts = (): string[] => conversations.items('s1').map((item) => (item.type === 'message' ? item.text : item.opening));
const session = (): Session => sessions.get('s1')!;
const update = (patch: Partial<Session>): void => void sessions.set('s1', { ...session(), ...patch });

it('reads a turn an interruption ended as over, as a turn end with stop lines is, and a new prompt as a turn again', () => {
  writeFileSync(join(folder, 'native-1.jsonl'), user('u1', 'Write a story.', 0) + reply('a1', 'u1', 'Once upon', 1));
  const reading = adapter(64 * 1024);

  expect(reading.pending(session())).toBe(true);
  appendFileSync(join(folder, 'native-1.jsonl'), user('i1', '[Request interrupted by user]', 2));
  expect(reading.pending(session())).toBe(false);
  appendFileSync(join(folder, 'native-1.jsonl'), user('u2', 'Shorter, please.', 3));
  expect(reading.pending(session())).toBe(true);
  reading.close();
});

it("stops reading a session's old transcript once it moves to a Claude session whose transcript is not written yet", () => {
  writeFileSync(join(folder, 'native-1.jsonl'), user('u1', 'First.', 0));
  const reading = adapter(64 * 1024);

  reading.readNow(session());
  update({ nativeSessionId: 'native-2' });
  appendFileSync(join(folder, 'native-1.jsonl'), user('u2', 'Old file.', 1));
  reading.readNow(session());
  writeFileSync(join(folder, 'native-2.jsonl'), user('u3', 'Second.', 2));
  reading.readNow(session());

  expect(logs.filter((line) => line.includes('read failed'))).toEqual([]);
  expect(texts()).toEqual(['First.', 'Second.']);
  reading.close();
});

it('keeps reading the new transcript when the session moves to it while a poll reads the old one', async () => {
  writeFileSync(join(folder, 'native-1.jsonl'), user('u1', 'Old.', 0) + Array.from({ length: 30 }, (_, n) => call(n + 1)).join(''));
  const reading = adapter(256);
  const polled = reading.poll([session()]);

  // The poll has read one batch of the old transcript and lets other work run.
  await new Promise((resolve) => setImmediate(resolve));
  update({ nativeSessionId: 'native-2' });
  writeFileSync(join(folder, 'native-2.jsonl'), user('u2', 'New.', 100));
  reading.readNow(session());
  await polled;

  expect(conversations.checkpoint('s1')?.transcript).toMatch(/native-2\.jsonl$/);
  expect(texts()).toContain('New.');
  reading.close();
});

it('stores an entry on the next read after a store write for it failed', () => {
  writeFileSync(join(folder, 'native-1.jsonl'), user('u1', 'Hello.', 0));
  const reading = adapter(64 * 1024);
  const add = vi.spyOn(conversations, 'addMessage').mockImplementationOnce(() => {
    throw new Error('database is locked');
  });

  reading.readNow(session());
  expect(texts()).toEqual([]);
  reading.readNow(session());
  add.mockRestore();

  expect(texts()).toEqual(['Hello.']);
  reading.close();
});

it("hears an ended session's title written after the lines its conversation read before a restart", async () => {
  const path = join(folder, 'native-1.jsonl');

  writeFileSync(path, user('u1', 'Hello.', 0) + Array.from({ length: 10 }, (_, n) => call(n + 1)).join('') + JSON.stringify({ type: 'custom-title', customTitle: 'Renamed' }) + '\n');
  // The conversation read the whole file before the restart; Claude Code's titles are read from the start.
  conversations.setCheckpoint({ sessionId: 's1', transcript: path, offset: statSync(path).size, lastUuid: null, lastAt: null });
  update({ state: 'ended' });
  const reading = adapter(256);

  reading.readEnded(session());
  await reading.poll([]);

  expect(titles).toEqual(['Renamed']);
  reading.close();
});

it('stores nothing after it is closed while a poll waits for the screen', async () => {
  writeFileSync(join(folder, 'native-1.jsonl'), user('u1', 'Hello.', 0) + reply('a1', 'u1', 'Hi.', 1));
  let draw: (value: null) => void = () => {};
  const reading = adapter(64 * 1024, () => new Promise((resolve) => (draw = resolve)));

  const polled = reading.poll([session()]);

  reading.close();
  draw(null);
  await polled;

  expect(texts()).toEqual([]);
  expect(conversations.checkpoint('s1')).toBeNull();
});

it("reads the model and effort an older build's session runs on from its transcript in either mode, and the record's once it names a model", () => {
  const turn = (model: string, effort: string, ms: number): string =>
    JSON.stringify({ type: 'assistant', timestamp: at(ms), effort, message: { model, content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 10, output_tokens: 5 } } }) + '\n';

  writeFileSync(join(folder, 'native-1.jsonl'), user('u1', 'Hello.', 0) + turn('claude-opus-5-1', 'low', 1) + turn('claude-sonnet-5', 'high', 2));
  const reading = adapter(64 * 1024);

  for (const mode of ['terminal', 'structured'] as const) {
    update({ harnessRecord: heldRecord(true, mode), launched: null, effort: null });
    expect(reading.models.running(session())).toEqual({ model: 'claude-sonnet-5', effort: 'high', speed: null });
  }

  // An effort switched since its last turn holds over the transcript's.
  update({ effort: 'low' });
  expect(reading.models.running(session())).toEqual({ model: 'claude-sonnet-5', effort: 'low', speed: null });
  update({ launched: 'claude-opus-5-5', effort: 'medium' });
  expect(reading.models.running(session())).toBeNull();
  reading.close();
});

describe('a prompt the screen shows rewound into the input box', () => {
  const rule = '─'.repeat(30);
  const prompt = (uuid: string, text: string, ms: number): string => JSON.stringify({ ...JSON.parse(user(uuid, text, ms)), parentUuid: null }) + '\n';

  /** A session in the turn of "Fix it.", whose screen a poll has shown running; `polls` reads `box` at `at`, with what `during` does as it is read. */
  async function running() {
    let clock = 1_000;
    let shown = { box: '', status: 'esc to interrupt', rev: 1, during: () => {} };
    const rewound: Array<{ at: number; pending: boolean }> = [];
    const reading: ClaudeConversationAdapter = adapter(
      64 * 1024,
      async () => {
        clock += 50;
        shown.during();
        return { data: [rule, `❯ ${shown.box}`, rule, `  ${shown.status}`].join('\r\n'), cols: 60, rows: 6, rev: shown.rev, keyAt: null };
      },
      { now: () => clock, rewound: (_sessionId, at) => rewound.push({ at, pending: reading.pending(session()) }) },
    );

    writeFileSync(join(folder, 'native-1.jsonl'), prompt('u1', 'Fix it.', 0));
    await reading.poll([session()]);
    shown = { ...shown, rev: 2 };
    await reading.poll([session()]);

    return {
      reading,
      rewound,
      poll: async (box: string, at: number, during = () => {}, status = 'auto mode on') => {
        shown = { box, status, rev: shown.rev + 1, during };
        clock = at;
        await reading.poll([session()]);
      },
    };
  }

  it('ends its turn, dated before that screen was read, with nothing left to read, and a new prompt starts one again', async () => {
    const { reading, rewound, poll } = await running();

    expect(rewound).toEqual([]);
    expect(reading.pending(session())).toBe(true);
    await poll('Fix it.', 5_000);
    // A turn end that still had lines to wait for would be applied late, to the next turn.
    expect(rewound).toEqual([{ at: 5_000, pending: false }]);
    expect(conversations.items('s1')).toMatchObject([{ text: 'Fix it.', withdrawn: true }]);
    appendFileSync(join(folder, 'native-1.jsonl'), prompt('u2', 'Fix it now.', 10));
    expect(reading.pending(session())).toBe(true);
    reading.close();
  });

  it('takes no turn an older screen showed for a newer prompt, whose box still holds it just after Enter', async () => {
    const { reading, rewound, poll } = await running();

    // The screen still shows the first prompt's turn; by the time the transcript is read, that turn ended and the next prompt was sent.
    await poll('', 5_000, () => appendFileSync(join(folder, 'native-1.jsonl'), reply('a1', 'u1', 'Fixed.', 5) + prompt('u2', 'And test it.', 10)), 'esc to interrupt');
    await poll('And test it.', 6_000);
    expect(rewound).toEqual([]);
    expect(conversations.items('s1').map((item) => item.withdrawn)).toEqual([false, false, false]);
    reading.close();
  });

  it('is no rewind when Claude answered it by the time the screen was read, as when the operator recalls it with Up', async () => {
    const { reading, rewound, poll } = await running();

    await poll('Fix it.', 5_000, () => appendFileSync(join(folder, 'native-1.jsonl'), reply('a1', 'u1', 'Fixed.', 5)));
    expect(rewound).toEqual([]);
    expect(conversations.items('s1')).toMatchObject([{ text: 'Fix it.', withdrawn: false }, { opening: 'Fixed.' }]);
    reading.close();
  });
});

it("gives a terminal session's permission mode from its hooks, and never a structured one's", () => {
  const reading = adapter(64 * 1024, undefined, { terminalPermissionMode: () => 'auto' });

  expect(reading.permissionsConfig.current!(session())).toBe('auto');
  expect(reading.permissionsConfig.current!({ ...session(), harnessRecord: heldRecord(true, 'structured') })).toBeNull();
  reading.close();
});
