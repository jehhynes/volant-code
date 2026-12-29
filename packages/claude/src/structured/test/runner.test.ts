import { describe, expect, it, vi } from 'vitest';
import type { StartAction } from '@volant/domain/contract/harness';
import type { HolderAccess, HolderLookup } from '@volant/holder';
import { HolderError } from '@volant/holder';
import { codeModeSettings } from '../../sessions/codeMode.js';
import { heldRecord } from '../../sessions/record.js';
import { STRUCTURED_START_MS, StructuredRunner } from '../runner.js';
import type { StructuredRunnerPorts } from '../runner.js';
import { session, setup, tick } from './leg.js';

const ACTION: StartAction = {
  sessionId: 's1', workItemId: 1, kind: 'task', harness: 'claude', cwd: 'C:/work/repo', prompt: 'Say hello in exactly three words.', contract: 'Report.', name: 'Task 1',
  permissionMode: 'auto', model: null, effort: null, speed: null, mode: 'structured', nativeSessionId: 'native-1', launchId: 'L1', harnessRecord: heldRecord(false, 'structured'),
};

type Spawned = { holder: HolderAccess } | { error: string; mayRun?: true };

/**
 * A runner over the recorded `multiturn` run under launch L1 of session s1, stored as starting: its spawn hands over the replaying holder unless
 * `spawned` says otherwise, and the holder lookup finds it.
 */
function runnerOf(patch: Partial<StructuredRunnerPorts> = {}, options: { spawned?: Spawned; access?: Partial<HolderAccess> } = {}) {
  const leg = setup('multiturn', { state: 'starting' });
  const access = (): HolderAccess => ({ ...leg.holder.access(), ...options.access }) as HolderAccess;
  const spawn = vi.fn(async (..._args: unknown[]): Promise<Spawned> => options.spawned ?? { holder: access() });
  const logs: string[] = [];
  const runner = new StructuredRunner({
    held: { spawn: spawn as never, artifactsDir: (cwd, workItemId) => `${cwd}/notes/w${workItemId}`, owner: (sessionId, workItemId, nativeSessionId) => ({ session: sessionId, workItemId, key: null, nativeSessionId, role: 'agent' }) as never },
    sessions: leg.sessions,
    holder: async (): Promise<HolderLookup> => ({ holder: access() }),
    roster: async () => [],
    transcriptExists: () => true,
    transcriptHas: () => false,
    newId: () => 'native-2',
    log: (line) => logs.push(line),
    ...patch,
  });

  return { ...leg, runner, spawn, logs, args: () => spawn.mock.calls[0]![2] as string[], types: () => leg.holder.writes.map((one) => one['type']) };
}

