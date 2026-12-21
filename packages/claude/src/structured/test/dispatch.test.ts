import { describe, expect, it, vi } from 'vitest';
import type { SessionRunner, StartAction } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { heldRecord } from '../../sessions/record.js';
import { ClaudeRunner } from '../dispatch.js';
import { StructuredSessions } from '../live.js';
import { session } from './leg.js';

const terminalSession = session({ id: 's2', nativeSessionId: 'native-2', harnessRecord: heldRecord(true, 'terminal') });
const structuredSession = session();
const ACTION = { sessionId: 's1', workItemId: 1, kind: 'task', harness: 'claude', cwd: 'C:/work/repo', prompt: 'hi', contract: 'Report.', name: 'Task 1', permissionMode: 'auto', model: null, effort: null, speed: null, mode: 'structured' } satisfies StartAction;

/** A dispatcher over a terminal runner and a structured one that each answer with their own name, and the sessions `stored` holds. */
function dispatcher(terminal: Partial<SessionRunner> = {}, stored: Session[] = [structuredSession, terminalSession], ran?: ConstructorParameters<typeof ClaudeRunner>[5]) {
  const structured = {
    start: vi.fn(async () => ({ shortId: 'structured', nativeSessionId: 'native-1' })),
    resumeHeld: vi.fn(async (..._args: unknown[]) => ({ launchId: 'structured' })),
    reconcile: vi.fn(async (one: Session) => ({ sessionId: one.id, pending: 'structured' })),
  };
  const input = { beforeStop: vi.fn(async () => {}) };
  const runner = {
    start: vi.fn(async () => ({ shortId: 'terminal', nativeSessionId: 'native-2' })),
    observe: vi.fn(async () => ({ sessions: [], identities: [] })),
    markers: vi.fn(() => new Map()),
    stop: vi.fn(async () => null),
    reconcile: vi.fn(async (sessions: Session[]) => sessions.map((one) => ({ sessionId: one.id, pending: 'terminal' }))),
    installHooks: vi.fn(async () => null),
    ...terminal,
  } as SessionRunner;
  const sessions = new StructuredSessions({ holder: async () => ({ gone: true }), session: () => null, send: () => {}, ending: () => false, transcriptLimit: () => null, now: () => 0, log: () => {} });
  const claude = new ClaudeRunner(runner, { runner: structured as never, sessions, input: input as never }, (id) => stored.find((one) => one.id === id) ?? null, undefined, undefined, ran);

  return { claude, runner, structured, input };
}

