import { describe, expect, it, vi } from 'vitest';
import type { MarkerReading, HarnessEvent, SessionOperation, SwitchAction, SwitchStep } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import type { HolderAccess, SessionEntry, TailOptions } from '@volant/holder';
import { HolderError } from '@volant/holder';
import { switchStale, switchStepped } from '@volant/domain/transitions/observation';
import { heldOf, heldRecord } from '../../sessions/record.js';
import { BACKGROUND_DETAIL } from '@volant/domain/list/group';
import { StructuredSessions } from '../live.js';
import { ClaudeSwitch } from '../switch.js';
import { ClaudeRunner } from '../dispatch.js';
import { CodeModeRunner, NO_PIPES } from '../../sessions/codeMode.js';
import { NOT_HELD, START_PROMPT } from '../../view.js';

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', harness: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'C:/work/repo', state: 'idle', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], harnessRecord: heldRecord(false, 'structured'), launchId: 'L1', ...patch,
  };
}

/**
 * A terminal host running one leg of session s1: a structured one answers `initialize` with `work`, and its kill ends it; a spawn under another
 * launch runs next. `entries` is what `list` answers, or the error it fails with.
 */
class Host {
  launch: string | null = 'L1';
  starting = false;
  /** What the running leg's screen shows. */
  screen = '';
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
      writePipe: async (session: string, launch: string, data: string) => {
        // As the holder, which writes only to the running leg's pipe and refuses any other, writing nothing.
        if (session !== 's1' || launch !== this.launch) throw new HolderError(`No leg of session ${session} under launch ${launch} runs.`, true);
        this.writes.push(data);
        const sent = JSON.parse(data) as Record<string, unknown>;

        if ((sent['request'] as Record<string, unknown> | undefined)?.['subtype'] === 'initialize') {
          this.#emit({ type: 'control_response', response: { subtype: 'success', request_id: sent['request_id'], response: { pid: 900, session_state: 'idle', work_in_flight: this.work }, pending_permission_requests: [] } });
        }
      },
      ack: async () => {},
      screen: async () => ({ head: '', text: this.screen }),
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

const ACTION: SwitchAction = { sessionId: 's1', to: 'terminal', launchId: 'L1', nextLaunchId: 'L2', endsBackgroundWork: false, interruptsTurn: false };

/**
 * A switch over session s1 stored as `patch` says, with the flow's step check (launch and record) applied to it as the flow applies it, and a
 * runner whose resume spawns the other leg under the switch's launch.
 */
async function setup(patch: Partial<Session> = {}, options: { roster?: Array<{ sessionId: string; pid?: number }> | { error: string }; leftovers?: Array<{ pid: number; created: string }>; unmarked?: boolean } = {}) {
  const host = new Host();
  let stored: Session | null = session(patch);
  const steps: SwitchStep[] = [];
  const sent: HarnessEvent[] = [];
  const resumes: Array<{ mode: string | undefined; launch: string | undefined }> = [];
  let clock = 100_000;
  const sessions = new StructuredSessions({ holder: async () => ({ holder: host.access() }), session: () => stored, send: () => {}, ending: () => false, transcriptLimit: () => null, now: () => 0, log: () => {} });
  // The flow's step check and writes (`switchStale`, `switchStepped`); the session end a failed switch's `ended` asks for is the flow's, which the
  // tests check as that step, not as a stored state.
  const apply = (step: SwitchStep): string | null => {
    const stale = switchStale(stored, step);

    if (stale !== null) return stale;
    steps.push(step);

    for (const one of switchStepped(stored!, step, clock)) {
      if (one.type === 'session') stored = { ...stored!, ...one.patch };
    }

    return null;
  };
  const runner = {
    resumeHeld: vi.fn(async (target: Pick<Session, 'harnessRecord'>, _mode: string, _label: string, launch?: string) => {
      resumes.push({ mode: heldOf(target as Session)?.mode, launch });
      host.launch = launch ?? null;
      return { launchId: launch! };
    }),
    leftovers: vi.fn(async () => options.leftovers ?? []),
    // A terminal leg's SessionStart marks its launch once it runs, unless `unmarked`.
    markers: (legs: Session[]): Map<string, MarkerReading> =>
      new Map(legs.filter((leg) => !options.unmarked && heldOf(leg)?.mode === 'terminal' && leg.launchId === host.launch && !host.starting).map((leg) => [leg.nativeSessionId!, { at: 1, observed: { state: 'idle' as const, detail: null } }])),
    heldActivity: async (): Promise<{ clients: number; lastInputAt: number | null }> => ({ clients: 0, lastInputAt: null }),
  };
  const switches = new ClaudeSwitch({
    session: () => stored,
    holder: async () => ({ holder: host.access() }),
    sessions,
    runner,
    launch: () => ({ permissionMode: 'auto', label: 'Task 1', contract: 'Report.', name: 'Task 1' }),
    roster: async () => options.roster ?? [{ sessionId: 'native-1', pid: 900 }],
    send: (event) => {
      sent.push(event);
      apply(event.step);
    },
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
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
    expect(heldOf({ harness: 'claude', harnessRecord: steps[0]!.harnessRecord })?.switching).toEqual({ to: 'terminal', from: 'L1', next: 'L2', phase: 'ending', tree: [{ pid: 900, created: '7' }] });
    expect(host.killed).toEqual(['L1']);
    expect(resumes).toEqual([{ mode: 'terminal', launch: 'L2' }]);
    expect(stored()).toMatchObject({ launchId: 'L2', harnessRecord: heldRecord(false, 'terminal') });
  });

  it('shows the terminal leg waiting on its start prompt until it starts, as a start does', async () => {
    const prompted = await setup({}, { unmarked: true });

    prompted.runner.resumeHeld.mockImplementationOnce(async (_target, _mode, _label, launch) => {
      prompted.host.launch = launch ?? null;
      prompted.host.screen = 'Do you trust the files in this folder?\n❯ 1. Yes, proceed\nEnter to confirm · Esc to cancel';
      return { launchId: launch! };
    });
    expect(await prompted.run()).toBeNull();
    expect(prompted.steps.at(-1)).toMatchObject({ step: 'done', launchId: 'L2', startPrompt: START_PROMPT });

    // A leg that marks its launch has started; so has one with neither a marker nor a prompt past the start-prompt wait.
    const marked = await setup();

    expect(await marked.run()).toBeNull();
    expect(marked.steps.at(-1)).not.toHaveProperty('startPrompt');

    const silent = await setup({}, { unmarked: true });

    expect(await silent.run()).toBeNull();
    expect(silent.steps.at(-1)).toMatchObject({ step: 'done' });
    expect(silent.steps.at(-1)).not.toHaveProperty('startPrompt');
  });

  it('fails when the terminal leg exits as it starts, and leaves the switch to recovery when the holder stops answering then', async () => {
    const exited = await setup({}, { unmarked: true });
    let looks = 0;
    const access = exited.host.access();

    exited.host.access = () => ({ ...access, screen: async () => {
      if (++looks === 1) exited.host.launch = null;
      return { head: '', text: '' };
    } }) as never;
    expect(await exited.run()).toEqual({ error: expect.stringMatching(/exited as it started/) });
    expect(exited.steps.map((one) => one.step)).toEqual(['begun', 'ended-old', 'failed']);
    expect(exited.steps.at(-1)).toMatchObject({ step: 'failed', ended: true });

    const lost = await setup({}, { unmarked: true });
    const lostAccess = lost.host.access();

    lost.host.access = () => ({ ...lostAccess, screen: async () => {
      throw new Error('The terminal host did not answer.');
    } }) as never;
    expect(await lost.run()).toEqual({ error: expect.stringMatching(/could not tell how the switch went/) });
    expect(lost.steps.map((one) => one.step)).toEqual(['begun', 'ended-old']);
    expect(heldOf(lost.stored()!)?.switching?.phase).toBe('starting');

    // A Stop that took the switch during that read still ends the new leg under its launch.
    const stopped = await setup({}, { unmarked: true });
    const stoppedAccess = stopped.host.access();

    stopped.host.access = () => ({ ...stoppedAccess, screen: async () => {
      stopped.cancel();
      throw new Error('The terminal host did not answer.');
    } }) as never;
    expect(await stopped.run()).toEqual({ error: expect.stringMatching(/was cancelled/) });
    expect(stopped.host.killed).toEqual(['L1', 'L2']);
  });

  it('refuses while a turn runs, and with background work, until the operator agrees to end it (D4)', async () => {
    const busy = await setup();

    busy.host.emit({ type: 'command_lifecycle', command_uuid: 'u1', state: 'started' });
    expect(await busy.run()).toEqual({ error: 'A turn runs.' });
    expect(busy.steps).toEqual([]);
    expect(await busy.run({ interruptsTurn: true })).toBeNull();
    expect(busy.host.killed).toEqual(['L1']);

    // A message queued behind the turn would end unsent with it, so consent to end the turn does not cover it.
    const queued = await setup();

    queued.host.emit({ type: 'command_lifecycle', command_uuid: 'u1', state: 'started' });
    queued.host.emit({ type: 'command_lifecycle', command_uuid: 'u2', state: 'queued' });
    expect(await queued.run({ interruptsTurn: true })).toEqual({ error: 'A message is still queued.' });
    expect(queued.host.killed).toEqual([]);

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

  it('refuses a session that is not live, and restarts one in the mode it runs in, so the resume takes its recorded model', async () => {
    const ended = await setup({ harnessRecord: heldRecord(false, 'terminal') });

    ended.host.launch = null;
    expect(await ended.run({ to: 'structured' })).toEqual({ error: 'The session has ended; send a message or Resume to start it first.' });

    const terminal = await setup({ harnessRecord: heldRecord(false, 'terminal') });

    expect(await terminal.run({ to: 'terminal' })).toBeNull();
    expect(terminal.steps.map((one) => one.step)).toEqual(['begun', 'ended-old', 'done']);
    expect(terminal.host.killed).toEqual(['L1']);
    expect(terminal.resumes).toEqual([{ mode: 'terminal', launch: 'L2' }]);
    expect(terminal.stored()).toMatchObject({ launchId: 'L2', harnessRecord: heldRecord(false, 'terminal') });
  });

  it('passes the operator’s permission mode to the replacement terminal process', async () => {
    const terminal = await setup({ harnessRecord: heldRecord(false, 'terminal'), permissionMode: 'auto' });

    expect(await terminal.run({ to: 'terminal', permissionMode: 'bypassPermissions' })).toBeNull();
    expect(terminal.runner.resumeHeld).toHaveBeenCalledWith(expect.anything(), 'bypassPermissions', expect.any(String), 'L2', expect.any(String), undefined);
    expect(terminal.stored()?.launchId).toBe('L2');
  });

  it("refuses a terminal session's running turn until the operator agrees to end it", async () => {
    const one = await setup({ harnessRecord: heldRecord(false, 'terminal'), state: 'running' });

    one.runner.markers = () => new Map([['native-1', { at: 1, observed: { state: 'running', detail: null } }]]);
    expect(await one.run({ to: 'terminal' })).toEqual({ error: 'A turn runs.' });
    expect(one.steps).toEqual([]);
    one.runner.markers = (legs) => new Map(legs.filter((leg) => leg.launchId === 'L1').map((leg) => [leg.nativeSessionId!, { at: 1, observed: { state: 'running' as const, detail: null } }]));
    expect(await one.run({ to: 'terminal', interruptsTurn: true })).toBeNull();
    expect(one.host.killed).toEqual(['L1']);
  });

  it("fails and leaves the session ended in the new mode when processes of the old leg's tree still run", async () => {
    const { run, steps, resumes, stored } = await setup({}, { leftovers: [{ pid: 900, created: '7' }] });

    expect(await run()).toEqual({ error: 'Earlier processes of this session still run (pids 900).' });
    expect(steps.map((one) => one.step)).toEqual(['begun', 'ended-old', 'failed']);
    expect(resumes).toEqual([]);
    expect(steps.at(-1)).toMatchObject({ step: 'failed', ended: true });
    expect(stored()).toMatchObject({ harnessRecord: heldRecord(false, 'terminal') });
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
    const one = await setup({ harnessRecord: heldRecord(false, 'terminal'), state: 'running', stateDetail: `${BACKGROUND_DETAIL}: 1 shell` });

    one.runner.markers = () => new Map([['native-1', { at: 1, observed: { state: 'running', detail: `${BACKGROUND_DETAIL}: 1 shell` } }]]);
    expect(await one.run({ to: 'structured' })).toEqual({ error: '1 background task runs; switching ends it.', background: true });
    expect(await one.run({ to: 'structured', endsBackgroundWork: true })).toBeNull();
  });
  it('switches a terminal session to structured, refusing while someone typed in its console within the last minute', async () => {
    const typed = await setup({ harnessRecord: heldRecord(false, 'terminal') });

    typed.runner.heldActivity = async () => ({ clients: 1, lastInputAt: 90_000 });
    expect(await typed.run({ to: 'structured' })).toEqual({ error: 'Someone typed in its console within the last minute.' });

    const quiet = await setup({ harnessRecord: heldRecord(false, 'terminal') });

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
    const between = session({ harnessRecord: heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase: 'starting', tree: [] }) });
    const terminal = new CodeModeRunner({ launch: () => ({ file: 'claude', args: [], program: 'claude' }), volantFolder: 'C:/v', holder: async () => ({ holder: { list: async () => [] } as never }), now: () => 0, sleep: async () => {}, credentials: { issue: () => null } });

    expect(await terminal.observe([between])).toMatchObject({ sessions: [], unobserved: ['s1'] });

    let began = false;
    const runner = new ClaudeRunner({ observe: async () => ((began = true), { sessions: [], identities: [], idle: [] }) } as never, { runner: {} as never, sessions: new StructuredSessions({ holder: async () => ({ gone: true }) as never, session: () => null, send: () => {}, ending: () => false, transcriptLimit: () => null, now: () => 0, log: () => {} }), input: {} as never }, () => session(), async () => {}, () => began);

    expect(await runner.observe([session()])).toMatchObject({ sessions: [], unobserved: ['s1'] });
  });
});
describe("a switch a stopped server left in the session's record (§10.2, G-S)", () => {
  /** Session s1 stored mid-switch from L1 to L2, in `phase`, with the holder running `launch` (null for none). */
  async function leftAt(phase: 'ending' | 'starting', launch: string | null, options: { starting?: boolean; leftovers?: Array<{ pid: number; created: string }>; screen?: string; unmarked?: boolean } = {}) {
    const record = heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase, tree: [{ pid: 900, created: '7' }] });
    const one = await setup({ harnessRecord: record }, { ...(options.leftovers === undefined ? {} : { leftovers: options.leftovers }), unmarked: options.unmarked === true });

    one.host.launch = launch;
    one.host.screen = options.screen ?? '';
    one.host.starting = options.starting === true;
    await one.switches.recover([one.stored()!]);
    return one;
  }

  it('records a recovered permission change only when the new terminal runs', async () => {
    for (const launch of ['L1', 'L2']) {
      const record = heldRecord(false, 'terminal', { to: 'terminal', from: 'L1', next: 'L2', phase: 'starting', tree: [], permissionMode: 'acceptEdits' });
      const one = await setup({ harnessRecord: record, permissionMode: 'auto' });
      one.host.launch = launch;
      await one.switches.recover([one.stored()!]);
      expect(one.stored()?.permissionMode).toBe(launch === 'L2' ? 'acceptEdits' : 'auto');
    }
  });

  it('keeps the session in its mode when the old leg still runs, clearing the switch, and starts nothing', async () => {
    const { steps, resumes, stored } = await leftAt('ending', 'L1');

    expect(steps).toMatchObject([{ step: 'failed', error: 'The switch to the terminal was interrupted; the session still runs in structured mode.' }]);
    expect(steps[0]).not.toHaveProperty('ended');
    expect(heldOf(stored()!)).toEqual({ codeMode: false, mode: 'structured' });
    expect(resumes).toEqual([]);
  });

  it('completes the switch when the holder runs the new leg, and waits while it is still starting or the holder cannot be read', async () => {
    expect((await leftAt('starting', 'L2')).steps).toMatchObject([{ step: 'done', launchId: 'L2' }]);
    expect((await leftAt('starting', 'L2')).steps[0]).not.toHaveProperty('startPrompt');
    expect((await leftAt('starting', 'L2', { screen: 'Enter to confirm · Esc to cancel', unmarked: true })).steps).toMatchObject([{ step: 'done', launchId: 'L2', startPrompt: START_PROMPT }]);
    // Recovery looks once: no marker yet and no prompt on screen completes the switch as it is.
    expect((await leftAt('starting', 'L2', { unmarked: true })).steps[0]).not.toHaveProperty('startPrompt');

    // A screen the holder does not serve waits for the next read; a leg that exits during the look is settled as none running.
    const unserved = await setup({ harnessRecord: heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase: 'starting', tree: [] }) }, { unmarked: true });
    const unservedAccess = unserved.host.access();

    unserved.host.launch = 'L2';
    unserved.host.access = () => ({ ...unservedAccess, screen: async () => {
      throw new Error('The terminal host did not answer.');
    } }) as never;
    await unserved.switches.recover([unserved.stored()!]);
    expect(unserved.steps).toEqual([]);

    const exited = await setup({ harnessRecord: heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase: 'starting', tree: [] }) }, { unmarked: true });
    const exitedAccess = exited.host.access();

    exited.host.launch = 'L2';
    // Recovery's list finds it; the look after finds it gone.
    exited.host.access = () => ({ ...exitedAccess, list: async () => {
      const listed = await exitedAccess.list();

      exited.host.launch = null;
      return listed;
    } }) as never;
    await exited.switches.recover([exited.stored()!]);
    expect(exited.steps).toMatchObject([{ step: 'failed', ended: true }]);
    expect((await leftAt('starting', 'L2', { starting: true })).steps).toEqual([]);

    const unread = await setup({ harnessRecord: heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase: 'starting', tree: [] }) });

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