describe('a structured start (§4, §5)', () => {
  it('spawns a pipe leg under its session ID, asks initialize and writes the first message under the launch ID, then reports it started', async () => {
    const one = runnerOf();

    expect(await one.runner.start(ACTION)).toEqual({ shortId: 'native-1', nativeSessionId: 'native-1', launchId: 'L1' });
    expect(one.spawn.mock.calls[0]).toMatchObject([{ session: 's1', nativeSessionId: 'native-1' }, 'Task 1 native-1', expect.any(Array), 'C:/work/repo', { launchId: 'L1', expected: 'L1' }, expect.any(String), false, 'pipe']);
    expect(one.args()).toEqual(expect.arrayContaining(['--session-id', 'native-1', '--permission-mode', 'auto', '-n', 'Task 1']));
    expect(one.args()).not.toContain('--resume');
    expect(one.types()).toEqual(['control_request', 'user']);
    expect(one.holder.writes[1]).toMatchObject({ uuid: 'L1', message: { role: 'user', content: ACTION.prompt } });
    expect(one.sessions.live('s1')?.reader.commands.has('L1')).toBe(true);
  });

  it('runs in Code Mode unless the record says otherwise, and takes a new session ID when the action has none', async () => {
    const one = runnerOf({}, { spawned: { error: 'no holder' } });

    const { harnessRecord: _record, ...unrecorded } = ACTION;

    await one.runner.start(unrecorded);
    expect(one.args()).toContain(codeModeSettings(true, false, null, 'C:/work/repo/notes/w1'));
    await one.runner.start(ACTION);
    expect(one.spawn.mock.calls[1]![2]).toContain(codeModeSettings(false, false, null, 'C:/work/repo/notes/w1'));

    const fresh = runnerOf({}, { spawned: { error: 'no holder', mayRun: true } });

    const { nativeSessionId: _id, ...unnamed } = ACTION;

    expect(await fresh.runner.start(unnamed)).toMatchObject({ nativeSessionId: 'native-2' });
  });

  it('reports a spawn that may have run as pending, and one the holder refused as an error, writing nothing', async () => {
    const unconfirmed = runnerOf({}, { spawned: { error: 'The terminal host did not answer.', mayRun: true } });

    expect(await unconfirmed.runner.start(ACTION)).toEqual({ shortId: 'native-1', nativeSessionId: 'native-1', launchId: 'L1', pending: 'The terminal host did not confirm that the session started: The terminal host did not answer.' });

    const refused = runnerOf({}, { spawned: { error: 'Spawning claude failed.' } });

    expect(await refused.runner.start(ACTION)).toEqual({ error: 'Spawning claude failed.' });
    expect(refused.holder.writes).toEqual([]);
  });

  it('fails with the end of stderr when Claude exits before it answers initialize', async () => {
    const one = runnerOf();

    one.holder.hold = true;
    const started = one.runner.start(ACTION);

    await tick();
    one.holder.exit(1, 'one\ntwo\nthree\nfour\nfive\nError: API key missing\n');
    expect(await started).toEqual({ error: 'Claude exited with code 1 before the session started: two\nthree\nfour\nfive\nError: API key missing' });

    const silent = runnerOf();

    silent.holder.hold = true;
    const quiet = silent.runner.start(ACTION);

    await tick();
    silent.holder.exit(null, ' ');
    expect(await quiet).toEqual({ error: 'Claude exited with code null before the session started.' });
  });

  it('ends the leg under its own launch when initialize goes unanswered, without ending the session for that exit', async () => {
    const one = runnerOf();

    one.holder.hold = true;
    const started = one.runner.start(ACTION);

    await tick();
    one.fire(STRUCTURED_START_MS);
    expect(await started).toEqual({ error: 'Claude did not answer initialize within 60 seconds. It is not known what happened to the request.' });
    expect(one.holder.exited).toEqual({ code: 0, stderr: '' });
    expect(one.events.filter((event) => event.type === 'session-ended')).toEqual([]);
  });

  it('ends the leg when the first message cannot be written, and says so when ending it fails too', async () => {
    const one = runnerOf();

    one.holder.writeError = new HolderError('The terminal host refused it.', true);
    expect(await one.runner.start(ACTION)).toEqual({ error: 'The first message did not reach Claude: The terminal host refused it.' });
    expect(one.holder.exited).not.toBeNull();

    const stuck = runnerOf({}, { access: { kill: async () => Promise.reject(new Error('The terminal host did not answer.')) } });

    stuck.holder.writeError = new HolderError('The terminal host refused it.', true);
    expect(await stuck.runner.start(ACTION)).toEqual({ error: 'The first message did not reach Claude: The terminal host refused it. The process could not be ended either: The terminal host did not answer.' });
  });

  it('ends the leg when its stdout cannot be followed', async () => {
    const one = runnerOf({}, { access: { tail: async () => Promise.reject(new Error('The terminal host closed the tail.')) } });

    expect(await one.runner.start(ACTION)).toEqual({ error: 'The terminal host closed the tail.' });
    expect(one.holder.exited).not.toBeNull();
    expect(one.holder.writes).toEqual([]);
  });
});

