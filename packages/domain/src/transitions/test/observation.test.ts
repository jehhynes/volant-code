import { describe, expect, it } from 'vitest';
import type { Session } from '../../model.js';
import { adoptIdentity, idleRelease, limitFound, modelSwitched, observeState, sessionEnded } from '../observation.js';
import { sessionLine } from '../sessionHistory.js';
import { QUESTION_CARD } from '../../list/group.js';
import type { SettledItem, StateRecords } from '../observation.js';

// The transitions run on records built here: no store, no settings, no rig.

const NOW = 1_000_000_000;
const MINUTE = 60_000;
const CAUSE = 'The process that held the session stopped.';
const USAGE = { kind: 'usage' as const, window: null, resetsAt: NOW + 60 * MINUTE, exact: true, cli: false, message: null };

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', harness: 'acme', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'running', stateAt: NOW - MINUTE, stateDetail: null,
    outcome: null, outcomeDetail: null, startedAt: NOW - 10 * MINUTE, endedAt: null, released: false, releasing: false, question: null, reports: ['done'], retiredIds: [], ...patch,
  };
}

function item(patch: Partial<SettledItem> = {}): SettledItem {
  return {
    id: 1, ticketId: 1, playbook: 'dev:develop', status: 'running', taskPrompt: null, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null,
    createdAt: NOW - 20 * MINUTE, statusAt: NOW - 10 * MINUTE, runStartedAt: NOW - 10 * MINUTE, readyAt: null, arrivedAt: null, doneAt: null, doneReason: null, session: false, ...patch,
  } as SettledItem;
}

function records(patch: Partial<StateRecords> = {}): StateRecords {
  return { session: session(), waitsOn: null, item: item(), approval: null, doneCheck: null, worktree: false, questionCard: () => false, ...patch };
}

describe('a held session whose process is gone', () => {
  it('ends a session in a turn with the cause and blocks its work item with it', () => {
    const steps = sessionEnded({ session: session(), item: item(), approval: null }, { type: 'session-ended', sessionId: 's1', cause: CAUSE }, NOW);

    expect(steps).toEqual([
      { type: 'session', sessionId: 's1', patch: { state: 'ended', stateAt: NOW, stateDetail: null, endedAt: NOW, released: true, releasing: false, question: null, outcome: 'failed', outcomeDetail: CAUSE } },
      { type: 'work', item: item(), step: { type: 'status', patch: { status: 'blocked', error: CAUSE } } },
    ]);
  });

  it('leaves a starting session to its start’s failure and settles a finished turn’s work item only while it runs', () => {
    const event = { type: 'session-ended', sessionId: 's1', cause: CAUSE } as const;

    expect(sessionEnded({ session: session({ state: 'starting' }), item: item(), approval: null }, event, NOW)).toEqual([]);

    const end = { type: 'session', sessionId: 's1', patch: { state: 'ended', stateAt: NOW, stateDetail: null, endedAt: NOW, released: true, releasing: false, question: null } };
    const rateLimit = { ...USAGE, since: NOW, at: NOW, launchId: null, attempts: 0, nextAt: NOW + 61 * MINUTE };

    // Idle on a running work item, as while background work ran: nothing would wake it now.
    expect(sessionEnded({ session: session({ state: 'idle' }), item: item(), approval: null }, event, NOW)).toEqual([end, { type: 'ended', session: session({ state: 'ended' }) }]);
    expect(sessionEnded({ session: session({ state: 'idle', rateLimit }), item: item(), approval: null }, event, NOW)).toEqual([end]);
    expect(sessionEnded({ session: session({ state: 'idle' }), item: item({ status: 'blocked' }), approval: null }, event, NOW)).toEqual([end]);
    expect(sessionEnded({ session: session({ state: 'idle' }), item: item({ status: 'in-review' }), approval: null }, event, NOW)).toEqual([end]);
  });
});

