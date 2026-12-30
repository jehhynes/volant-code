import { UNREAD_LIMIT } from '@volant/domain/model';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MarkerReading, ObservedSession, HarnessEvent, SessionRunner } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { HOLDER_STOPPED } from '@volant/domain/transitions/observation';
import { ClaudeSignals, LIMIT_READ_MS } from '../signals.js';
import type { ClaudeSignalPorts } from '../signals.js';
import { projectSlug } from '../transcript.js';
import { ClaudeTranscripts } from '../../transcript/file.js';
import { heldRecord } from '../record.js';

const NOW = 1_800_000_000_000;
const RESET = NOW + 2 * 3_600_000;
const prompt = { type: 'user', message: { role: 'user', content: 'Go.' }, origin: { kind: 'human' } };
const usage = { type: 'assistant', message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 2:00pm (America/New_York)" }] }, apiError: 'usage_limit_reached', apiErrorParams: { rate_limit_info: { status: 'rejected', resetsAt: RESET / 1000, rateLimitType: 'five_hour' } }, error: 'rate_limit', isApiErrorMessage: true };

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', harness: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'running', stateAt: NOW - 1_000,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], harnessRecord: heldRecord(true), launchId: 'launch-1', ...patch,
  };
}

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/**
 * Claude's signals over the given sessions, with the held runner's markers by native ID and its reads, which list every session asked as running
 * unless a test gives its own, and a projects folder of its own.
 */
