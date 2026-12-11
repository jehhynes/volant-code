import { describe, expect, it, vi } from 'vitest';
import type { ProviderEvent, SessionOperation, SwitchAction, SwitchStep } from '@volant/domain/contract/provider';
import type { Session } from '@volant/domain/model';
import type { HolderAccess, SessionEntry, TailOptions } from '@volant/holder';
import { heldOf, heldRecord } from '../../sessions/record.js';
import { BACKGROUND_DETAIL } from '@volant/domain/list/group';
import { StructuredSessions } from '../live.js';
import { ClaudeSwitch } from '../switch.js';
import { ClaudeRunner } from '../dispatch.js';
import { CodeModeRunner } from '../../sessions/codeMode.js';

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'C:/work/repo', state: 'idle', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], providerRecord: heldRecord(false, 'structured'), launchId: 'L1', ...patch,
  };
}

/**
 * A terminal host running one leg of session s1: a structured one answers `initialize` with `work`, and its kill ends it; a spawn under another
 * launch runs next. `entries` is what `list` answers, or the error it fails with.
 */
class Host {
  launch: string | null = 'L1';
  starting = false;
  work = { background_tasks: 0, session_crons: 0 };
  readonly killed: Array<string | undefined> = [];
  readonly writes: string[] = [];
  listError: Error | null = null;
  #tail: TailOptions | null = null;
  #seq = 0;

  entry(): SessionEntry {
    return { session: 's1', exitedAt: null, starting: this.starting, pid: this.starting ? 0 : 900, tree: [{ pid: 900, created: '7' }], clients: 0, startedAt: 0, lastInputAt: null, lastOutputAt: null, owner: { session: 's1', workItemId: 1, key: null, nativeSessionId: 'native-1', role: 'agent', launch: this.launch! } } as unknown as SessionEntry;
  }

