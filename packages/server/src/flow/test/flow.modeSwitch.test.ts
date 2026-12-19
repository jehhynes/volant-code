import { describe, expect, it } from 'vitest';
import type { HarnessRecord } from '@volant/domain/model';
import type { SwitchStep } from '@volant/domain/contract/harness';
import type { FlowAction } from '../flow.js';
import { Rig } from './flowRig.js';
import { legacyPrompt } from '../../test/legacyPrompt.js';

type Start = Extract<FlowAction, { type: 'start-session' }>;

/** A started Claude task session of an ad-hoc work item with a playbook, whose turn end settles it; its launch and its stored record. */
function running(): { h: Rig; sessionId: string; launch: string; record: HarnessRecord } {
  const h = new Rig();

  h.store.work.updateWorkItem(legacyPrompt(h.store.work, { prompt: 'Write hello.txt', repoRoot: 'D:/scratch', harness: 'claude' }, h.now), { playbook: 'dev:question' });

  const start = h.act({ type: 'start', workItemId: 1 }).find((action): action is Start => action.type === 'start-session')!;
  const sessionId = h.started(start);

  h.act({ type: 'state-observed', sessionId, state: 'idle', detail: null });

  const session = h.store.sessions.session(sessionId)!;

  return { h, sessionId, launch: session.launchId!, record: session.harnessRecord! };
}

const record = (phase: string): HarnessRecord => ({ version: 2, data: { codeMode: false, mode: 'structured', phase } });

