import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyHooks, hookState, LaunchLog, parseEvent, runningCalls, runningSubagents, withEvent } from '../events.js';
import type { HookEvent } from '../events.js';
import { AgyObserver, reconcile } from '../observer.js';
import type { AgyScreen } from '../../terminal/screen.js';

const FIXTURES = join(import.meta.dirname, '..', '..', 'test', 'fixtures');
const PARENT = 'p-1';
const event = (e: string, patch: Partial<HookEvent> = {}): HookEvent => ({ e, at: 0, cid: PARENT, root: PARENT, model: null, transcript: null, tool: null, step: null, cmd: null, args: null, inv: null, idle: null, reason: null, error: null, ...patch });
const hooksOf = (events: HookEvent[]) => events.reduce(withEvent, emptyHooks());
const screen = (patch: Partial<AgyScreen>): AgyScreen => ({ waits: null, turn: false, ready: false, box: true, draft: '', interrupted: false, ...patch });

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('hook state', () => {
  it('reads a recorded start through a command turn to its idle Stop', () => {
    const all = readFileSync(join(FIXTURES, 'events-start.jsonl'), 'utf8').trim().split('\n').map((line) => parseEvent(JSON.parse(line) as Record<string, unknown>)!);
    const lines = all.slice(0, all.findIndex((one) => one.e === 'Stop') + 1);
    const states = lines.map((_, at) => hookState(hooksOf(lines.slice(0, at + 1)))?.state);

    expect(states.at(0)).toBe('running');
    expect(states.at(-2)).toBe('running');
    expect(states.at(-1)).toBe('idle');
    expect(hooksOf(lines)).toMatchObject({ conversation: '7ff91d46-f634-4e94-a965-f458b532dbb2', started: true, model: 'gemini-4-hydrogen-low' });
  });

  it('runs background work after a Stop that is not fully idle, and fails a turn that ended with an error', () => {
    expect(hookState(hooksOf([event('PreInvocation'), event('Stop', { idle: false })]))).toEqual({ state: 'running', detail: expect.any(String) });
    expect(hookState(hooksOf([event('PreInvocation'), event('Stop', { idle: false, reason: 'ERROR', error: 'quota' })]))).toEqual({ state: 'failed', detail: 'quota' });
    expect(hookState(emptyHooks())).toBeNull();
  });

  it('ends the parent’s turn at its last not-fully-idle Stop once its subagent ended fully idle, and keeps subagent events out of the parent’s progress (AG26)', () => {
    const sub = (e: string, patch: Partial<HookEvent> = {}) => event(e, { cid: 's-1', root: PARENT, ...patch });
    const spawning = [event('PreInvocation'), event('PreToolUse', { tool: 'invoke_subagent' }), event('PostToolUse'), sub('SessionStart'), event('Stop', { idle: false }), sub('PreInvocation')];

    expect(hookState(hooksOf(spawning))?.state).toBe('running');
    expect(hooksOf(spawning).last?.e).toBe('Stop');
    expect(hookState(hooksOf([...spawning, sub('Stop', { idle: true }), event('Stop', { idle: false })]))).toEqual({ state: 'idle', detail: null });
    expect(hookState(hooksOf([...spawning, sub('Stop', { idle: true }), event('Stop', { idle: false }), event('PreInvocation')]))?.state).toBe('running');
  });

  it("shows a subagent working only from the current launch's hooks while the session runs or waits (AG26)", () => {
    const sub = (cid: string, e: string, patch: Partial<HookEvent> = {}) => event(e, { cid, root: PARENT, ...patch });
    const hooks = hooksOf([sub('s-1', 'SessionStart'), sub('s-2', 'SessionStart'), sub('s-2', 'Stop', { idle: true })]);
    const launches = vi.fn((launchId: string) => (launchId === 'L2' ? hooks : emptyHooks()));

    expect([...runningSubagents({ state: 'running', launchId: 'L2' }, launches)]).toEqual(['s-1']);
    expect([...runningSubagents({ state: 'waiting', launchId: 'L2' }, launches)]).toEqual(['s-1']);
    expect([...runningSubagents({ state: 'running', launchId: 'L1' }, launches)]).toEqual([]);

    for (const state of ['idle', 'ended', 'starting'] as const) expect([...runningSubagents({ state, launchId: 'L2' }, launches)]).toEqual([]);
    expect([...runningSubagents({ state: 'running', launchId: null }, launches)]).toEqual([]);
  });

  it('skips a line that is not an event', () => {
    expect(parseEvent({ e: 'Stop' })).toBeNull();
    expect(parseEvent(null)).toBeNull();
  });
});