describe('a switch refused before it ends anything (§10.1)', () => {
  /** The switch's ports, which a case replaces one of. */
  const portsOf = (one: Awaited<ReturnType<typeof setup>>) => (one.switches as unknown as { ports: Record<string, unknown> }).ports;

  it('refuses a second switch of the session while one runs', async () => {
    const one = await setup();
    let resume: () => void = () => {};

    one.runner.resumeHeld.mockImplementationOnce(async (_target, _mode, _label, launch) => {
      await new Promise<void>((resolve) => (resume = resolve));
      one.host.launch = launch ?? null;
      return { launchId: launch! };
    });

    const first = one.run();

    await vi.waitFor(() => expect(one.runner.resumeHeld).toHaveBeenCalled());
    expect(one.switches.running('s1')).toBe(true);
    expect(await one.run()).toEqual({ error: 'The session is switching modes.' });
    resume();
    expect(await first).toBeNull();
    expect(one.switches.running('s1')).toBe(false);
  });

  it('refuses a session it does not know, does not hold, or that moved to another launch or is already switching', async () => {
    const one = await setup();
    const unknown = await setup();

    portsOf(unknown).session = () => null;
    expect(await unknown.run({ sessionId: 's9' })).toEqual({ error: 'No session s9.' });
    expect(await (await setup({ harnessRecord: null })).run()).toEqual({ error: NOT_HELD });
    expect(await one.run({ launchId: 'L0' })).toEqual({ error: 'The session changed; try again.' });
    expect(await (await setup({ harnessRecord: heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase: 'ending', tree: [] }) })).run()).toEqual({ error: 'The session changed; try again.' });
    expect(one.steps).toEqual([]);
  });

  it('refuses while the terminal host does not run or answer, or cannot run structured legs', async () => {
    const gone = await setup();

    portsOf(gone).holder = async () => ({ gone: true });
    expect(await gone.run()).toEqual({ error: 'The terminal host is not running.' });
    portsOf(gone).holder = async () => ({ error: 'The terminal host did not answer.' });
    expect(await gone.run()).toEqual({ error: 'The terminal host did not answer.' });

    const old = await setup({ harnessRecord: heldRecord(false, 'terminal') });
    const access = old.host.access();

    portsOf(old).holder = async () => ({ holder: { ...access, pipes: () => false } });
    expect(await old.run({ to: 'structured' })).toEqual({ error: NO_PIPES });

    const unread = await setup();

    unread.host.listError = new Error('The terminal host closed the connection.');
    expect(await unread.run()).toEqual({ error: 'The terminal host closed the connection.' });
  });

  it("refuses a structured leg it does not follow, or whose initialize fails, says nothing, or shows a turn or pending request", async () => {
    const unfollowed = await setup();

    unfollowed.sessions.drop('s1');
    expect(await unfollowed.run()).toEqual({ error: 'Volant Code is not following this session yet; try again in a moment.' });

    const answers: Array<[object, string]> = [
      [{ subtype: 'error', error: 'busy' }, 'Claude did not say what it is doing; try again.'],
      [{ subtype: 'success', response: { pid: 900, session_state: 'running', work_in_flight: {} }, pending_permission_requests: [] }, 'A turn runs.'],
      [{ subtype: 'success', response: { pid: 900, session_state: 'idle', work_in_flight: {} }, pending_permission_requests: [{ request_id: 'r1' }] }, 'A turn runs.'],
    ];

    for (const [response, error] of answers) {
      const one = await setup();

      // The leg's stdout is the host's; this initialize answer replaces the host's own.
      (one.sessions.live('s1')!.holder as { writePipe: unknown }).writePipe = async (_s: string, _l: string, data: string) => {
        one.host.emit({ type: 'control_response', response: { ...response, request_id: (JSON.parse(data) as Record<string, unknown>)['request_id'] } });
      };
      expect(await one.run()).toEqual({ error });
    }

    const failing = await setup();

    (failing.sessions.live('s1')!.holder as { writePipe: unknown }).writePipe = async () => {
      throw new Error('The terminal host refused it.');
    };
    expect(await failing.run()).toEqual({ error: 'The terminal host refused it.' });
  });

  it('names the background work it would end in the plural', async () => {
    const tasks = await setup();

    tasks.host.work = { background_tasks: 2, session_crons: 0 };
    expect(await tasks.run()).toEqual({ error: '2 background tasks run; switching ends them.', background: true });

    const crons = await setup();

    crons.host.work = { background_tasks: 0, session_crons: 2 };
    expect(await crons.run()).toEqual({ error: '2 wakeups are scheduled; switching ends them.', background: true });
  });

  it("refuses a terminal leg whose marker shows a turn, or whose console activity cannot be read", async () => {
    const busy = await setup({ harnessRecord: heldRecord(false, 'terminal') });

    busy.runner.markers = () => new Map([['native-1', { at: 1, observed: { state: 'running', detail: null } }]]);
    expect(await busy.run({ to: 'structured' })).toEqual({ error: 'A turn runs.' });

    const unread = await setup({ harnessRecord: heldRecord(false, 'terminal') });

    (unread.runner as { heldActivity: unknown }).heldActivity = async () => ({ error: 'The terminal host did not answer.' });
    expect(await unread.run({ to: 'structured' })).toEqual({ error: 'The terminal host did not answer.' });
    expect(unread.steps).toEqual([]);
  });

  it('refuses one that is cancelled, or whose begun step the flow refuses, before it ends anything', async () => {
    const cancelled = await setup();

    cancelled.cancel();
    expect(await cancelled.run()).toEqual({ error: 'The switch was cancelled.' });

    const refused = await setup();

    expect(await refused.switches.switchMode(ACTION, async () => 'The session runs under another launch now.', refused.operation)).toEqual({ error: 'The session runs under another launch now.' });
    expect(refused.host.killed).toEqual([]);
  });
});