describe('a structured resume (§10.2, §10.3)', () => {
  const resume = (one: ReturnType<typeof runnerOf>, patch: Parameters<StructuredRunner['resumeHeld']>[0] extends infer S ? Partial<S> : never = {}, fresh?: { name: string }) =>
    one.runner.resumeHeld({ ...session({ state: 'starting' }), ...patch }, 'auto', 'Task 1', 'L1', 'Report.', fresh);

  it('resumes the session under the launch, asking initialize and writing no message', async () => {
    const one = runnerOf();

    expect(await resume(one)).toEqual({ launchId: 'L1' });
    expect(one.args()).toEqual(expect.arrayContaining(['--resume', 'native-1', '--permission-mode', 'auto']));
    expect(one.args()).not.toContain('--model');
    expect(one.args()[one.args().indexOf('--settings') + 1]).not.toMatch(/viewMode/);
    expect(one.types()).toEqual(['control_request']);
  });

  it('starts a session with no transcript yet again under its session ID, with its contract and its recorded model', async () => {
    const one = runnerOf({ transcriptExists: () => false });

    expect(await resume(one, { launched: 'claude-haiku-5-5' }, { name: 'Task 1' })).toEqual({ launchId: 'L1' });
    expect(one.args()).toEqual(expect.arrayContaining(['--session-id', 'native-1', '--model', 'claude-haiku-5-5']));
    expect(one.args()[one.args().indexOf('--append-system-prompt') + 1]).toMatch(/^Report\.\n\n/);
    expect(one.args()).not.toContain('--resume');

    // A transcript means Claude has the session, so it resumes it.
    const kept = runnerOf();

    await resume(kept, {}, { name: 'Task 1' });
    expect(kept.args()).toContain('--resume');
  });

  it("turns off AskUserQuestion for a child at its start, its resume and a start again with no transcript, and for no other session", async () => {
    const off = (args: string[]) => args.some((arg, index) => arg === '--disallowedTools' && args[index + 1] === 'AskUserQuestion');
    const started = runnerOf();
    const startedChild = runnerOf();

    await started.runner.start(ACTION);
    await startedChild.runner.start({ ...ACTION, kind: 'child' });
    expect([off(started.args()), off(startedChild.args())]).toEqual([false, true]);

    const resumed = runnerOf();
    const resumedChild = runnerOf();

    await resume(resumed);
    await resume(resumedChild, { kind: 'child' });
    expect([off(resumed.args()), off(resumedChild.args())]).toEqual([false, true]);

    const again = runnerOf({ transcriptExists: () => false });
    const againChild = runnerOf({ transcriptExists: () => false });

    await resume(again, {}, { name: 'Task 1' });
    await resume(againChild, { kind: 'child' }, { name: 'Task 1' });
    expect(againChild.args()).not.toContain('--resume');
    expect([off(again.args()), off(againChild.args())]).toEqual([false, true]);
  });

  it('refuses a session that never started, and one another Claude process runs or whose roster cannot be read, before spawning', async () => {
    const one = runnerOf({ roster: async () => [{ sessionId: 'native-1', pid: 31 }, { sessionId: 'other', pid: 32 }] });

    expect(await resume(one, { nativeSessionId: null })).toEqual({ error: 'The session never started, so the session cannot be resumed.' });
    expect(await resume(one)).toEqual({ error: 'Another Claude process (pid 31) runs this session. Close that process first.' });
    expect(await resume(runnerOf({ roster: async () => [{ sessionId: 'native-1' }] }))).toEqual({ error: 'Another Claude process runs this session. Close that process first.' });
    expect(await resume(runnerOf({ roster: async () => ({ error: 'claude agents failed' }) }))).toEqual({ error: 'Could not check that no other Claude process runs this session: claude agents failed' });
    expect(await resume(runnerOf({ roster: async () => Promise.reject(new Error('spawn claude ENOENT')) }))).toEqual({ error: 'Could not check that no other Claude process runs this session: spawn claude ENOENT' });
    expect(one.spawn).not.toHaveBeenCalled();
  });

  it('reports a spawn that may have run as unconfirmed, and passes on a failed start', async () => {
    expect(await resume(runnerOf({}, { spawned: { error: 'The terminal host did not answer.', mayRun: true } }))).toEqual({ launchId: 'L1', unconfirmed: 'The terminal host did not answer.' });
    expect(await resume(runnerOf({}, { spawned: { error: 'Spawning claude failed.' } }))).toEqual({ error: 'Spawning claude failed.' });

    const exited = runnerOf();

    exited.holder.hold = true;
    const resumed = resume(exited);

    await tick();
    exited.holder.exit(1, 'No conversation found with session ID: native-1');
    expect(await resumed).toEqual({ error: 'Claude exited with code 1 before the session started: No conversation found with session ID: native-1' });
  });
});