describe('reconcile', () => {
  const running = hooksOf([event('PreInvocation')]);

  it('waits on a prompt or a question the screen shows while the hooks say a turn runs', () => {
    expect(reconcile(running, screen({ turn: true, waits: 'permission' }))).toEqual({ state: 'waiting', detail: 'permission-prompt' });
    expect(reconcile(running, screen({ turn: true, waits: 'subagent' }))).toEqual({ state: 'waiting', detail: 'permission-prompt' });
    expect(reconcile(running, screen({ turn: true, waits: 'question' }))).toEqual({ state: 'waiting', detail: 'question-menu' });
  });

  it('ends a turn an Esc interrupted, which fires no hook, and keeps the hooks’ state on an unread screen', () => {
    expect(reconcile(running, screen({ ready: true, interrupted: true }))).toEqual({ state: 'idle', detail: null });
    expect(reconcile(running, null)).toEqual({ state: 'running', detail: null });
    expect(reconcile(hooksOf([event('PreInvocation'), event('Stop', { idle: true })]), screen({ waits: 'permission' }))).toEqual({ state: 'idle', detail: null });
  });

  it('keeps background work running whatever the note above the box says', () => {
    expect(reconcile(hooksOf([event('PreInvocation'), event('Stop', { idle: false })]), screen({ ready: true, interrupted: true }))?.state).toBe('running');
  });
});