describe('a switch of a session mode in the flow', () => {
  it('applies each step on the record the step before stored, moves the session to the new launch at done, and records History once', () => {
    const { h, sessionId, launch, record: first } = running();
    const step = (one: SwitchStep) => h.send({ type: 'mode-switch', sessionId, step: one }).refused;
    // The new leg's credential, issued against the old launch at its spawn, is current only once the switch is done.
    const credential = h.store.credentials.issue(sessionId, launch, 'L2')!;

    expect(step({ step: 'begun', to: 'terminal', expectedLaunch: launch, previousRecord: first, harnessRecord: record('ending') })).toBeNull();
    expect(step({ step: 'ended-old', to: 'terminal', expectedLaunch: launch, previousRecord: record('ending'), harnessRecord: record('starting') })).toBeNull();
    expect(h.store.credentials.owner(credential)?.pending).toBe(true);
    expect(step({ step: 'done', to: 'terminal', expectedLaunch: launch, previousRecord: record('starting'), launchId: 'L2', harnessRecord: record('done') })).toBeNull();

    const session = h.store.sessions.session(sessionId)!;

    expect(session).toMatchObject({ launchId: 'L2', harnessRecord: record('done'), state: 'idle' });
    expect(h.store.credentials.owner(credential)).toEqual({ sessionId, pending: false, launchId: 'L2' });
    expect(h.store.ticketHistory(1)!.events.filter((event) => event.fact?.type === 'mode-switched').map((event) => event.fact)).toEqual([{ type: 'mode-switched', to: 'terminal' }]);
  });

  it('shows a new leg that waits on a start prompt as waiting on it until a roster read sees it start, leaving the work item as it was', () => {
    const { h, sessionId, launch, record: first } = running();
    const status = h.store.work.workItem(1)!.status;

    h.act({ type: 'mode-switch', sessionId, step: { step: 'done', to: 'terminal', expectedLaunch: launch, previousRecord: first, launchId: 'L2', harnessRecord: record('done'), startPrompt: 'start-prompt' } });
    expect(h.store.sessions.session(sessionId)).toMatchObject({ launchId: 'L2', state: 'waiting', stateDetail: 'start-prompt' });

    h.act({ type: 'roster', sessions: [{ sessionId, state: 'idle', detail: null, started: true }] });
    expect(h.store.sessions.session(sessionId)).toMatchObject({ state: 'idle', stateDetail: null });
    expect(h.store.work.workItem(1)!.status).toBe(status);
  });

  it('keeps a usage-limit wait through a start prompt the switch showed, and reopens a settled task when a turn follows the prompt', () => {
    const limited = running();
    const resetsAt = limited.h.now + 60_000;

    limited.h.act({ type: 'limit-found', sessionId: limited.sessionId, limit: { kind: 'usage', window: null, resetsAt, exact: true, cli: false, message: null } });
    const status = limited.h.store.work.workItem(1)!.status;

    limited.h.act({ type: 'mode-switch', sessionId: limited.sessionId, step: { step: 'done', to: 'terminal', expectedLaunch: limited.launch, previousRecord: limited.record, launchId: 'L2', harnessRecord: record('done'), startPrompt: 'start-prompt' } });
    limited.h.act({ type: 'roster', sessions: [{ sessionId: limited.sessionId, state: 'idle', detail: null, started: true }] });
    expect(limited.h.store.sessions.session(limited.sessionId)).toMatchObject({ state: 'idle', rateLimit: { launchId: 'L2', resetsAt } });
    expect(limited.h.store.work.workItem(1)!.status).toBe(status);

    // The same through an ID the terminal moved to, as by /clear, whose SessionStart is its start.
    const moved = running();
    const movedResets = moved.h.now + 60_000;

    moved.h.act({ type: 'limit-found', sessionId: moved.sessionId, limit: { kind: 'usage', window: null, resetsAt: movedResets, exact: true, cli: false, message: null } });
    moved.h.act({ type: 'mode-switch', sessionId: moved.sessionId, step: { step: 'done', to: 'terminal', expectedLaunch: moved.launch, previousRecord: moved.record, launchId: 'L2', harnessRecord: record('done'), startPrompt: 'start-prompt' } });
    moved.h.act({ type: 'roster', sessions: [], identities: [{ sessionId: moved.sessionId, nativeSessionId: 'new-native-uuid', shortId: 'new-nati', state: 'idle', detail: null, started: true }] });
    expect(moved.h.store.sessions.session(moved.sessionId)).toMatchObject({ state: 'idle', nativeSessionId: 'new-native-uuid', rateLimit: { resetsAt: movedResets } });

    const { h, sessionId, launch, record: first } = running();

    expect(h.store.work.workItem(1)!.status).not.toBe('running');
    h.act({ type: 'mode-switch', sessionId, step: { step: 'done', to: 'terminal', expectedLaunch: launch, previousRecord: first, launchId: 'L2', harnessRecord: record('done'), startPrompt: 'start-prompt' } });
    h.act({ type: 'roster', sessions: [{ sessionId, state: 'running', detail: null }] });
    expect(h.store.work.workItem(1)!.status).toBe('running');
  });

  it('refuses a step whose launch or record moved on, as one that recovery or a later operation replaced, changing nothing', () => {
    const { h, sessionId, launch, record: first } = running();

    expect(h.send({ type: 'mode-switch', sessionId, step: { step: 'begun', to: 'terminal', expectedLaunch: 'other', previousRecord: first, harnessRecord: record('ending') } }).refused).toBe('The session runs under another launch now.');
    expect(h.send({ type: 'mode-switch', sessionId, step: { step: 'ended-old', to: 'terminal', expectedLaunch: launch, previousRecord: record('ending'), harnessRecord: record('starting') } }).refused).toBe('The session changed during the switch.');
    expect(h.store.sessions.session(sessionId)!.harnessRecord).toEqual(first);
  });

  it('ends the session at a failed step whose old process is gone, with the failure as History says it', () => {
    const { h, sessionId, launch, record: first } = running();

    h.act({ type: 'mode-switch', sessionId, step: { step: 'failed', to: 'terminal', expectedLaunch: launch, previousRecord: first, error: 'The switch did not start the terminal.', ended: true, harnessRecord: record('failed') } });

    expect(h.store.sessions.session(sessionId)).toMatchObject({ state: 'ended', harnessRecord: record('failed') });
    expect(h.store.ticketHistory(1)!.events.at(-1)?.fact).toEqual({ type: 'mode-switch-failed', to: 'terminal', message: 'The switch did not start the terminal.' });
  });

  it('rebinds a usage-limit wait to the new launch, so the continue reaches the new process', () => {
    const { h, sessionId, launch, record: first } = running();

    h.act({ type: 'limit-found', sessionId, limit: { kind: 'usage', window: null, resetsAt: h.now + 60_000, exact: true, cli: false, message: null } });
    expect(h.store.sessions.session(sessionId)!.rateLimit?.launchId).toBe(launch);
    h.act({ type: 'mode-switch', sessionId, step: { step: 'done', to: 'terminal', expectedLaunch: launch, previousRecord: first, launchId: 'L2', harnessRecord: record('done') } });

    expect(h.store.sessions.session(sessionId)!.rateLimit).toMatchObject({ launchId: 'L2', resetsAt: h.now + 60_000 });
  });

  it("ignores a state, limit or end read from a launch the session no longer runs under, and applies one from its own", () => {
    const { h, sessionId, launch, record: first } = running();

    h.act({ type: 'mode-switch', sessionId, step: { step: 'done', to: 'terminal', expectedLaunch: launch, previousRecord: first, launchId: 'L2', harnessRecord: record('done') } });
    h.act({ type: 'state-observed', sessionId, state: 'running', detail: null, launchId: launch });
    h.act({ type: 'session-ended', sessionId, cause: 'Claude exited with code 0.', launchId: launch });
    h.act({ type: 'limit-found', sessionId, limit: { kind: 'usage', window: null, resetsAt: h.now + 60_000, exact: true, cli: false, message: null }, launchId: launch });
    expect(h.store.sessions.session(sessionId)).toMatchObject({ state: 'idle', rateLimit: null });

    h.act({ type: 'state-observed', sessionId, state: 'running', detail: null, launchId: 'L2' });
    expect(h.store.sessions.session(sessionId)!.state).toBe('running');
  });
});