describe('the idle limit', () => {
  it('releases a held session its harness reports idle past the limit', () => {
    expect(idleRelease(session({ state: 'idle' }))).toEqual([{ type: 'release', session: session({ state: 'idle' }) }]);
    expect(idleRelease(session())).toEqual([{ type: 'release', session: session() }]);
  });

  it('keeps a session waiting on its usage limit, a starting one, an ended one and an unknown one', () => {
    const limited = session({ state: 'idle', rateLimit: { ...USAGE, since: NOW, at: NOW, launchId: null, attempts: 0, nextAt: NOW + 61 * MINUTE } });

    expect(idleRelease(limited)).toEqual([]);
    expect(idleRelease(session({ state: 'starting' }))).toEqual([]);
    expect(idleRelease(session({ state: 'ended' }))).toEqual([]);
    expect(idleRelease(null)).toEqual([]);
  });
});

describe('identity changes', () => {
  const change = { sessionId: 's1', nativeSessionId: 'native-2', shortId: 'native-2', state: 'running' as const, detail: null };

  it("follows a held process's new ID, retiring the old one, and records the short ID change", () => {
    expect(adoptIdentity(session(), change)).toEqual({ steps: [{ type: 'session', sessionId: 's1', patch: { nativeSessionId: 'native-2', shortId: 'native-2', retiredIds: ['native-1'] } }], observations: [{ sessionId: 's1', workItemId: 1, retired: 'native-1', shortId: 'native-2' }] });
  });

  it('returns a held process to an ID it retired', () => {
    const retired = session({ retiredIds: ['native-2'] });

    expect(adoptIdentity(retired, change)?.steps).toEqual([{ type: 'session', sessionId: 's1', patch: { nativeSessionId: 'native-2', shortId: 'native-2', retiredIds: ['native-1'] } }]);
  });

  it('ignores a change to the current ID, a session that is still starting, and an unknown session', () => {
    expect(adoptIdentity(session({ nativeSessionId: 'native-2' }), change)).toBeNull();
    expect(adoptIdentity(session({ state: 'starting' }), change)).toBeNull();
    expect(adoptIdentity(null, change)).toBeNull();
  });
});

describe('turn ends and new turns of held sessions', () => {
  it('leaves a pending end to its harness when a new turn starts', () => {
    expect(observeState(records({ session: session({ state: 'idle', releasing: true }) }), 'running', null, null, NOW).steps).toEqual([
      { type: 'session', sessionId: 's1', patch: { state: 'running', stateAt: NOW, stateDetail: null, endedAt: null, turnAt: NOW } },
    ]);
  });

  it("keeps the turn end time of a child idle on a question card stored before children asked their parent, which bounds its result, and settles", () => {
    const child = session({ kind: 'child', parentId: 's0', state: 'idle', stateAt: NOW - MINUTE, stateDetail: QUESTION_CARD });

    const parent = session({ id: 's0', state: 'idle' });
    const steps = observeState(records({ session: child, parent, deferred: () => false }), 'idle', null, null, NOW).steps;

    expect(steps[0]).toEqual({ type: 'session', sessionId: 's1', patch: expect.objectContaining({ state: 'idle', stateAt: NOW - MINUTE, stateDetail: null }) });
    // The turn end still settles the work item from its parent.
    expect(steps.some((step) => step.type === 'work')).toBe(true);
    expect(observeState(records({ session: child }), 'running', null, null, NOW).steps[0]).toMatchObject({ patch: { state: 'running', stateDetail: null } });
    // A task session's card is no stale one.
    expect(observeState(records({ session: session({ state: 'idle', stateDetail: QUESTION_CARD }) }), 'idle', null, null, NOW).steps.length).toBeGreaterThan(0);
  });

  it("applies the end rule at a held session's turn end, and runs neither it nor the work item at a limit the session continues after", () => {
    const held = observeState(records(), 'idle', null, null, NOW).steps;

    expect(held.map((step) => step.type)).toEqual(['session', 'end-held', 'work']);
    expect(observeState(records(), 'failed', 'rate_limit', USAGE, NOW).steps.map((step) => step.type)).toEqual(['session']);
  });
});