describe('a structured session a stopped server left starting (revision 12)', () => {
  /** Session s1 stored as starting under L1, whose holder kept the lines `kept` from the earlier server's start. */
  function leftStarting(kept: Array<Record<string, unknown>>, patch: Partial<StructuredRunnerPorts> = {}, options: { access?: Partial<HolderAccess> } = {}) {
    const one = runnerOf(patch, options);

    for (const line of kept) one.holder.emit(line);
    return one;
  }

  const QUEUED = { type: 'command_lifecycle', command_uuid: 'L1', state: 'queued' };

  it('takes it as started when the stream shows its first message under the launch ID, following it with a reattach initialize', async () => {
    const one = leftStarting([QUEUED]);

    expect(await one.runner.reconcile(session({ state: 'starting' }))).toEqual({ sessionId: 's1', started: { shortId: 'native-1', nativeSessionId: 'native-1' } });
    expect(one.types()).toEqual(['control_request']);
    expect(one.sessions.live('s1')?.reader.pid).toBe(43184);
  });

  it('takes it as started when the transcript has the first message, or it had none', async () => {
    expect(await leftStarting([], { transcriptHas: (_cwd, id, uuid) => id === 'native-1' && uuid === 'L1' }).runner.reconcile(session({ state: 'starting' }))).toMatchObject({ started: { nativeSessionId: 'native-1' } });
    expect(await leftStarting([]).runner.reconcile(session({ state: 'starting', promptless: true }))).toMatchObject({ started: { nativeSessionId: 'native-1' } });
  });

  it('fails and ends a session whose first message nothing shows, never sending it again', async () => {
    const one = leftStarting([]);

    expect(await one.runner.reconcile(session({ state: 'starting' }))).toEqual({ sessionId: 's1', failed: 'The server stopped before the first message reached Claude, so the session was ended. Start the session again.' });
    expect(one.holder.exited).not.toBeNull();
    expect(one.types()).toEqual(['control_request']);
  });

  it('leaves one it could not end pending with attention, and ends it on a later reconcile even if the first message shows up meanwhile', async () => {
    let kills = 0;
    let arrived = false;
    const one = leftStarting([], { transcriptHas: () => arrived }, { access: { kill: async () => (++kills === 1 ? Promise.reject(new Error('The terminal host did not answer.')) : 0) } });
    const starting = session({ state: 'starting' });

    expect(await one.runner.reconcile(starting)).toEqual({ sessionId: 's1', pending: 'Volant Code could not confirm that Claude received the first message, and could not end the session. Volant Code will try again. The process could not be ended either: The terminal host did not answer.', attention: true });
    // The first kill may still take effect, so the session is ended rather than taken as started.
    arrived = true;
    expect(await one.runner.reconcile(starting)).toEqual({ sessionId: 's1', failed: 'The server stopped before the first message reached Claude, so the session was ended. Start the session again.' });
    expect(kills).toBe(2);
    expect(one.types()).toEqual(['control_request']);
  });

  it('waits while the holder cannot be read, the leg still starts or Claude does not answer, and fails one no leg runs for', async () => {
    const starting = session({ state: 'starting' });

    expect(await runnerOf({ holder: async () => ({ error: 'The terminal host did not answer.' }) }).runner.reconcile(starting)).toEqual({ sessionId: 's1', pending: 'The terminal host did not answer.' });
    expect(await runnerOf({ holder: async () => ({ gone: true }) }).runner.reconcile(starting)).toEqual({ sessionId: 's1', failed: 'The server stopped while the session was starting.' });
    expect(await runnerOf({}, { access: { list: async () => Promise.reject(new Error('closed')) } }).runner.reconcile(starting)).toEqual({ sessionId: 's1', pending: 'The terminal host did not answer.' });
    expect(await runnerOf({}, { access: { list: async () => [] } }).runner.reconcile(starting)).toEqual({ sessionId: 's1', failed: 'The server stopped while the session was starting.' });
    expect(await runnerOf().runner.reconcile({ ...starting, launchId: null })).toEqual({ sessionId: 's1', failed: 'The server stopped while the session was starting.' });

    const early: ReturnType<typeof runnerOf> = runnerOf({}, { access: { list: async () => [{ ...early.holder.entry(), starting: true }] } });

    expect(await early.runner.reconcile(starting)).toEqual({ sessionId: 's1', pending: 'The session is still starting.' });

    const mute = runnerOf();

    mute.holder.hold = true;
    const reconciled = mute.runner.reconcile(starting);

    await tick();
    mute.fire(STRUCTURED_START_MS);
    expect(await reconciled).toEqual({ sessionId: 's1', pending: 'Claude did not answer its initialize request.' });
    expect(mute.holder.exited).toBeNull();
  });
});
