import { describe, expect, it, vi } from 'vitest';
import type { HarnessEvent, SessionRunner, ResumeLaunch } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { HeldResume } from '../heldResume.js';
import type { HeldResumePorts } from '../heldResume.js';
import type { HeldEntry, HeldLookup } from '../heldHost.js';

const LAUNCH: ResumeLaunch = { permissionMode: 'auto', label: 'Task 1 native-1', contract: 'Report to Volant Code.', name: 'Task 1' };
const NOT_HELD = 'Volant Code did not hold this session.';

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', harness: 'acme', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'ended', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: 5, released: true, releasing: false, question: null, reports: [],
    retiredIds: [], harnessRecord: null, launchId: 'launch-1', ...patch,
  };
}

function entry(id: string, exited = false): HeldEntry {
  return { session: id, exitedAt: exited ? 1 : null, clients: 0, lastInputAt: null, lastOutputAt: null };
}

/** The ports over one stored session and a holder that lists `entries`; the flow's held events change the stored session as the flow does. */
function ports(stored: Session | null, patch: Partial<HeldResumePorts> = {}) {
  const sessions = new Map(stored === null ? [] : [[stored.id, stored]]);
  const entries: HeldEntry[] = [];
  const events: HarnessEvent[] = [];
  const logs: string[] = [];
  const guarded = new Map<string, number[] | null>();
  const resuming = new Set<string>();
  // The session's lane runs one resume at a time, in the order asked; a stop answers the running one at once and ends its turn in the lane.
  let lane: Promise<unknown> = Promise.resolve();
  let stopRunning = (): void => undefined;
  // Past its deadline the lane answers the running resume and goes on, but no later operation has started, so `current()` stays true.
  let expireRunning = (): void => undefined;
  let lookup: HeldLookup = { holder: { list: async () => entries, kill: async () => 0 } };
  const resumes: Array<Parameters<NonNullable<SessionRunner['resumeHeld']>>> = [];
  const runner = {
    leftovers: vi.fn<NonNullable<SessionRunner['leftovers']>>(async () => []),
    resumeHeld: vi.fn<NonNullable<SessionRunner['resumeHeld']>>(async (...args) => {
      resumes.push(args);
      return { launchId: args[3] ?? 'launch-x' };
    }),
    newLaunchId: () => 'launch-2',
    stop: vi.fn<SessionRunner['stop']>(async () => null),
  };
  const all: HeldResumePorts = {
    held: (one) => one.harness === 'acme' && one.launchId !== null,
    notHeld: NOT_HELD,
    holder: async () => lookup,
    session: (id) => sessions.get(id) ?? null,
    launch: () => LAUNCH,
    lanes: {
      resumeInFlight: (id) => resuming.has(id),
      resume: (id, work, late, stopped) => {
        const run = lane.then(
          () =>
            new Promise((resolve, reject) => {
              let current = true;

              resuming.add(id);
              stopRunning = () => {
                current = false;
                resolve(stopped());
              };
              expireRunning = () => resolve(late(60_000));
              work({ current: () => current }).then(resolve, reject).finally(() => resuming.delete(id));
            }),
        );

        lane = run.catch(() => undefined);
        return run as ReturnType<typeof work>;
      },
    },
    runner,
    guard: (id, pids) => guarded.set(id, pids),
    send: (event) => {
      events.push(event);

      // The flow stores a resume's launch before its spawn, and holds the session under it once resumed.
      if (sessions.has(event.sessionId)) {
        sessions.set(event.sessionId, { ...sessions.get(event.sessionId)!, launchId: event.launchId, ...(event.type === 'resumed' ? { state: 'idle', released: false } : {}) });
      }
    },
    readRoster: async () => {},
    run: (work) => work(),
    log: (line) => logs.push(line),
    ...patch,
  };

  return {
    ports: all, sessions, entries, events, logs, guarded, resuming, runner, resumes,
    holderIs: (value: HeldLookup) => (lookup = value),
    stop: () => stopRunning(),
    expire: () => expireRunning(),
  };
}

