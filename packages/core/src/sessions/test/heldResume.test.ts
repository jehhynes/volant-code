import { describe, expect, it, vi } from 'vitest';
import type { HarnessEvent, SessionOperation } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { HeldResume } from '../heldResume.js';
import type { HeldResumePorts } from '../heldResume.js';
import type { HeldEntry } from '../heldHost.js';

const ended = (patch: Partial<Session> = {}): Session => ({ id: 's1', harness: 'acme', state: 'ended', shortId: 'abc', launchId: 'L0', nativeSessionId: 'n1', lastTree: [], ...patch }) as Session;

function resume(stored: Session, live: HeldEntry[] = [], patch: Partial<HeldResumePorts> = {}) {
  const sent: HarnessEvent[] = [];
  const sessions = new Map([[stored.id, stored]]);
  const current: SessionOperation = { current: () => true };
  const ports: HeldResumePorts = {
    held: (session) => session.harness === 'acme',
    notHeld: 'Not held.',
    holder: async () => ({ holder: { list: async () => live, kill: async () => 0 } }),
    session: (id) => sessions.get(id) ?? null,
    launch: () => ({ permissionMode: 'auto', label: 'Task', contract: 'C', name: '' }),
    lanes: { resume: (_id, work) => work(current), resumeInFlight: () => false },
    runner: {
      leftovers: async () => [],
      newLaunchId: () => 'L1',
      resumeHeld: vi.fn(async () => ({ launchId: 'L1' })),
      stop: async () => null,
    },
    guard: vi.fn(),
    readRoster: async () => {},
    send: (event) => {
      sent.push(event);
      if (event.type === 'resumed') sessions.set(stored.id, { ...sessions.get(stored.id)!, state: 'idle', launchId: event.launchId });
    },
    run: (work) => work(),
    log: () => {},
    ...patch,
  };

  return { subject: new HeldResume(ports), sent, ports };
}

describe('HeldResume', () => {
  it('stores the new launch before it spawns the ended session, then holds it under that launch', async () => {
    const t = resume(ended());

    expect(await t.subject.resume('s1')).toBeNull();
    expect(t.sent).toEqual([
      { type: 'resuming', sessionId: 's1', launchId: 'L1' },
      { type: 'resumed', sessionId: 's1', launchId: 'L1' },
    ]);
  });

  it('holds a session the holder still runs again without a spawn, and refuses one it does not hold', async () => {
    const t = resume(ended(), [{ session: 's1', exitedAt: null, clients: 0, lastInputAt: null, lastOutputAt: null }]);

    expect(await t.subject.resume('s1')).toBeNull();
    expect(t.ports.runner.resumeHeld).not.toHaveBeenCalled();
    expect(t.sent).toEqual([{ type: 'resumed', sessionId: 's1', launchId: 'L0' }]);
    expect(await resume(ended({ harness: 'other' })).subject.resume('s1')).toBe('Not held.');
    expect(await t.subject.resume('nope')).toBe('No session nope.');
  });

  it('refuses while processes of the last run still run, recording them for the guard', async () => {
    const t = resume(ended({ lastTree: [{ pid: 4, created: '1' }] }), [], {});

    t.ports.runner.leftovers = async () => [{ pid: 4, created: '1' }];
    expect(await t.subject.resume('s1')).toBe('Session abc still has 1 process from its previous run (pid 4). Stop them or wait for them to end.');
    expect(t.ports.guard).toHaveBeenCalledWith('s1', [4]);
  });

  it('passes the spawn’s refusal on, and says a starting session is still starting', async () => {
    const t = resume(ended());

    t.ports.runner.resumeHeld = async () => ({ error: 'No program.' });
    expect(await t.subject.resume('s1')).toBe('No program.');
    expect(await resume(ended({ state: 'starting' })).subject.resume('s1')).toBe('Session abc is still starting; try again in a moment.');
  });
});