describe('a switch that fails once the old leg ends (§10, G-S)', () => {
  it('keeps the session in its mode when the old leg does not exit, clearing the switch', async () => {
    const one = await setup();
    const access = one.host.access();

    one.host.access = () => ({ ...access, kill: async () => {
      throw new Error('The terminal host refused it.');
    } }) as never;
    expect(await one.run()).toEqual({ error: 'The session still runs in structured mode: The terminal host refused it.' });
    expect(one.steps.map((step) => step.step)).toEqual(['begun', 'failed']);
    expect(heldOf(one.stored()!)).toEqual({ codeMode: false, mode: 'structured' });

    const stuck = await setup();
    const stuckAccess = stuck.host.access();

    stuck.host.access = () => ({ ...stuckAccess, kill: async () => 0 }) as never;
    expect(await stuck.run()).toEqual({ error: 'The session still runs in structured mode: Its process did not exit.' });
  });

  it('stops when the flow refuses its ended-old or done step, ending the new leg after done', async () => {
    const ended = await setup();
    let calls = 0;

    expect(await ended.switches.switchMode(ACTION, async (step) => (++calls === 2 ? 'The session was deleted.' : (ended.steps.push(step), null)), ended.operation)).toEqual({ error: 'The session was deleted.' });
    expect(ended.resumes).toEqual([]);

    const done = await setup();
    const apply = async (step: SwitchStep) => (step.step === 'done' ? 'The session was deleted.' : null);

    expect(await done.switches.switchMode(ACTION, apply, done.operation)).toEqual({ error: 'The session was deleted.' });
    expect(done.host.killed).toEqual(['L1', 'L2']);
  });

  it('fails, leaving the session ended in the new mode, when leftovers cannot be read, no work item holds it, or the resume fails', async () => {
    const unread = await setup();

    unread.runner.leftovers.mockResolvedValueOnce({ error: 'Listing processes failed.' } as never);
    expect(await unread.run()).toEqual({ error: 'Listing processes failed.' });
    expect(unread.steps.at(-1)).toMatchObject({ step: 'failed', ended: true });
    expect(unread.stored()).toMatchObject({ harnessRecord: heldRecord(false, 'terminal') });

    const orphan = await setup();

    (orphan.switches as unknown as { ports: { launch: () => null } }).ports.launch = () => null;
    expect(await orphan.run()).toEqual({ error: 'The switch to the terminal was cancelled; send a message or Resume to start the session.' });

    const failed = await setup();

    failed.runner.resumeHeld.mockResolvedValueOnce({ error: 'Spawning claude failed.' } as never);
    expect(await failed.run()).toEqual({ error: 'The switch did not start the terminal: Spawning claude failed. Send a message or Resume to start it.' });

    const unable = await setup();

    (unable.runner as { resumeHeld?: unknown }).resumeHeld = undefined;
    expect(await unable.run()).toEqual({ error: 'The switch did not start the terminal: The runner cannot resume sessions. Send a message or Resume to start it.' });
  });

  it('starts a session that never had a message again with its contract', async () => {
    const one = await setup({ promptless: true });

    expect(await one.run()).toBeNull();
    expect((one.runner.resumeHeld.mock.calls[0] as unknown[]).slice(4)).toEqual(['Report.', { name: 'Task 1' }]);
  });

  it('starts a promptless session restarted in its mode on the model recorded once the restart began, and notes no mode switch', async () => {
    const one = await setup({ promptless: true, harnessRecord: heldRecord(false, 'terminal') });
    const ports = (one.switches as unknown as { ports: { session: (id: string) => Session | null; launch: (session: Session) => unknown } }).ports;

    // The record names the new model from the begun step on, as the server's `model-switched` writes it then.
    ports.session = () => (one.steps.length === 0 ? one.stored() : { ...one.stored()!, launched: 'claude-sonnet-5' });
    expect(await one.run({ to: 'terminal' })).toBeNull();
    expect(one.runner.resumeHeld.mock.calls[0]![0]).toMatchObject({ launched: 'claude-sonnet-5' });
    expect((one.runner.resumeHeld.mock.calls[0] as unknown[]).slice(4)).toEqual(['Report.', { name: 'Task 1' }]);
    expect(one.steps.at(-1)).toMatchObject({ step: 'done', restart: true });
  });

  it('leaves the switch to recovery when the new leg is still starting past the wait, or the holder is gone after the spawn', async () => {
    const slow = await setup();

    slow.runner.resumeHeld.mockImplementationOnce(async (_target, _mode, _label, launch) => {
      slow.host.launch = launch ?? null;
      slow.host.starting = true;
      return { launchId: launch! };
    });
    expect(await slow.run()).toEqual({ error: 'Volant Code could not tell how the switch went; it settles it once the terminal host answers. The terminal host did not confirm the new leg.' });
    expect(heldOf(slow.stored()!)?.switching?.phase).toBe('starting');

    const gone = await setup();
    let spawned = false;
    const access = gone.host.access();

    // The holder stops running once it spawned the new leg.
    (gone.switches as unknown as { ports: { holder: unknown } }).ports.holder = async () => (spawned ? { gone: true } : { holder: access });
    gone.runner.resumeHeld.mockImplementationOnce(async (_target, _mode, _label, launch) => {
      gone.host.launch = launch ?? null;
      spawned = true;
      return { launchId: launch! };
    });
    expect(await gone.run()).toEqual({ error: expect.stringMatching(/The terminal host did not confirm the new leg/) });
  });
});

describe('recovery of a switch it cannot settle yet (§10.2)', () => {
  const switching = heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase: 'starting', tree: [{ pid: 900, created: '7' }] });

  it('settles nothing while the holder is not running, its leftovers cannot be read, or a leg of another launch runs', async () => {
    const gone = await setup({ harnessRecord: switching });

    (gone.switches as unknown as { ports: { holder: unknown } }).ports.holder = async () => ({ gone: true });
    gone.host.launch = null;
    await gone.switches.recover([gone.stored()!]);
    expect(gone.steps).toEqual([]);

    const unread = await setup({ harnessRecord: switching });

    unread.host.launch = null;
    unread.runner.leftovers.mockResolvedValueOnce({ error: 'Listing processes failed.' } as never);
    await unread.switches.recover([unread.stored()!]);
    expect(unread.steps).toEqual([]);

    const other = await setup({ harnessRecord: switching });

    other.host.launch = 'L9';
    await other.switches.recover([other.stored()!]);
    expect(other.steps).toEqual([]);

    // A session with no switch in its record is left alone.
    const plain = await setup();

    await plain.switches.recover([plain.stored()!]);
    expect(plain.steps).toEqual([]);
  });
});