describe("Claude's runner for both modes", () => {
  it("starts, resumes and reconciles each session with the runner of its record's mode", async () => {
    const { claude } = dispatcher();

    expect(await claude.start({ ...ACTION, harnessRecord: heldRecord(true, 'structured') })).toMatchObject({ shortId: 'structured' });
    expect(await claude.start({ ...ACTION, harnessRecord: heldRecord(true, 'terminal') })).toMatchObject({ shortId: 'terminal' });
    expect(await claude.start(ACTION)).toMatchObject({ shortId: 'terminal' });
    expect(await claude.resumeHeld(structuredSession, 'auto', 'Task 1', 'L2', 'C')).toEqual({ launchId: 'structured' });
    expect(await claude.reconcile([structuredSession, terminalSession])).toEqual([
      { sessionId: 's2', pending: 'terminal' },
      { sessionId: 's1', pending: 'structured' },
    ]);
  });

  it('asks the terminal runner nothing when every session is structured, and reads markers of terminal sessions only', async () => {
    const { claude, runner } = dispatcher();

    expect(await claude.reconcile([structuredSession])).toEqual([{ sessionId: 's1', pending: 'structured' }]);
    expect(runner.reconcile).not.toHaveBeenCalled();
    claude.markers([structuredSession, terminalSession]);
    expect(runner.markers).toHaveBeenCalledWith([terminalSession]);
  });

  it('gives a structured resume a new launch when none is asked, from the terminal runner or else a random one', async () => {
    const own = dispatcher({ newLaunchId: () => 'L7' });

    await own.claude.resumeHeld(structuredSession, 'auto', 'Task 1', undefined, 'C');
    expect(own.structured.resumeHeld.mock.calls[0]![3]).toBe('L7');

    const random = dispatcher();

    await random.claude.resumeHeld(structuredSession, 'auto', 'Task 1', undefined, 'C');
    expect(random.structured.resumeHeld.mock.calls[0]![3]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("resumes an older build's session, which recorded no model, on the model and effort its transcript shows, an effort switched since kept", async () => {
    const read: string[] = [];
    const terminal = { resumeHeld: vi.fn(async (..._args: unknown[]) => ({ launchId: 'L2' })) };
    const { claude, structured } = dispatcher(terminal, undefined, (cwd, nativeSessionId) => (read.push(`${cwd} ${nativeSessionId}`), { model: 'claude-sonnet-5', effort: 'high' }));

    await claude.resumeHeld({ ...structuredSession, launched: null, effort: null }, 'auto', 'Task 1', 'L2', 'C');
    expect(structured.resumeHeld.mock.calls[0]![0]).toMatchObject({ launched: 'claude-sonnet-5', effort: 'high' });
    await claude.resumeHeld({ ...terminalSession, launched: null, effort: 'low' }, 'auto', 'Task 1', 'L2', 'C');
    expect(terminal.resumeHeld.mock.calls[0]![0]).toMatchObject({ launched: 'claude-sonnet-5', effort: 'low' });
    expect(read).toEqual([`${structuredSession.cwd} native-1`, `${terminalSession.cwd} native-2`]);
    // A session that recorded its model resumes on its record alone.
    await claude.resumeHeld({ ...terminalSession, launched: 'claude-opus-5-5', effort: null }, 'auto', 'Task 1', 'L2', 'C');
    expect(terminal.resumeHeld.mock.calls[1]![0]).toMatchObject({ launched: 'claude-opus-5-5', effort: null });
    expect(read).toHaveLength(2);
  });

  it('answers for a terminal runner that cannot resume, read activity or check leftovers', async () => {
    const { claude } = dispatcher();

    expect(await claude.resumeHeld(terminalSession, 'auto', 'Task 1', 'L2', 'C')).toEqual({ error: 'The Code Mode runner cannot resume sessions.' });
    expect(await claude.heldActivity('s2')).toEqual({ clients: 0, lastInputAt: null });
    expect(await claude.leftovers([{ pid: 900, created: '7' }])).toEqual([]);

    const able = dispatcher({ resumeHeld: async () => ({ launchId: 'L2' }), heldActivity: async () => ({ clients: 1, lastInputAt: 5 }), leftovers: async (tree) => tree });

    expect(await able.claude.resumeHeld(terminalSession, 'auto', 'Task 1', 'L2', 'C')).toEqual({ launchId: 'L2' });
    expect(await able.claude.heldActivity('s2')).toEqual({ clients: 1, lastInputAt: 5 });
    expect(await able.claude.leftovers([{ pid: 900, created: '7' }])).toEqual([{ pid: 900, created: '7' }]);
  });

  it("reads a structured session's attached terminals and its turn end, not its pipe stamps, which Volant Code's own `initialize` writes", async () => {
    const { claude } = dispatcher({ heldActivity: async () => ({ clients: 1, lastInputAt: 5, lastOutputAt: 6 }) }, [session({ stateAt: 3 }), terminalSession]);

    expect(await claude.heldActivity('s1')).toEqual({ clients: 1, lastInputAt: null, lastOutputAt: 3 });
    expect(await claude.heldActivity('s2')).toEqual({ clients: 1, lastInputAt: 5, lastOutputAt: 6 });
  });

  it("interrupts a structured leg's turn and queued messages before its stop, but not a terminal leg's, a tree's or one with no launch (§6 Stop)", async () => {
    const { claude, runner, input } = dispatcher();
    let interrupted: () => void = () => {};

    input.beforeStop.mockImplementationOnce(() => new Promise<void>((resolve) => (interrupted = resolve)));

    const target = { sessionId: 's1', shortId: null, launchId: 'L1' };
    const stopped = claude.stop(target, 'operator');

    await vi.waitFor(() => expect(input.beforeStop).toHaveBeenCalledWith('s1', 'L1'));
    // The process ends only once the interrupt is through.
    expect(runner.stop).not.toHaveBeenCalled();
    interrupted();
    await stopped;
    expect(runner.stop).toHaveBeenCalledWith(target, 'operator');

    await claude.stop({ sessionId: 's2', shortId: null, launchId: 'L1' }, 'operator');
    await claude.stop({ sessionId: 's1', shortId: null, launchId: 'L1', lastTree: [] }, 'operator');
    await claude.stop({ sessionId: 's1', shortId: null }, 'operator');
    await claude.stop({ sessionId: 'gone', shortId: null, launchId: 'L1' }, 'operator');
    expect(input.beforeStop).toHaveBeenCalledTimes(1);
    expect(runner.stop).toHaveBeenCalledTimes(5);
  });

  it('passes a roster read that failed or found the holder gone on as it is', async () => {
    expect(await dispatcher({ observe: async () => ({ error: 'claude agents failed' }) }).claude.observe([structuredSession])).toEqual({ error: 'claude agents failed' });
    expect(await dispatcher({ observe: async () => ({ sessions: [], gone: true }) }).claude.observe([structuredSession])).toEqual({ sessions: [], gone: true });
  });
});