function signals(sessions: Session[], markers: { held?: Record<string, MarkerReading> } = {}, reads: { held?: SessionRunner['observe'] } = {}) {
  const projects = mkdtempSync(join(tmpdir(), 'volant-signals-'));
  const sent: HarnessEvent[] = [];
  const logs: string[] = [];
  const gone: Array<() => void> = [];
  let now = NOW;
  let screen: () => Promise<{ data: string; cols: number; rows: number; keyAt: number | null } | null> = async () => null;
  const warnings: string[] = [];
  const running: SessionRunner['observe'] = async (asked) => ({ sessions: asked.map((one): ObservedSession => ({ sessionId: one.id, state: 'running', detail: null })) });
  const ports: ClaudeSignalPorts = {
    started: () => sessions.filter((one) => one.state !== 'starting'),
    active: () => sessions.filter((one) => one.state !== 'ended'),
    session: (id) => sessions.find((one) => one.id === id) ?? null,
    held: { markers: vi.fn((asked: Session[]) => new Map(Object.entries(markers.held ?? {}).filter(([id]) => asked.some((one) => one.nativeSessionId === id)))), observe: vi.fn(reads.held ?? running) },
    repeated: { warn: (_key, line) => warnings.push(line), recovered: () => {} },
    transcripts: new ClaudeTranscripts(projects),
    readRoster: vi.fn(async () => {}),
    onHolderGone: (listener) => gone.push(listener),
    screen: () => screen(),
    send: (event) => sent.push(event),
    now: () => now,
    log: (line) => logs.push(line),
  };

  folders.push(projects);

  return {
    signals: new ClaudeSignals(ports),
    ports,
    sent,
    logs,
    warnings,
    holderGone: () => gone.forEach((listener) => listener()),
    at: (time: number) => (now = time),
    screen: (answer: typeof screen) => (screen = answer),
    transcript: (one: Session, lines: unknown[]) => {
      const dir = join(projects, projectSlug(one.cwd));

      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${one.nativeSessionId}.jsonl`), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
    },
  };
}

const marker = (state: 'running' | 'idle' | 'failed', detail: string | null = null, patch: Partial<MarkerReading> = {}): MarkerReading => ({ at: NOW, observed: { state, detail }, ...patch });

describe("Claude's signals", () => {
  it("sends the state a held session's marker shows, with the limit its transcript shows for a failed turn, and no roster read", () => {
    const held = session();
    const s = signals([held], { held: { 'native-1': marker('failed', 'rate_limit') } });

    s.transcript(held, [prompt, usage]);
    s.signals.read();
    expect(s.sent).toEqual([{ type: 'state-observed', sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ kind: 'usage', resetsAt: RESET, exact: true }), launchId: 'launch-1' }]);
    expect(s.ports.readRoster).not.toHaveBeenCalled();
  });

  it("sends a limit with no reset time for a failed rate_limit turn whose transcript shows none, from a marker and from a read", async () => {
    const held = session();
    // A `StopFailure` marker joins the error and the reply's text, as recorded (claude-code.md M100).
    const joined = "rate_limit: You've hit your 5-hour limit · resets 2:19pm (America/New_York)";
    const s = signals([held], { held: { 'native-1': marker('failed', joined) } });

    s.transcript(held, [prompt]);
    s.signals.read();
    expect(s.sent).toEqual([{ type: 'state-observed', sessionId: 's1', state: 'failed', detail: joined, limit: UNREAD_LIMIT, launchId: 'launch-1' }]);

    const running = session({ state: 'running' });
    const read = signals([running], {}, { held: async (asked) => ({ sessions: asked.map((one): ObservedSession => ({ sessionId: one.id, state: 'failed', detail: 'rate_limit' })) }) });

    read.transcript(running, [prompt]);
    expect((await read.signals.observe([running])).sessions).toEqual([{ sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: UNREAD_LIMIT }]);
  });

  it("reads the limit a held session's new ID stopped at from that ID's transcript, as after /clear, or a limit with no reset time", async () => {
    const held = session({ state: 'running' });
    const moved = (nativeSessionId: string) => async () => ({ sessions: [], identities: [{ sessionId: 's1', nativeSessionId, shortId: nativeSessionId.slice(0, 8), state: 'failed' as const, detail: 'rate_limit' }] });
    const s = signals([held], {}, { held: moved('native-2') });

    s.transcript({ ...held, nativeSessionId: 'native-2' }, [prompt, usage]);
    expect((await s.signals.observe([held])).identities).toEqual([expect.objectContaining({ nativeSessionId: 'native-2', limit: expect.objectContaining({ kind: 'usage', resetsAt: RESET, exact: true }) })]);

    const unread = signals([held], {}, { held: moved('native-3') });

    expect((await unread.signals.observe([held])).identities).toEqual([expect.objectContaining({ nativeSessionId: 'native-3', limit: UNREAD_LIMIT })]);
  });

  it("tells the permission mode a session's marker last said, also once an event says none, and none for its next launch", () => {
    const one = session();
    const held: Record<string, MarkerReading> = { 'native-1': marker('running', null, { permissionMode: 'auto' }) };
    const { signals: read } = signals([one], { held });

    expect(read.permissionMode(one)).toBeNull();
    read.read();
    expect(read.permissionMode(one)).toBe('auto');
    held['native-1'] = marker('running');
    read.read();
    expect(read.permissionMode(one)).toBe('auto');
    // Restarted in a mode chosen on the page: the earlier launch's mode must not replace it.
    expect(read.permissionMode({ ...one, launchId: 'launch-2' })).toBeNull();
  });

  it("asks for no marker of a session Volant Code does not hold, nor of another harness's session", () => {
    const unheld = session({ harnessRecord: null });
    const other = session({ id: 's2', harness: 'codex', nativeSessionId: 'thread-2', harnessRecord: null });
    const s = signals([unheld, other], { held: { 'native-1': marker('idle'), 'thread-2': marker('idle') } });

    s.signals.read();
    expect(s.ports.held.markers).toHaveBeenCalledWith([]);
    expect(s.sent).toEqual([]);
  });

  it('asks for one roster read per new marker of an ended session, since only it can revive one', () => {
    const ended = session({ state: 'ended', released: true });
    const s = signals([ended, session({ id: 's2', nativeSessionId: 'native-2', cwd: 'D:/git/gears', state: 'idle' })], { held: { 'native-1': marker('idle') } });

    s.signals.read();
    s.signals.read();
    expect(s.ports.readRoster).toHaveBeenCalledTimes(1);
    expect(s.sent).toEqual([]);
  });

  it('finds a limit written after the turn end once, and stops reading it once the turn end is older than the read window', () => {
    const idle = session({ state: 'idle', stateAt: NOW - 1_000 });
    const s = signals([idle]);

    s.transcript(idle, [prompt]);
    s.signals.read();
    expect(s.sent).toEqual([]);

    s.transcript(idle, [prompt, usage]);
    s.signals.read();
    s.signals.read();
    expect(s.sent).toEqual([{ type: 'limit-found', sessionId: 's1', limit: expect.objectContaining({ resetsAt: RESET }), launchId: 'launch-1' }]);

    s.at(NOW + LIMIT_READ_MS);
    s.transcript(idle, [prompt, usage, prompt, usage]);
    s.signals.read();
    expect(s.sent).toHaveLength(1);
  });

  it('ends the live held sessions when the holder is gone, but not a starting, ended or unheld one', () => {
    const s = signals([
      session(),
      session({ id: 's2', state: 'idle' }),
      session({ id: 's3', state: 'starting' }),
      session({ id: 's4', state: 'ended' }),
      session({ id: 's5', harnessRecord: null }),
    ]);

    s.holderGone();
    expect(s.sent).toEqual([
      { type: 'session-ended', sessionId: 's1', cause: HOLDER_STOPPED, launchId: 'launch-1' },
      { type: 'session-ended', sessionId: 's2', cause: HOLDER_STOPPED, launchId: 'launch-1' },
    ]);
    expect(s.logs).toEqual(['session s1 ended: the terminal host stopped', 'session s2 ended: the terminal host stopped']);
  });

  it("reads held sessions from the holder's list and no other, and skips the holder read when every held session has ended", async () => {
    const held = session();
    const unheld = session({ id: 's2', nativeSessionId: 'native-2', harnessRecord: null });
    const s = signals([held, unheld]);

    expect(await s.signals.observe([held, unheld])).toEqual({
      sessions: [{ sessionId: 's1', state: 'running', detail: null }],
      identities: [], lost: [], idle: [], idleSince: {}, unobserved: [], typedAt: {},
    });
    expect(s.ports.held.observe).toHaveBeenCalledWith([held]);

    const ended = session({ state: 'ended', released: true });

    expect(await s.signals.observe([ended])).toMatchObject({ sessions: [], unobserved: ['s1'] });
    expect(s.ports.held.observe).toHaveBeenCalledTimes(1);
  });

  it("gives a turn end the read finds first the limit its transcript shows, and none to a turn end the store already has, as a marker's would be", async () => {
    const running = session();
    const s = signals([running], {}, { held: async (asked) => ({ sessions: asked.map((one): ObservedSession => ({ sessionId: one.id, state: 'failed', detail: 'rate_limit' })) }) });

    s.transcript(running, [prompt, usage]);
    expect((await s.signals.observe([running])).sessions).toEqual([{ sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ kind: 'usage', resetsAt: RESET, exact: true }) }]);

    const settled = signals([session({ state: 'failed', stateDetail: 'rate_limit' })], {}, { held: async (asked) => ({ sessions: asked.map((one): ObservedSession => ({ sessionId: one.id, state: 'failed', detail: 'rate_limit' })) }) });

    settled.transcript(running, [prompt, usage]);
    expect((await settled.signals.observe([session()])).sessions).toEqual([{ sessionId: 's1', state: 'failed', detail: 'rate_limit' }]);
  });

  it("gives when the operator last typed in the terminal of a held session that waits on its usage limit, and leaves it out when the holder cannot tell", async () => {
    const limit = { kind: 'usage' as const, window: 'five_hour', resetsAt: RESET, exact: true, cli: false, message: null, since: NOW - 60_000, at: NOW - 60_000, launchId: 'launch-1', attempts: 0, nextAt: RESET };
    const limited = session({ state: 'failed', stateDetail: 'rate_limit', rateLimit: limit });
    const s = signals([limited, session({ id: 's2', state: 'idle' })]);
    const typed = async () => (await s.signals.observe([limited, session({ id: 's2', state: 'idle' })])).typedAt;

    s.screen(async () => ({ data: '', cols: 80, rows: 24, keyAt: NOW - 5 }));
    expect(await typed()).toEqual({ s1: NOW - 5 });
    s.screen(async () => ({ data: '', cols: 80, rows: 24, keyAt: null }));
    expect(await typed()).toEqual({ s1: null });
    s.screen(async () => null);
    expect(await typed()).toEqual({});
    s.screen(async () => Promise.reject(new Error('The holder did not answer.')));
    expect(await typed()).toEqual({});
  });
});
