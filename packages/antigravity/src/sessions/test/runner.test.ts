import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { HeldStop } from '@volant/core/sessions/heldStop';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StartAction } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { HolderError } from '@volant/holder';
import type { HolderAccess, SessionEntry } from '@volant/holder';
import { launchFiles } from '../../hooks/script.js';
import { AgyObserver } from '../observer.js';
import { AgyRunner, START_WAIT_MS } from '../runner.js';
import { agyRecord, NO_HOOK } from '../../view.js';

const dirs: string[] = [];

/** Appends a hook's line to launch L1's log, making its folder. */
function hook(folder: string, line: string): void {
  mkdirSync(join(folder, 'activity'), { recursive: true });
  appendFileSync(launchFiles(folder, 'L1').events, line);
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const entry = (patch: Partial<SessionEntry> = {}): SessionEntry => ({ session: 's1', label: '', owner: null, pid: 9, cwd: 'C:/work', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, starting: false, ...patch });
const action = (patch: Partial<StartAction> = {}): StartAction => ({ sessionId: 's1', workItemId: 1, kind: 'task', harness: 'antigravity', cwd: 'C:/work', prompt: 'Fix it', contract: 'Report.', name: 'Task', permissionMode: 'acceptEdits', model: 'gemini-4-hydrogen', effort: 'low', speed: null, mode: 'terminal', launchId: 'L1', ...patch });

/** A runner over a temp Volant Code folder and a fake holder; `hooked` appends the launch's first hook when the spawn happens. */
function runner(options: { entries?: SessionEntry[]; hooked?: boolean; spawn?: HolderAccess['spawn']; variants?: Set<string> | null; screen?: string; refuseIssue?: boolean } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'volant-agy-'));
  let at = 0;
  const spawned: Array<{ args: string[]; env: Record<string, string> }> = [];
  const killed: Array<[string, string | undefined]> = [];
  const issued: Array<[string, string, string]> = [];

  dirs.push(folder);

  const holder = {
    spawn:
      options.spawn ??
      (async (request: { args: string[]; env: Record<string, string> }) => {
        spawned.push(request);
        if (options.hooked === true) appendFileSync(launchFiles(folder, 'L1').events, `${JSON.stringify({ e: 'SessionStart', at: 1, cid: 'conv-12345678', root: 'conv-12345678' })}\n`);
        return { session: 's1', pid: 9 };
      }),
    list: async () => options.entries ?? [entry()],
    kill: vi.fn(async (session: string, launch?: string) => (killed.push([session, launch]), 0)),
    screen: async () => ({ head: '', text: 'error: bad model\n' }),
  } as unknown as HolderAccess;
  const observer = new AgyObserver({ volantFolder: folder, screen: async () => (options.screen === undefined ? null : { data: options.screen, cols: 400, rows: 40 }), now: () => at });
  const subject = new AgyRunner({
    launch: () => ({ file: 'agy', args: [], program: 'agy' }),
    volantFolder: folder,
    holder: async () => ({ holder }),
    nodePath: () => 'node',
    instructions: (contract) => `${contract} Rules.`,
    variants: () => options.variants ?? null,
    artifactsDir: (_cwd, workItemId) => join(folder, 'artifacts', `w${workItemId}`),
    workItemKey: () => 'adhoc 1',
    observer,
    idleMs: 1_000,
    now: () => at,
    sleep: async (ms) => void (at += ms),
    credentials: { issue: (sessionId, expected, pending) => (issued.push([sessionId, expected, pending]), options.refuseIssue === true ? null : `vsc_${pending}`) },
    log: () => {},
  });

  return { subject, folder, spawned, killed, issued, observer, setNow: (ms: number) => void (at = ms) };
}

