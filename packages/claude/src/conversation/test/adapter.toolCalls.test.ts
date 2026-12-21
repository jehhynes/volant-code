import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@volant/domain/model';
import { ClaudeConversationAdapter } from '../adapter.js';
import type { ClaudeConversationDeps } from '../adapter.js';
import { TerminalTools, createToolsLog, toolsLogPath } from '../../terminal/tools.js';
import { ClaudeTranscripts } from '../../transcript/file.js';
import { heldRecord } from '../../sessions/record.js';
import { projectSlug } from '../../sessions/transcript.js';
import { MemoryConversations, RecordingLog, settling } from './fakes.js';

/** A file name whose opens fail as a file another process holds does on Windows. */
const busy = vi.hoisted(() => ({ path: null as string | null }));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();

  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      if (busy.path !== null && String(args[0]).endsWith(busy.path)) throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${busy.path}'`), { code: 'EBUSY' });
      return fs.openSync(...args);
    },
  };
});

/**
 * A Code Mode turn as Claude Code 2.1.353 writes it: an update, a `REPL` script whose two dispatched `Bash` calls are written as virtual lines
 * when they finish, a repeated block in an `api-request-blob` line, a `Poll`, a subagent's call, a plain call, two calls on one line, Volant
 * Code's own `stage` report and the final reply; then a second turn with one call.
 */
const FIXTURE = readFileSync(join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'transcripts', 'code-mode-calls.jsonl'), 'utf8');
const LABELS = ['Bash: sleep 8; echo alpha', 'Bash: echo beta', 'Read: D:/acme/src/checks.ts', 'Grep: TODO', 'Glob: **/*.test.ts'];

let dir: string;
let folder: string;
let conversations: MemoryConversations;
let sessions: Map<string, Session>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-tool-calls-'));
  folder = join(dir, 'projects', projectSlug('D:/acme'));
  mkdirSync(folder, { recursive: true });
  conversations = new MemoryConversations();
  sessions = new Map([['s1', { id: 's1', workItemId: 1, kind: 'task', harness: 'claude', nativeSessionId: 'native-1', shortId: null, cwd: 'D:/acme', state: 'running', stateAt: 1, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 1, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], harnessRecord: heldRecord(true) } as Session]]);
});

afterEach(() => {
  busy.path = null;
  rmSync(dir, { recursive: true, force: true });
});

/** A server's adapter over the test's store. */
function adapter(extra: Partial<ClaudeConversationDeps> = {}): ClaudeConversationAdapter {
  let id = 0;

  return new ClaudeConversationAdapter(
    {
      store: { sessions: { session: (sessionId) => sessions.get(sessionId) ?? null }, work: { workItem: () => null, ticket: () => null }, conversations },
      transcripts: new ClaudeTranscripts(join(dir, 'projects')),
      claudeConfig: join(dir, '.claude.json'),
      screen: async () => null,
      input: { reserve: async () => ({ current: () => true, release: () => {} }), write: async () => ({ rev: 0 }), cannotType: () => null },
      now: () => Date.UTC(2026, 11, 20, 20),
      newId: () => String(++id),
      log: () => {},
      sessionLog: (session) => new RecordingLog(conversations, session.id, session.workItemId),
      delivery: settling(conversations),
      ...extra,
    },
    () => {},
  );
}

const session = (): Session => sessions.get('s1')!;
const transcript = (name = 'native-1') => join(folder, `${name}.jsonl`);

describe('Claude tool calls', () => {
  it("reads the main agent's dispatched and plain calls in line order, each after the entry before it, with the stage report's own call, and no wrapper or subagent call", async () => {
    writeFileSync(transcript(), FIXTURE);
    const reading = adapter();

    // The entries the calls follow are the conversation's own.
    reading.readNow(session());
    reading.close();
    expect(conversations.items('s1').map((item) => [item.type, item.transcriptUuid])).toEqual([
      ['message', 'u1'],
      ['reply', 'a1'],
      ['reply', 'a7'],
      ['message', 'u2'],
      ['reply', 'a9'],
    ]);

    const calls = await adapter().toolCalls(session());

    expect(calls?.map((call) => [call.after, call.label, call.stage === true])).toEqual([...LABELS.map((label) => ['a1', label, false]), ['a1', 'Bash: node "C:/Users/a/.volant/server.js" report stage s1 "2/2 checking"', true], ['u2', 'Bash: npm run lint', false]]);
    expect(calls?.[0]?.at).toBe(Date.parse('2026-12-20T19:40:11.000Z'));
  });

  it('reads none while the session has no transcript, and fails the read of one that cannot be opened for now, so the page can retry', async () => {
    expect(await adapter().toolCalls(session())).toBeNull();

    writeFileSync(transcript(), FIXTURE);
    busy.path = 'native-1.jsonl';
    await expect(adapter().toolCalls(session())).rejects.toThrow('EBUSY');
  });

  it("shows a terminal launch's running calls from its own tools log, and none from another launch's", () => {
    const volantFolder = join(dir, 'volant');
    const reading = adapter({ terminalTools: new TerminalTools(volantFolder) });

    createToolsLog(volantFolder, 'L1');
    appendFileSync(toolsLogPath(volantFolder, 'L1'), `${[{ e: 'turn' }, { e: 'start', id: 'a', tool: 'Bash', input: { command: 'sleep 15; echo a' } }, { e: 'start', id: 'b', tool: 'Bash', input: { command: 'sleep 25; echo b' } }].map((line) => JSON.stringify(line)).join('\n')}\n`);

    expect(reading.activity({ ...session(), launchId: 'L1' })).toBe('Bash: sleep 25; echo b and 1 more');
    appendFileSync(toolsLogPath(volantFolder, 'L1'), `${JSON.stringify({ e: 'end', id: 'b' })}\n`);
    expect(reading.activity({ ...session(), launchId: 'L1' })).toBe('Bash: sleep 15; echo a');
    expect(reading.activity({ ...session(), launchId: 'L2' })).toBeNull();
    reading.close();
  });
});