describe('AgyObserver', () => {
  it('keeps its own conversation’s running calls by step until their PostToolUse or its Stop, leaving out a subagent’s and Volant Code’s commands', () => {
    const call = (e: string, step: number, patch: Partial<HookEvent> = {}) => event(e, { tool: 'run_command', step, cmd: `sleep ${step}`, args: { CommandLine: `sleep ${step}` }, ...patch });
    const report = 'node "C:/Users/me/.volant/server.js" report stage --headline "1/2 testing"';
    const hooks = hooksOf([
      event('PreInvocation'),
      call('PreToolUse', 2),
      call('PreToolUse', 3),
      call('PreToolUse', 9, { cid: 'sub' }),
      call('PreToolUse', 4, { cmd: report, args: { CommandLine: report } }),
      call('PostToolUse', 2),
    ]);

    expect(runningCalls(hooks)).toEqual(['run_command: sleep 3']);
    // A call whose arguments were too long to log is labeled from its command line.
    expect(runningCalls(hooksOf([call('PreToolUse', 5, { args: null })]))).toEqual(['run_command: sleep 5']);
    expect(runningCalls(withEvent(hooks, event('Stop', { idle: false })))).toEqual([]);
  });

  it('empties the running calls at an Esc the screen showed, which fires no hook, and rebuilds them from the log after a restart', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'volant-agy-'));
    const log = join(folder, 'activity', 'L1.agy.jsonl');
    const line = (e: string, step: number | null = null) => `${JSON.stringify({ e, at: 1, cid: PARENT, root: PARENT, tool: 'run_command', step, inv: e === 'PreInvocation' ? 0 : null, args: { CommandLine: `sleep ${step}` } })}\n`;
    let shown = 'running';
    let clock = 0;
    const ports = { volantFolder: folder, now: () => clock, screen: async () => ({ data: readFileSync(join(FIXTURES, `screen-${shown}.txt`), 'utf8').split('\n').join('\r\n'), cols: 120, rows: 40 }) };

    dirs.push(folder);
    mkdirSync(join(folder, 'activity'));
    writeFileSync(log, line('PreInvocation') + line('PreToolUse', 2) + line('PreToolUse', 3) + line('PostToolUse', 2));

    const observer = new AgyObserver(ports);

    await observer.state({ id: 's1', launchId: 'L1', state: 'running' });
    expect(observer.running('L1')).toEqual(['run_command: sleep 3']);
    expect(new AgyObserver(ports).running('L1')).toEqual(['run_command: sleep 3']);

    shown = 'interrupted';
    clock = 2_000;
    await observer.state({ id: 's1', launchId: 'L1', state: 'running' });
    expect(observer.running('L1')).toEqual([]);

    // The next turn starts with its own calls alone, read live or replayed after a restart.
    writeFileSync(log, line('PreInvocation') + line('PreToolUse', 5), { flag: 'a' });
    expect(observer.running('L1')).toEqual(['run_command: sleep 5']);
    expect(new AgyObserver(ports).running('L1')).toEqual(['run_command: sleep 5']);
  });

  it('reads a launch’s log as it grows, and reads the screen only while a turn runs', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'volant-agy-'));
    let reads = 0;

    dirs.push(folder);
    mkdirSync(join(folder, 'activity'));
    writeFileSync(join(folder, 'activity', 'L1.agy.jsonl'), `${JSON.stringify({ e: 'PreInvocation', at: 1, cid: PARENT, root: PARENT })}\n`);

    const observer = new AgyObserver({ volantFolder: folder, now: () => reads * 2_000, screen: async () => (reads++, { data: '? for shortcuts', cols: 40, rows: 2 }) });

    expect((await observer.state({ id: 's1', launchId: 'L1', state: 'running' }))?.observed).toEqual({ state: 'running', detail: null });
    writeFileSync(join(folder, 'activity', 'L1.agy.jsonl'), `${JSON.stringify({ e: 'Stop', at: 2, cid: PARENT, root: PARENT, idle: true })}\n`, { flag: 'a' });
    expect((await observer.state({ id: 's1', launchId: 'L1', state: 'running' }))?.observed).toEqual({ state: 'idle', detail: null });
    expect(reads).toBe(1);
    expect(await observer.state({ id: 's2', launchId: null, state: 'idle' })).toBeNull();
    // A launch with no hook yet is a resume that waits for input, unless it is a start's or its turn already ended.
    expect((await observer.state({ id: 's3', launchId: 'L3', state: 'running' }))?.observed).toEqual({ state: 'idle', detail: null });
    expect((await observer.state({ id: 's3', launchId: 'L3', state: 'starting' }))?.observed).toBeNull();
    expect((await observer.state({ id: 's3', launchId: 'L3', state: 'failed' }))?.observed).toBeNull();
    observer.keep([]);
    expect(new LaunchLog(join(folder, 'activity', 'none.agy.jsonl')).read().last).toBeNull();
  });
  it('takes the screen of a read that began later over an older read that answers after it', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'volant-agy-'));
    const answers: Array<(snapshot: { data: string; cols: number; rows: number }) => void> = [];
    const recorded = (name: string) => ({ data: readFileSync(join(FIXTURES, `screen-${name}.txt`), 'utf8').split('\n').join('\r\n'), cols: 120, rows: 40 });

    dirs.push(folder);
    mkdirSync(join(folder, 'activity'));
    writeFileSync(join(folder, 'activity', 'L1.agy.jsonl'), `${JSON.stringify({ e: 'PreInvocation', at: 1, cid: PARENT, root: PARENT })}\n`);

    const observer = new AgyObserver({ volantFolder: folder, now: () => 0, screen: () => new Promise((resolve) => void answers.push(resolve)) });
    const older = observer.state({ id: 's1', launchId: 'L1', state: 'running' });
    const newer = observer.state({ id: 's1', launchId: 'L1', state: 'running' });

    await vi.waitFor(() => expect(answers).toHaveLength(2), { interval: 1 });
    answers[1]!(recorded('running'));
    expect((await newer)?.observed).toEqual({ state: 'running', detail: null });
    answers[0]!(recorded('permission'));
    expect((await older)?.observed).toEqual({ state: 'running', detail: null });
  });
  it('decides by the hooks alone when a hook came while the screen was read, keeping the interrupt a newer read found', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'volant-agy-'));
    const answers: Array<(snapshot: { data: string; cols: number; rows: number }) => void> = [];
    const recorded = (name: string) => ({ data: readFileSync(join(FIXTURES, `screen-${name}.txt`), 'utf8').split('\n').join('\r\n'), cols: 120, rows: 40 });
    const log = join(folder, 'activity', 'L1.agy.jsonl');

    dirs.push(folder);
    mkdirSync(join(folder, 'activity'));
    writeFileSync(log, `${JSON.stringify({ e: 'PreInvocation', at: 1, cid: PARENT, root: PARENT })}\n`);

    const observer = new AgyObserver({ volantFolder: folder, now: () => 0, screen: () => new Promise((resolve) => void answers.push(resolve)) });
    const older = observer.state({ id: 's1', launchId: 'L1', state: 'running' });

    await vi.waitFor(() => expect(answers).toHaveLength(1), { interval: 1 });
    writeFileSync(log, `${JSON.stringify({ e: 'PreToolUse', at: 2, cid: PARENT, root: PARENT, tool: 'run_command' })}\n`, { flag: 'a' });
    const newer = observer.state({ id: 's1', launchId: 'L1', state: 'running' });

    await vi.waitFor(() => expect(answers).toHaveLength(2), { interval: 1 });
    answers[1]!(recorded('interrupted'));
    expect((await newer)?.observed).toEqual({ state: 'idle', detail: null });
    answers[0]!(recorded('running'));
    expect((await older)?.observed).toEqual({ state: 'running', detail: null });
    expect(observer.marker('L1')).toEqual({ at: 0, observed: { state: 'idle', detail: null } });
  });

  it('takes no interrupt the screen showed for a turn whose next turn began while it was read', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'volant-agy-'));
    const log = join(folder, 'activity', 'L1.agy.jsonl');
    let answer: ((snapshot: { data: string; cols: number; rows: number }) => void) | undefined;

    dirs.push(folder);
    mkdirSync(join(folder, 'activity'));
    writeFileSync(log, `${JSON.stringify({ e: 'PreInvocation', at: 1, cid: PARENT, root: PARENT })}\n`);

    let answers = 0;
    const observer = new AgyObserver({ volantFolder: folder, now: () => 0, screen: () => new Promise((resolve) => void (answers++, answer = resolve)) });
    const read = observer.state({ id: 's1', launchId: 'L1', state: 'running' });

    await vi.waitFor(() => expect(answers).toBe(1), { interval: 1 });
    writeFileSync(log, `${JSON.stringify({ e: 'PreInvocation', at: 2, cid: PARENT, root: PARENT })}\n`, { flag: 'a' });
    answer!({ data: readFileSync(join(FIXTURES, 'screen-interrupted.txt'), 'utf8').split('\n').join('\r\n'), cols: 120, rows: 40 });
    expect((await read)?.observed).toEqual({ state: 'running', detail: null });
    expect(observer.marker('L1')?.observed).toEqual({ state: 'running', detail: null });
    // The next poll, within SCREEN_MS, reads the screen again under the new hook rather than reusing the old turn's.
    const next = observer.state({ id: 's1', launchId: 'L1', state: 'running' });
    await vi.waitFor(() => expect(answers).toBe(2), { interval: 1 });
    answer!({ data: readFileSync(join(FIXTURES, 'screen-running.txt'), 'utf8').split('\n').join('\r\n'), cols: 120, rows: 40 });
    expect((await next)?.observed).toEqual({ state: 'running', detail: null });
    expect(observer.marker('L1')?.observed).toEqual({ state: 'running', detail: null });
  });
});
