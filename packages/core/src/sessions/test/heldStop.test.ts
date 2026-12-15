import { describe, expect, it, vi } from 'vitest';
import type { Session } from '@volant/domain/model';
import { HeldStop } from '../heldStop.js';
import type { HeldStopPorts } from '../heldStop.js';

const ended = (patch: Partial<Session> = {}): Session => ({ id: 's1', harness: 'acme', state: 'ended', shortId: 'abc', launchId: 'L0', nativeSessionId: 'n1', lastTree: [], ...patch }) as Session;

describe('HeldStop', () => {
  function stops(session: Session, patch: Partial<HeldStopPorts> = {}) {
    const stopped: unknown[] = [];
    const ports: HeldStopPorts = {
      session: () => session,
      held: { stop: async (target) => (stopped.push(target), null), heldActivity: async () => ({ clients: 0, lastInputAt: null }), markers: () => new Map() },
      idleMs: 1000,
      now: () => 10_000,
      log: () => {},
      ...patch,
    };

    return { subject: new HeldStop(ports), stopped };
  }

  it('stops at once for the operator, and releases an idle session past the idle limit', async () => {
    const settled = vi.fn(async () => {});
    const idle = { ...ended(), state: 'idle', releasing: true, released: false, stateAt: 0 } as Session;

    const operator = stops(ended({ state: 'running' }));
    await operator.subject.stop({ reason: 'operator', sessionId: 's1', harness: 'acme', shortId: 'abc', launchId: 'L0' }, settled);
    expect(operator.stopped).toEqual([{ sessionId: 's1', shortId: 'abc', launchId: 'L0' }]);

    const release = stops(idle);
    await release.subject.stop({ reason: 'release', sessionId: 's1', harness: 'acme', shortId: 'abc' }, settled);
    expect(release.stopped).toHaveLength(1);
    expect(settled).toHaveBeenCalledTimes(2);
  });

  it('defers a release while a terminal is attached or input came after the turn, and skips one that no longer waits', async () => {
    const idle = { ...ended(), state: 'idle', releasing: true, released: false, stateAt: 0 } as Session;
    const attached = stops(idle, { held: { stop: async () => null, heldActivity: async () => ({ clients: 1, lastInputAt: null }), markers: () => new Map() } });
    const typed = stops(idle, { held: { stop: async () => null, heldActivity: async () => ({ clients: 0, lastInputAt: 9_000 }), markers: () => new Map() } });
    const settled = vi.fn(async () => {});

    await attached.subject.stop({ reason: 'release', sessionId: 's1', harness: 'acme', shortId: 'abc' }, settled);
    await typed.subject.stop({ reason: 'release', sessionId: 's1', harness: 'acme', shortId: 'abc' }, settled);
    await stops(ended({ releasing: false } as Partial<Session>)).subject.stop({ reason: 'release', sessionId: 's1', harness: 'acme', shortId: 'abc' }, settled);
    expect(settled).not.toHaveBeenCalled();
  });
});