describe('AgyRunner.start', () => {
  it('starts Bypass permissions with agy’s skip flag, in a terminal and in agy acp, and cleans up a pipe that cannot connect', async () => {
    const t = runner({ hooked: true });
    await t.subject.start(action({ permissionMode: 'bypassPermissions' }));
    expect(t.spawned[0]!.args).toEqual(['--add-dir', join(t.folder, 'artifacts', 'w1'), '-i', 'Fix it', '--model', 'gemini-4-hydrogen-low', '--mode', 'accept-edits', '--dangerously-skip-permissions', '--settings', launchFiles(t.folder, 'L1').settings]);
    vi.spyOn(t.observer, 'attach').mockRejectedValue(new Error('Disconnected'));
    expect(await t.subject.start(action({ mode: 'structured', permissionMode: 'bypassPermissions' }))).toMatchObject({ error: expect.stringContaining('Disconnected') });
    expect(t.spawned[1]).toMatchObject({ args: ['acp', '--add-dir', join(t.folder, 'artifacts', 'w1'), '--dangerously-skip-permissions'], io: 'pipe', env: { VOLANT_LAUNCH: 'L1' } });
    expect(readFileSync(launchFiles(t.folder, 'L1').instructions, 'utf8')).toBe('Report. Rules.');
    expect(t.killed).toEqual([['s1', 'L1']]);
  });

  it('isolates failed reconnects and stops an interrupted handshake only for its own launch', async () => {
    const owner = { session: 's1', workItemId: 1, key: null, nativeSessionId: null, role: 'agent', launch: 'L1' };
    const t = runner({ entries: [entry({ io: 'pipe', owner }), entry({ session: 's2' })] });
    const live = { id: 's1', harness: 'antigravity', harnessRecord: agyRecord(undefined, true), nativeSessionId: 'conv', launchId: 'L1', state: 'running' } as Session;
    vi.spyOn(t.observer, 'attach').mockRejectedValue(new Error('Disconnected'));
    expect(await t.subject.observe([live, { id: 's2', launchId: 'L2', state: 'running' } as Session])).toMatchObject({ unobserved: ['s1'], sessions: [{ sessionId: 's2' }] });
    expect(await t.subject.reconcile([{ ...live, nativeSessionId: null }])).toEqual([{ sessionId: 's1', failed: expect.stringContaining('interrupted') }]);
    expect(t.killed).toEqual([['s1', 'L1']]);
  });

  it('writes the launch’s files, spawns the recipe and confirms the start by its first hook', async () => {
    const t = runner({ hooked: true });

    expect(await t.subject.start(action())).toEqual({ shortId: 'conv-123', nativeSessionId: 'conv-12345678', launchId: 'L1' });
    expect(t.spawned[0]!.args).toEqual(['--add-dir', join(t.folder, 'artifacts', 'w1'), '-i', 'Fix it', '--model', 'gemini-4-hydrogen-low', '--mode', 'accept-edits', '--settings', launchFiles(t.folder, 'L1').settings]);
    expect(t.spawned[0]!.env).toMatchObject({ VOLANT_LAUNCH: 'L1', VOLANT_FOLDER: t.folder.replaceAll('\\', '/'), VOLANT_SESSION_TOKEN: 'vsc_L1' });
    expect(t.issued).toEqual([['s1', 'L1', 'L1']]);
    expect(readFileSync(launchFiles(t.folder, 'L1').instructions, 'utf8')).toBe('Report. Rules.');
  });

  it('leaves a start whose hook never came unconfirmed, never failed, while its process runs', async () => {
    const t = runner();

    expect(await t.subject.start(action())).toEqual({ launchId: 'L1', unconfirmed: NO_HOOK });
    expect(START_WAIT_MS).toBeGreaterThan(0);
  });

  it('fails a start whose process exited, with its last lines, and one the latest list does not name', async () => {
    expect(await runner({ entries: [entry({ exitedAt: 5, exitCode: 1 })] }).subject.start(action())).toEqual({ error: 'Antigravity exited with code 1 before the session started: error: bad model' });
    expect(await runner({ variants: new Set(['gemini-4-hydrogen-high']) }).subject.start(action())).toEqual({ error: expect.stringContaining('does not list gemini-4-hydrogen-low') });
    expect(await runner().subject.start(action({ model: null }))).toEqual({ error: expect.stringContaining('No Antigravity model') });
  });

  it('leaves a spawn whose answer was lost unconfirmed, and fails one the holder refused', async () => {
    const lost = runner({ spawn: () => Promise.reject(new HolderError('timed out', false, false)) });
    const refused = runner({ spawn: () => Promise.reject(new HolderError('no', true, false)) });

    expect(await lost.subject.start(action())).toEqual({ launchId: 'L1', unconfirmed: expect.stringContaining('timed out') });
    expect(await refused.subject.start(action())).toEqual({ error: 'no' });
  });
});

