import { t } from '@volant/shared/language/serverTexts';
import { PIPELESS } from './pipeless.js';
import { describe, expect, it, vi } from 'vitest';
import type { Session } from '@volant/domain/model';
import type { HarnessEvent, SessionRunner } from '@volant/domain/contract/harness';
import { HeldResume } from '../heldResume.js';
import type { HeldResumePorts } from '../heldResume.js';
import { heldRecord } from '../record.js';

// The resume's mechanics are tested in core (`@volant/core/sessions/heldResume`); this tests Claude's binding of them.

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', harness: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'ended', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: 5, released: true, releasing: false, question: null, reports: [],
    retiredIds: [], harnessRecord: heldRecord(true), launchId: 'launch-1', ...patch,
  };
}

function ports(stored: Session) {
  const events: HarnessEvent[] = [];
  const runner = {
    leftovers: vi.fn<NonNullable<SessionRunner['leftovers']>>(async () => []),
    resumeHeld: vi.fn<NonNullable<SessionRunner['resumeHeld']>>(async (...args) => ({ launchId: args[3]! })),
    newLaunchId: () => 'launch-2',
    stop: vi.fn<SessionRunner['stop']>(async () => null),
  };
  const all: HeldResumePorts = {
    holder: async () => ({ holder: { list: async () => [], spawn: async () => ({ session: 's', pid: 1 }), kill: async () => 0, screen: async () => ({ head: '', text: '' }), ...PIPELESS } }),
    session: () => stored,
    launch: () => ({ permissionMode: 'auto', label: 'Task 1 native-1', contract: 'Report to Volant Code.', name: 'Task 1' }),
    lanes: { resume: (_id, work) => work({ current: () => true }), resumeInFlight: () => false },
    runner,
    guard: () => {},
    send: (event) => events.push(event),
    readRoster: async () => {},
    run: (work) => work(),
    log: () => {},
  };

  return { ports: all, events, runner };
}

describe("Claude's HeldResume", () => {
  it('resumes a session Volant Code held', async () => {
    const h = ports(session());

    expect(await new HeldResume(h.ports).resume('s1')).toBeNull();
    expect(h.events).toEqual([{ type: 'resuming', sessionId: 's1', launchId: 'launch-2' }, { type: 'resumed', sessionId: 's1', launchId: 'launch-2' }]);
  });

  it('refuses to resume a session Volant Code did not hold, whatever its state, and starts nothing', async () => {
    for (const state of ['ended', 'running'] as const) {
      const h = ports(session({ state, harnessRecord: null, launchId: null }));

      expect(await new HeldResume(h.ports).resume('s1')).toEqual(t('harness.notHeld.note'));
      expect(h.runner.resumeHeld).not.toHaveBeenCalled();
      expect(h.events).toEqual([]);
    }
  });
});