describe('HeldResume resume', () => {
  it('takes a live session as it is, without resuming it', async () => {
    const h = ports(session({ state: 'idle' }));

    h.entries.push(entry('s1'));
    expect(await new HeldResume(h.ports).resume('s1')).toBeNull();
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it('holds again an ended session the holder lists live, under its stored launch', async () => {
    const h = ports(session());

    h.entries.push(entry('s1'));
    expect(await new HeldResume(h.ports).resume('s1')).toBeNull();
    expect(h.events).toEqual([{ type: 'resumed', sessionId: 's1', launchId: 'launch-1' }]);
    expect(h.guarded.get('s1')).toBeNull();
    expect(h.logs).toContain('session s1 is live in the terminal host under launch launch-1; holding it again');
  });

  it("resumes an ended session with its work item's launch under a launch stored before the spawn, once for resumes asked together", async () => {
    const h = ports(session());
    const held = new HeldResume(h.ports);
    const resume = h.runner.resumeHeld.getMockImplementation()!;

    // The holder lists the resumed process live, which the second resume finds once the first one's spawn ends.
    h.runner.resumeHeld.mockImplementation(async (...args) => {
      h.entries.push(entry('s1'));
      return resume(...args);
    });
    expect(await Promise.all([held.resume('s1'), held.resume('s1')])).toEqual([null, null]);
    // The session as stored once its resume stored the new launch, which the spawn's credential is issued against.
    expect(h.resumes).toEqual([[expect.objectContaining({ id: 's1', launchId: 'launch-2' }), 'auto', 'Task 1 native-1', 'launch-2', LAUNCH.contract, undefined]]);
    expect(h.events).toEqual([{ type: 'resuming', sessionId: 's1', launchId: 'launch-2' }, { type: 'resumed', sessionId: 's1', launchId: 'launch-2' }]);
    expect(h.guarded.get('s1')).toBeNull();
    expect(h.resuming.size).toBe(0);
  });

  it('starts a promptless session again with its contract and name', async () => {
    const h = ports(session({ promptless: true }));

    expect(await new HeldResume(h.ports).resume('s1')).toBeNull();
    expect(h.resumes[0]!.slice(4)).toEqual([LAUNCH.contract, { name: LAUNCH.name }]);
  });

  it('refuses a resume whose spawn the holder did not confirm once the holder is gone, and takes it while the holder still answers', async () => {
    const failing = ports(session());

    failing.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _label, launchId) => {
      failing.holderIs({ error: 'The terminal host runs but does not answer.' });
      return { launchId: launchId!, unconfirmed: 'The connection closed.' };
    });
    expect(await new HeldResume(failing.ports).resume('s1')).toBe('The terminal host runs but does not answer.');
    // It is held under its new launch for the next roster read to decide, as any unconfirmed spawn.
    expect(failing.events).toEqual([{ type: 'resuming', sessionId: 's1', launchId: 'launch-2' }, { type: 'resumed', sessionId: 's1', launchId: 'launch-2', confirmed: false }]);

    const gone = ports(session());

    gone.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _label, launchId) => {
      gone.holderIs({ gone: true });
      return { launchId: launchId!, unconfirmed: 'The connection closed.' };
    });
    expect(await new HeldResume(gone.ports).resume('s1')).toBe('The terminal host closed the connection.');

    const slow = ports(session());

    slow.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _label, launchId) => ({ launchId: launchId!, unconfirmed: 'No answer within 15 seconds.' }));
    expect(await new HeldResume(slow.ports).resume('s1')).toBeNull();
    expect(slow.logs).toContain('session s1: the terminal host did not confirm that the session resumed, so Volant Code will check whether it runs the next time it lists the sessions: No answer within 15 seconds.');
  });

  it('refuses an unknown session, a missing or failing holder, no work item, and a session it does not hold', async () => {
    expect(await new HeldResume(ports(null).ports).resume('s1')).toEqual('No session s1.');

    const holder = ports(session());

    holder.holderIs({ error: 'The terminal host runs but does not answer.' });
    expect(await new HeldResume(holder.ports).resume('s1')).toEqual('The terminal host runs but does not answer.');
    holder.holderIs({ gone: true });
    expect(await new HeldResume(holder.ports).resume('s1')).toEqual('The terminal host did not start.');
    holder.holderIs({ holder: { list: async () => Promise.reject(new Error('The list failed.')), kill: async () => 0 } });
    expect(await new HeldResume(holder.ports).resume('s1')).toEqual('The list failed.');

    expect(await new HeldResume(ports(session(), { launch: () => null }).ports).resume('s1')).toEqual('No work item has session native-1.');

    for (const state of ['ended', 'running'] as const) {
      const h = ports(session({ state, launchId: null }));

      expect(await new HeldResume(h.ports).resume('s1')).toEqual(NOT_HELD);
      expect(h.runner.resumeHeld).not.toHaveBeenCalled();
      expect(h.events).toEqual([]);
    }
  });

  it('passes on the refusal of the spawn and of the leftovers check, and refuses with a runner that cannot resume', async () => {
    const h = ports(session());

    h.runner.resumeHeld.mockResolvedValueOnce({ error: 'No program.' });
    expect(await new HeldResume(h.ports).resume('s1')).toBe('No program.');

    const leftovers = ports(session());

    leftovers.runner.leftovers.mockResolvedValueOnce({ error: 'The process list failed.' });
    expect(await new HeldResume(leftovers.ports).resume('s1')).toBe('The process list failed.');

    const none = ports(session());

    expect(await new HeldResume({ ...none.ports, runner: { stop: none.runner.stop } }).resume('s1')).toBe('This harness cannot resume sessions.');
  });

  it('refuses a session still running that the holder no longer lists, and reads the roster once the resume has left its lane', async () => {
    // The roster read ends the session, as the roster does for a session the holder no longer runs; it skips a session whose resume runs.
    const readRoster = vi.fn(async () => {
      if (!h.resuming.has('s1')) h.sessions.set('s1', session({ state: 'ended' }));
    });
    const h = ports(session({ state: 'running' }), { readRoster });

    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Session native-1 is still ending. Try again in a moment.');
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
    expect(readRoster).toHaveBeenCalledTimes(1);
    expect(await new HeldResume(h.ports).resume('s1')).toBeNull();
    expect(h.runner.resumeHeld).toHaveBeenCalledTimes(1);
  });

  it('refuses a session the holder no longer lists even when the roster read after it fails', async () => {
    const h = ports(session({ state: 'starting' }), { readRoster: async () => Promise.reject(new Error('no roster')) });

    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Session native-1 is still starting. Try again in a moment.');
    await vi.waitFor(() => expect(h.logs).toContain('session s1: reading the roster after its resume was refused failed: no roster'));
  });

  it('answers a refused resume without waiting for the roster read it starts', async () => {
    const readRoster = vi.fn(() => new Promise<void>(() => {}));
    const h = ports(session({ state: 'running' }), { readRoster });

    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Session native-1 is still ending. Try again in a moment.');
    expect(readRoster).toHaveBeenCalledTimes(1);
  });

  it('refuses a resume while processes of the last run still run, and records their pids', async () => {
    const h = ports(session());

    h.runner.leftovers.mockResolvedValueOnce([{ pid: 100, created: 'a' }, { pid: 101, created: 'b' }]);
    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Session native-1 still has 2 processes from its previous run (pids 100, 101). Stop the processes or wait for the processes to end.');
    expect(h.guarded.get('s1')).toEqual([100, 101]);
    h.runner.leftovers.mockResolvedValueOnce([{ pid: 100, created: 'a' }]);
    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Session native-1 still has 1 process from its previous run (pid 100). Stop the process or wait for the process to end.');
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
  });

  it.each(['the holder lookup', 'the holder list', 'the leftovers check'])('runs its checks in the lane, so a Stop during %s ends the resume before its spawn', async (phase) => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const listed: HeldLookup = { holder: { list: async () => (phase === 'the holder list' ? (h.stop(), await held, []) : []), kill: async () => 0 } };
    const h = ports(session(), { holder: async () => (phase === 'the holder lookup' ? (h.stop(), await held, listed) : listed) });

    h.runner.leftovers.mockImplementationOnce(async () => (phase === 'the leftovers check' ? (h.stop(), await held, []) : []));

    const resume = new HeldResume(h.ports).resume('s1');

    expect(await resume).toEqual('Session native-1 was stopped while it resumed.');
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it('starts no spawn once its deadline passed during its checks, though no later operation started', async () => {
    const h = ports(session());
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));

    h.runner.leftovers.mockImplementationOnce(async () => (h.expire(), await held, []));
    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Volant Code could not confirm within 60 seconds that the session resumed. Try again.');
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it('holds the session under its new launch when the deadline passes during the spawn, and keeps the late result', async () => {
    const h = ports(session());
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));

    h.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _label, launchId) => (h.expire(), await held, { launchId: launchId! }));
    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Volant Code could not confirm within 60 seconds that the session resumed. The session may still start. Try again in a moment.');
    // Unconfirmed, so the roster read that finds the process confirms its credential.
    expect(h.events).toEqual([{ type: 'resuming', sessionId: 's1', launchId: 'launch-2' }, { type: 'resumed', sessionId: 's1', launchId: 'launch-2', confirmed: false }]);
    release();
    await vi.waitFor(() => expect(h.logs).toContain('session s1 resumed in the terminal host'));
    expect(h.runner.stop).not.toHaveBeenCalled();
  });

  it('ends the resumed process and refuses the resume when Delete removed the session during the spawn', async () => {
    const h = ports(session());

    h.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _label, launchId) => {
      h.sessions.delete('s1');
      return { launchId: launchId! };
    });
    expect(await new HeldResume(h.ports).resume('s1')).toEqual('No session s1.');
    expect(h.runner.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'native-1', launchId: 'launch-2' }, 'operator');
    expect(h.logs).toContain('session s1 changed while it resumed; ended the resumed process');
  });

  it('says when ending a process resumed for a stopped session failed, and leaves a newer launch its process', async () => {
    const failed = ports(session());

    failed.runner.stop.mockResolvedValueOnce({ error: 'No answer.' });
    failed.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _label, launchId) => (failed.stop(), { launchId: launchId! }));
    expect(await new HeldResume(failed.ports).resume('s1')).toEqual('Session native-1 was stopped while it resumed.');
    await vi.waitFor(() => expect(failed.logs).toContain('session s1 changed while it resumed; ending the resumed process failed, so it may still be running: No answer.'));

    const newer = ports(session());

    newer.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _label, launchId) => {
      newer.sessions.set('s1', session({ state: 'idle', launchId: 'launch-9' }));
      return { launchId: launchId! };
    });
    expect(await new HeldResume(newer.ports).resume('s1')).toEqual('Session native-1 changed while it resumed. Try again.');
    expect(newer.runner.stop).not.toHaveBeenCalled();
    expect(newer.logs).toContain('session s1 finished resuming after it changed; its resume was ignored');
  });

  it('decides again when the session was held again under another launch before its spawn, or was deleted', async () => {
    let reads = 0;
    const h = ports(session(), {
      launch: () => {
        // Another resume held it again under its launch, and the holder lists it live, after this one decided to spawn.
        if (reads++ === 0) {
          h.sessions.set('s1', session({ state: 'idle', launchId: 'launch-9' }));
          h.entries.push(entry('s1'));
        }

        return LAUNCH;
      },
    });

    expect(await new HeldResume(h.ports).resume('s1')).toBeNull();
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();

    const deleted = ports(session(), { launch: () => (deleted.sessions.delete('s1'), LAUNCH) });

    expect(await new HeldResume(deleted.ports).resume('s1')).toBe('No session s1.');
    expect(deleted.runner.resumeHeld).not.toHaveBeenCalled();
  });
});

describe('HeldResume revive', () => {
  it('holds again an ended session the holder lists live, unless its resume is in flight', () => {
    const h = ports(session());

    h.resuming.add('s1');
    new HeldResume(h.ports).revive('s1');
    expect(h.events).toEqual([]);
    h.resuming.delete('s1');
    new HeldResume(h.ports).revive('s1');
    expect(h.events).toEqual([{ type: 'resumed', sessionId: 's1', launchId: 'launch-1' }]);
  });
});