describe('a limit found after the turn ended', () => {
  it("keeps the limit and runs a held session's settled work item again", () => {
    const ended = session({ state: 'idle', stateAt: NOW - MINUTE });
    const finished = item({ status: 'finished', statusAt: NOW - MINUTE });
    const steps = limitFound(ended, finished, USAGE, NOW);

    expect(steps[0]).toMatchObject({ type: 'session', patch: { rateLimit: { resetsAt: USAGE.resetsAt, attempts: 0, at: NOW } } });
    expect(steps[1]).toEqual({ type: 'work', item: finished, step: { type: 'status', patch: { status: 'running', error: null } } });
    expect(limitFound(session(), finished, USAGE, NOW)).toEqual([]);
  });
});

describe('a session that waited on a prompt before it started', () => {
  const prompted = (patch: Partial<StateRecords> = {}) => records({ session: session({ state: 'waiting', stateDetail: 'start-prompt' }), waitsOn: 'start-prompt', ...patch });

  it('takes idle at its start as no turn end, settling nothing and keeping its usage-limit wait', () => {
    const limit = { ...USAGE, since: NOW, at: NOW, launchId: 'L2', attempts: 0, nextAt: NOW + 61 * MINUTE };
    const changes = observeState(prompted({ session: session({ state: 'waiting', stateDetail: 'start-prompt', rateLimit: limit }) }), 'idle', null, null, NOW, true);

    expect(changes.steps).toEqual([{ type: 'session', sessionId: 's1', patch: { state: 'idle', stateAt: NOW, stateDetail: null, endedAt: null } }]);
  });

  it("takes idle from a turn's own end after the prompt as that turn's end, and a turn after the prompt as a new one", () => {
    expect(observeState(prompted(), 'idle', null, null, NOW).steps).toContainEqual({ type: 'work', item: item(), step: { type: 'end-run', session: expect.objectContaining({ state: 'idle' }) } });

    const finished = item({ status: 'finished' });
    const running = observeState(prompted({ item: finished }), 'running', null, null, NOW, true).steps;

    expect(running[0]).toMatchObject({ patch: { state: 'running', turnAt: NOW } });
    expect(running).toContainEqual({ type: 'work', item: finished, step: { type: 'status', patch: { status: 'running', error: null } } });
  });
});

describe('a switch of the model a harness took', () => {
  const names = { name: 'session 3', mode: null, continues: null };

  it("writes only the fields switched as the session's choice, and words the History entry with the model the harness answered", () => {
    const switched = modelSwitched(session({ launchId: 'L1' }), { type: 'model-switched', sessionId: 's1', launchId: 'L1', to: { model: { requested: { follow: 'sonnet' }, id: 'sonnet' }, effort: null }, resolved: 'claude-sonnet-5-5' });

    expect(switched.steps).toEqual([{ type: 'session', sessionId: 's1', patch: { requested: { follow: 'sonnet' }, launched: 'sonnet', effort: null } }]);
    expect(sessionLine(switched.fact!, names, 0).text).toBe('Session 3 switched to Sonnet 5.5 from its next turn');
    // An older build's record of the harness's own model names only what it did name.
    expect(sessionLine({ type: 'model-switched', model: null, speed: 'priority' }, names, 0).text).toBe('Session 3 switched to speed priority from its next turn');
  });

  it('changes nothing for a session gone or running under another launch', () => {
    const event = { type: 'model-switched' as const, sessionId: 's1', launchId: 'L1', to: { effort: 'high' }, resolved: null };

    expect(modelSwitched(session({ launchId: 'L2' }), event)).toEqual({ steps: [], fact: null });
    expect(modelSwitched(null, event)).toEqual({ steps: [], fact: null });
  });
});