  access(): HolderAccess {
    return {
      pipes: () => true,
      list: async () => {
        if (this.listError !== null) throw this.listError;
        return this.launch === null ? [] : [this.entry()];
      },
      kill: async (_session: string, launch?: string) => {
        this.killed.push(launch);
        if (launch === undefined || launch === this.launch) this.launch = null;
        return 0;
      },
      writePipe: async (_session: string, _launch: string, data: string) => {
        this.writes.push(data);
        const sent = JSON.parse(data) as Record<string, unknown>;

        if ((sent['request'] as Record<string, unknown> | undefined)?.['subtype'] === 'initialize') {
          this.#emit({ type: 'control_response', response: { subtype: 'success', request_id: sent['request_id'], response: { pid: 900, session_state: 'idle', work_in_flight: this.work }, pending_permission_requests: [] } });
        }
      },
      ack: async () => {},
      tail: async (options: TailOptions) => {
        this.#tail = options;
        options.onReplayed?.();
        return { close: () => (this.#tail = null) };
      },
    } as unknown as HolderAccess;
  }

  #emit(line: object): void {
    this.#tail?.onLine(++this.#seq, JSON.stringify(line));
  }

  /** A line on the leg's stdout. */
  emit(line: object): void {
    this.#emit(line);
  }
}

const ACTION: SwitchAction = { sessionId: 's1', to: 'terminal', launchId: 'L1', nextLaunchId: 'L2', endsBackgroundWork: false };

/**
 * A switch over session s1 stored as `patch` says, with the flow's step check (launch and record) applied to it as the flow applies it, and a
 * runner whose resume spawns the other leg under the switch's launch.
 */
async function setup(patch: Partial<Session> = {}, options: { roster?: Array<{ sessionId: string; pid?: number }> | { error: string }; leftovers?: Array<{ pid: number; created: string }> } = {}) {
  const host = new Host();
  let stored: Session | null = session(patch);
  const steps: SwitchStep[] = [];
  const sent: ProviderEvent[] = [];
  const resumes: Array<{ mode: string | undefined; launch: string | undefined }> = [];
  const sessions = new StructuredSessions({ holder: async () => ({ holder: host.access() }), session: () => stored, send: () => {}, ending: () => false, transcriptLimit: () => null, now: () => 0, log: () => {} });
  const apply = (step: SwitchStep): string | null => {
    if (stored === null || stored.launchId !== step.expectedLaunch) return 'The session runs under another launch now.';
    if (JSON.stringify(stored.providerRecord) !== JSON.stringify(step.previousRecord)) return 'The session changed during the switch.';
    steps.push(step);
    stored = { ...stored, providerRecord: step.providerRecord, ...(step.step === 'done' ? { launchId: step.launchId } : {}), ...(step.step === 'failed' && step.ended === true ? { state: 'ended' as const } : {}) };
    return null;
  };
  const runner = {
    resumeHeld: vi.fn(async (target: Pick<Session, 'providerRecord'>, _mode: string, _label: string, launch?: string) => {
      resumes.push({ mode: heldOf(target as Session)?.mode, launch });
      host.launch = launch ?? null;
      return { launchId: launch! };
    }),
    leftovers: vi.fn(async () => options.leftovers ?? []),
    markers: () => new Map(),
    heldActivity: async (): Promise<{ clients: number; lastInputAt: number | null }> => ({ clients: 0, lastInputAt: null }),
  };
  const switches = new ClaudeSwitch({
    session: () => stored,
    holder: async () => ({ holder: host.access() }),
    sessions,
    runner,
    launch: () => ({ permissionMode: 'auto', model: null, label: 'Task 1', contract: 'Report.', name: 'Task 1' }),
    roster: async () => options.roster ?? [{ sessionId: 'native-1', pid: 900 }],
    send: (event) => {
      sent.push(event);
      apply(event.step);
    },
    now: () => 100_000,
    sleep: async () => {},
    log: () => {},
  });

  if (heldOf(stored!)?.mode === 'structured') {
    await sessions.follow('s1', 'L1', host.access(), true);
  }

  let current = true;
  const operation: SessionOperation = { current: () => current } as SessionOperation;

  return {
    host, sessions, switches, steps, sent, resumes, runner, operation,
    cancel: () => (current = false),
    stored: () => stored,
    run: (action: Partial<SwitchAction> = {}) => switches.switchMode({ ...ACTION, ...action }, async (step) => apply(step), operation),
  };
}

describe("a switch of a Claude session's mode (§10)", () => {
  it('ends the structured leg under its launch at a quiet point and resumes the terminal leg under the new launch, one step at a time', async () => {
    const { run, steps, host, resumes, stored } = await setup();

    expect(await run()).toBeNull();
    expect(steps.map((one) => one.step)).toEqual(['begun', 'ended-old', 'done']);
    expect(heldOf({ provider: 'claude', providerRecord: steps[0]!.providerRecord })?.switching).toEqual({ to: 'terminal', from: 'L1', next: 'L2', phase: 'ending', tree: [{ pid: 900, created: '7' }] });
    expect(host.killed).toEqual(['L1']);
    expect(resumes).toEqual([{ mode: 'terminal', launch: 'L2' }]);
    expect(stored()).toMatchObject({ launchId: 'L2', providerRecord: heldRecord(false, 'terminal') });
  });

  it('refuses while a turn runs, and with background work until the operator agrees to end it (D4)', async () => {
    const busy = await setup();

    busy.host.emit({ type: 'command_lifecycle', command_uuid: 'u1', state: 'started' });
    expect(await busy.run()).toEqual({ error: 'A turn runs.' });
    expect(busy.steps).toEqual([]);

    const background = await setup();

    background.host.work = { background_tasks: 1, session_crons: 1 };
    expect(await background.run()).toEqual({ error: '1 background task runs and 1 wakeup is scheduled; switching ends them.', background: true });
    expect(background.steps).toEqual([]);
    expect(await background.run({ endsBackgroundWork: true })).toBeNull();
  });

  it('refuses while another Claude process runs the session, or the roster cannot be read (§10.3)', async () => {
    expect(await (await setup({}, { roster: [{ sessionId: 'native-1', pid: 900 }, { sessionId: 'native-1', pid: 31 }] })).run()).toEqual({ error: 'Another Claude process (pid 31) runs this session; close it first.' });
    expect(await (await setup({}, { roster: { error: 'claude agents failed' } })).run()).toEqual({ error: 'Volant Code could not check that no other Claude process runs this session: claude agents failed' });
  });

  it('refuses a session that is not live, or already runs in the asked mode', async () => {
    const ended = await setup({ providerRecord: heldRecord(false, 'terminal') });

    ended.host.launch = null;
    expect(await ended.run({ to: 'structured' })).toEqual({ error: 'The session has ended; send a message or Resume to start it first.' });
    expect(await (await setup()).run({ to: 'structured' })).toEqual({ error: 'The session already runs in structured mode.' });
  });

  it("fails and leaves the session ended in the new mode when processes of the old leg's tree still run", async () => {
    const { run, steps, resumes, stored } = await setup({}, { leftovers: [{ pid: 900, created: '7' }] });

    expect(await run()).toEqual({ error: 'Earlier processes of this session still run (pids 900).' });
    expect(steps.map((one) => one.step)).toEqual(['begun', 'ended-old', 'failed']);
    expect(resumes).toEqual([]);
    expect(stored()).toMatchObject({ state: 'ended', providerRecord: heldRecord(false, 'terminal') });
  });

  it('ends a new leg that started after a Stop took the switch, under its own launch (G-S)', async () => {
    const { run, steps, host, runner, cancel } = await setup();

    runner.resumeHeld.mockImplementationOnce(async (_target, _mode, _label, launch) => {
      host.launch = launch ?? null;
      cancel();
      return { launchId: launch! };
    });
    expect(await run()).toEqual({ error: expect.stringMatching(/was cancelled/) });
    expect(host.killed).toEqual(['L1', 'L2']);
    expect(steps.map((one) => one.step)).toEqual(['begun', 'ended-old', 'failed']);
  });

  it('asks for consent, rather than refusing, for a terminal session whose turn ended with background work still running (D4)', async () => {
    const one = await setup({ providerRecord: heldRecord(false, 'terminal'), state: 'running', stateDetail: `${BACKGROUND_DETAIL}: 1 shell` });

    one.runner.markers = () => new Map([['native-1', { at: 1, observed: { state: 'running', detail: `${BACKGROUND_DETAIL}: 1 shell` } }]]);
    expect(await one.run({ to: 'structured' })).toEqual({ error: '1 background task runs; switching ends it.', background: true });
    expect(await one.run({ to: 'structured', endsBackgroundWork: true })).toBeNull();
  });
  it('switches a terminal session to structured, refusing while someone typed in its console within the last minute', async () => {
    const typed = await setup({ providerRecord: heldRecord(false, 'terminal') });

    typed.runner.heldActivity = async () => ({ clients: 1, lastInputAt: 90_000 });
    expect(await typed.run({ to: 'structured' })).toEqual({ error: 'Someone typed in its console within the last minute.' });

    const quiet = await setup({ providerRecord: heldRecord(false, 'terminal') });

    expect(await quiet.run({ to: 'structured' })).toBeNull();
    expect(quiet.resumes).toEqual([{ mode: 'structured', launch: 'L2' }]);
  });
});

describe('a switch whose outcome or quiet point moves while it runs (G-S)', () => {
  it('refuses when a turn begins while the roster is read, before it ends anything', async () => {
    const one = await setup();
    const roster = vi.fn(async () => {
      one.host.emit({ type: 'command_lifecycle', command_uuid: 'u9', state: 'started' });
      return [{ sessionId: 'native-1', pid: 900 }];
    });

    (one.switches as unknown as { ports: { roster: typeof roster } }).ports.roster = roster;
    expect(await one.run()).toEqual({ error: 'A turn runs.' });
    expect(one.steps).toEqual([]);
    expect(one.host.killed).toEqual([]);
  });

  it('keeps the switch in the record when the holder cannot say whether the old leg ended or the new one runs', async () => {
    const lost = await setup();
    const kill = lost.host.access().kill;

    const access = lost.host.access();

    // The kill answers, then every list fails.
    lost.host.access = () => ({ ...access, kill: async (...args: Parameters<typeof kill>) => {
      const result = await kill(...args);

      lost.host.listError = new Error('The terminal host did not answer.');
      return result;
    } }) as never;
    expect(await lost.run()).toEqual({ error: expect.stringMatching(/could not tell how the switch went/) });
    expect(lost.steps.map((one) => one.step)).toEqual(['begun']);
    expect(heldOf(lost.stored()!)?.switching?.phase).toBe('ending');
  });

  it('does not take a leg of another launch for the new one', async () => {
    const other = await setup();

    other.runner.resumeHeld.mockImplementationOnce(async () => {
      other.host.launch = 'L9';
      return { launchId: 'L2' };
    });
    expect(await other.run()).toEqual({ error: expect.stringMatching(/did not start the terminal/) });
    expect(other.steps.map((one) => one.step)).toEqual(['begun', 'ended-old', 'failed']);
  });

  it('leaves a session in a switch unobserved by a roster read, also while neither leg runs or when the switch began during the read', async () => {
    const between = session({ providerRecord: heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase: 'starting', tree: [] }) });
    const terminal = new CodeModeRunner({ claudePath: () => 'claude', volantFolder: 'C:/v', hooks: () => true, holder: async () => ({ holder: { list: async () => [] } as never }), now: () => 0, sleep: async () => {} });

    expect(await terminal.observe([between])).toMatchObject({ sessions: [], unobserved: ['s1'] });

    let began = false;
    const runner = new ClaudeRunner({ observe: async () => ((began = true), { sessions: [], identities: [], idle: [] }) } as never, { runner: {} as never, sessions: new StructuredSessions({ holder: async () => ({ gone: true }) as never, session: () => null, send: () => {}, ending: () => false, transcriptLimit: () => null, now: () => 0, log: () => {} }), input: {} as never }, () => session(), async () => {}, () => began);

    expect(await runner.observe([session()])).toMatchObject({ sessions: [], unobserved: ['s1'] });
  });
});
describe("a switch a stopped server left in the session's record (§10.2, G-S)", () => {
  /** Session s1 stored mid-switch from L1 to L2, in `phase`, with the holder running `launch` (null for none). */
  async function leftAt(phase: 'ending' | 'starting', launch: string | null, options: { starting?: boolean; leftovers?: Array<{ pid: number; created: string }> } = {}) {
    const record = heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase, tree: [{ pid: 900, created: '7' }] });
    const one = await setup({ providerRecord: record }, options.leftovers === undefined ? {} : { leftovers: options.leftovers });

    one.host.launch = launch;
    one.host.starting = options.starting === true;
    await one.switches.recover([one.stored()!]);
    return one;
  }

  it('keeps the session in its mode when the old leg still runs, clearing the switch, and starts nothing', async () => {
    const { steps, resumes, stored } = await leftAt('ending', 'L1');

    expect(steps).toMatchObject([{ step: 'failed', error: 'The switch to the terminal was interrupted; the session still runs in structured mode.' }]);
    expect(steps[0]).not.toHaveProperty('ended');
    expect(heldOf(stored()!)).toEqual({ codeMode: false, mode: 'structured' });
    expect(resumes).toEqual([]);
  });

  it('completes the switch when the holder runs the new leg, and waits while it is still starting or the holder cannot be read', async () => {
    expect((await leftAt('starting', 'L2')).steps).toMatchObject([{ step: 'done', launchId: 'L2' }]);
    expect((await leftAt('starting', 'L2', { starting: true })).steps).toEqual([]);

    const unread = await setup({ providerRecord: heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase: 'starting', tree: [] }) });

    unread.host.listError = new Error('The terminal host did not answer.');
    await unread.switches.recover([unread.stored()!]);
    expect(unread.steps).toEqual([]);
  });

  it('leaves the session ended in the new mode when no leg runs, or failed on leftovers, never relaunching', async () => {
    const none = await leftAt('starting', null);

    expect(none.steps).toMatchObject([{ step: 'failed', ended: true, error: 'The switch did not start the terminal; send a message or Resume to start it.' }]);
    expect(heldOf(none.stored()!)).toEqual({ codeMode: false, mode: 'terminal' });
    expect(none.resumes).toEqual([]);
    expect((await leftAt('ending', null, { leftovers: [{ pid: 900, created: '7' }] })).steps).toMatchObject([{ step: 'failed', ended: true, error: 'Earlier processes of this session still run (pids 900).' }]);
  });
});