describe('AgyRunner resume, observe, stop and reconcile', () => {
  const ended = (patch: Partial<Session> = {}) => ({ id: 's1', harness: 'antigravity', nativeSessionId: 'conv-1', cwd: 'C:/work', workItemId: 1, harnessRecord: null, effort: 'low', launched: 'gemini-4-neon', ...patch }) as Session;

  it('spawns nothing when the session no longer runs under the launch its credential is issued against', async () => {
    const t = runner({ refuseIssue: true });

    expect(await t.subject.resumeHeld(ended({ launchId: 'L1' }), 'accept-edits', 'Task', 'L2', 'C')).toEqual({ error: expect.stringContaining('changed') });
    expect(t.spawned).toEqual([]);
  });

  it('resumes the conversation on its recorded model and effort under a new launch', async () => {
    const t = runner();

    expect(await t.subject.resumeHeld(ended({ launchId: 'L1' }), 'accept-edits', 'Task', 'L2', 'C')).toEqual({ launchId: 'L2' });
    expect(t.spawned[0]!.args.slice(2, 6)).toEqual(['--conversation', 'conv-1', '--model', 'gemini-4-neon-low']);
    // Issued for the new launch while the session runs under the one stored now, as a restart's resume is.
    expect(t.issued).toEqual([['s1', 'L1', 'L2']]);
    expect(t.spawned[0]!.env['VOLANT_SESSION_TOKEN']).toBe('vsc_L2');
    expect(await t.subject.resumeHeld(ended({ nativeSessionId: null }), 'accept-edits', 'Task', 'L2', 'C')).toEqual({ error: expect.stringContaining('never reported') });
  });

  it('observes a live session’s state from its hooks, leaves an ended one out, and releases one idle past the limit', async () => {
    const t = runner({ entries: [entry(), entry({ session: 's2', exitedAt: 3 })] });

    hook(t.folder, `${JSON.stringify({ e: 'Stop', at: 10, cid: 'c', root: 'c', idle: true })}\n`);
    t.setNow(5_000);

    const read = await t.subject.observe([{ id: 's1', launchId: 'L1', state: 'idle' } as Session, { id: 's2', launchId: 'L2', state: 'idle' } as Session]);

    expect(read).toMatchObject({ sessions: [{ sessionId: 's1', state: 'idle', detail: null }], idle: ['s1'], idleSince: { s1: 10 }, unobserved: [] });
    expect(t.subject.markers([{ id: 's1', launchId: 'L1', nativeSessionId: 'c' } as Session]).get('c')).toEqual({ at: 10, observed: { state: 'idle', detail: null } });
  });

  it('releases a session whose turn an Esc ended, which writes no hook, from the interrupt its screen showed until a newer hook', async () => {
    const interrupted = readFileSync(join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'screen-interrupted.txt'), 'utf8').trimEnd().split('\n').join('\r\n');
    const t = runner({ screen: interrupted });
    const session = { id: 's1', launchId: 'L1', nativeSessionId: 'c', state: 'idle', releasing: true, released: false, stateAt: 0 } as Session;
    const release = () => new HeldStop({ session: () => session, held: t.subject, idleMs: 1_000, now: () => 9_000, log: () => {} });
    const settle = vi.fn(async () => {});

    hook(t.folder, `${JSON.stringify({ e: 'PreInvocation', at: 10, cid: 'c', root: 'c' })}\n`);
    t.setNow(5_000);

    expect(await t.subject.observe([session])).toMatchObject({ sessions: [{ sessionId: 's1', state: 'idle' }] });
    expect(t.subject.markers([session]).get('c')).toEqual({ at: 5_000, observed: { state: 'idle', detail: null } });
    await release().stop({ reason: 'release', sessionId: 's1', harness: 'antigravity', shortId: null, launchId: 'L1' }, settle);
    expect(t.killed).toEqual([['s1', 'L1']]);

    hook(t.folder, `${JSON.stringify({ e: 'PreInvocation', at: 6_000, cid: 'c', root: 'c' })}\n`);
    expect(t.subject.markers([session]).get('c')).toEqual({ at: 6_000, observed: { state: 'running', detail: null } });
    await release().stop({ reason: 'release', sessionId: 's1', harness: 'antigravity', shortId: null, launchId: 'L1' }, settle);
    expect(t.killed).toHaveLength(1);
  });

  it('stops under the launch, and settles a start a stopped server left by its hooks and the holder', async () => {
    const t = runner();

    expect(await t.subject.stop({ sessionId: 's1', shortId: null, launchId: 'L1' })).toBeNull();
    expect(t.killed).toEqual([['s1', 'L1']]);
    expect(await t.subject.reconcile([{ id: 's1', launchId: 'L1' } as Session])).toEqual([{ sessionId: 's1', pending: NO_HOOK }]);

    hook(t.folder, `${JSON.stringify({ e: 'SessionStart', at: 1, cid: 'conv-abcdefgh', root: 'conv-abcdefgh' })}\n`);
    expect(await t.subject.reconcile([{ id: 's1', launchId: 'L1' } as Session])).toEqual([{ sessionId: 's1', started: { shortId: 'conv-abc', nativeSessionId: 'conv-abcdefgh' } }]);
    expect(await runner({ entries: [] }).subject.reconcile([{ id: 's1', launchId: 'L1' } as Session])).toEqual([{ sessionId: 's1', failed: expect.any(String) }]);
  });
});
