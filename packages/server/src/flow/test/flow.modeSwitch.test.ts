import { describe, expect, it } from 'vitest';
import type { ProviderRecord } from '@volant/domain/model';
import type { SwitchStep } from '@volant/domain/contract/provider';
import type { FlowAction } from '../flow.js';
import { Harness } from './flowHarness.js';

type Start = Extract<FlowAction, { type: 'start-session' }>;

/** A started ad-hoc Claude session, its launch and its stored record. */
function running(): { h: Harness; sessionId: string; launch: string; record: ProviderRecord } {
  const h = new Harness();

  h.act({ type: 'adhoc', prompt: 'Write hello.txt', repoRoot: 'D:/scratch', start: false, provider: 'claude' });

  const start = h.act({ type: 'start', workItemId: 1 }).find((action): action is Start => action.type === 'start-session')!;
  const sessionId = h.started(start);

  h.act({ type: 'state-observed', sessionId, state: 'idle', detail: null });

  const session = h.store.sessions.session(sessionId)!;

  return { h, sessionId, launch: session.launchId!, record: session.providerRecord! };
}

const record = (phase: string): ProviderRecord => ({ version: 2, data: { codeMode: false, mode: 'structured', phase } });

describe('a switch of a session mode in the flow', () => {
  it('applies each step on the record the step before stored, moves the session to the new launch at done, and records History once', () => {
    const { h, sessionId, launch, record: first } = running();
    const step = (one: SwitchStep) => h.send({ type: 'mode-switch', sessionId, step: one }).refused;

    expect(step({ step: 'begun', to: 'terminal', expectedLaunch: launch, previousRecord: first, providerRecord: record('ending') })).toBeNull();
    expect(step({ step: 'ended-old', to: 'terminal', expectedLaunch: launch, previousRecord: record('ending'), providerRecord: record('starting') })).toBeNull();
    expect(step({ step: 'done', to: 'terminal', expectedLaunch: launch, previousRecord: record('starting'), launchId: 'L2', providerRecord: record('done') })).toBeNull();

    const session = h.store.sessions.session(sessionId)!;

    expect(session).toMatchObject({ launchId: 'L2', providerRecord: record('done'), state: 'idle' });
    expect(h.store.ticketHistory(1)!.events.filter((event) => event.fact?.type === 'mode-switched').map((event) => event.fact)).toEqual([{ type: 'mode-switched', to: 'terminal' }]);
  });

  it('refuses a step whose launch or record moved on, as one that recovery or a later operation replaced, changing nothing', () => {
    const { h, sessionId, launch, record: first } = running();

    expect(h.send({ type: 'mode-switch', sessionId, step: { step: 'begun', to: 'terminal', expectedLaunch: 'other', previousRecord: first, providerRecord: record('ending') } }).refused).toBe('The session runs under another launch now.');
    expect(h.send({ type: 'mode-switch', sessionId, step: { step: 'ended-old', to: 'terminal', expectedLaunch: launch, previousRecord: record('ending'), providerRecord: record('starting') } }).refused).toBe('The session changed during the switch.');
    expect(h.store.sessions.session(sessionId)!.providerRecord).toEqual(first);
  });

  it('ends the session at a failed step whose old process is gone, with the failure as History says it', () => {
    const { h, sessionId, launch, record: first } = running();

    h.act({ type: 'mode-switch', sessionId, step: { step: 'failed', to: 'terminal', expectedLaunch: launch, previousRecord: first, error: 'The switch did not start the terminal.', ended: true, providerRecord: record('failed') } });

    expect(h.store.sessions.session(sessionId)).toMatchObject({ state: 'ended', providerRecord: record('failed') });
    expect(h.store.ticketHistory(1)!.events.at(-1)?.fact).toEqual({ type: 'mode-switch-failed', to: 'terminal', message: 'The switch did not start the terminal.' });
  });

  it('rebinds a usage-limit wait to the new launch, so the continue reaches the new process', () => {
    const { h, sessionId, launch, record: first } = running();

    h.act({ type: 'limit-found', sessionId, limit: { kind: 'usage', window: null, resetsAt: h.now + 60_000, exact: true, cli: false, message: null } });
    expect(h.store.sessions.session(sessionId)!.rateLimit?.launchId).toBe(launch);
    h.act({ type: 'mode-switch', sessionId, step: { step: 'done', to: 'terminal', expectedLaunch: launch, previousRecord: first, launchId: 'L2', providerRecord: record('done') } });

    expect(h.store.sessions.session(sessionId)!.rateLimit).toMatchObject({ launchId: 'L2', resetsAt: h.now + 60_000 });
  });

  it("ignores a state, limit or end read from a launch the session no longer runs under, and applies one from its own", () => {
    const { h, sessionId, launch, record: first } = running();

    h.act({ type: 'mode-switch', sessionId, step: { step: 'done', to: 'terminal', expectedLaunch: launch, previousRecord: first, launchId: 'L2', providerRecord: record('done') } });
    h.act({ type: 'state-observed', sessionId, state: 'running', detail: null, launchId: launch });
    h.act({ type: 'session-ended', sessionId, cause: 'Claude exited with code 0.', launchId: launch });
    h.act({ type: 'limit-found', sessionId, limit: { kind: 'usage', window: null, resetsAt: h.now + 60_000, exact: true, cli: false, message: null }, launchId: launch });
    expect(h.store.sessions.session(sessionId)).toMatchObject({ state: 'idle', rateLimit: null });

    h.act({ type: 'state-observed', sessionId, state: 'running', detail: null, launchId: 'L2' });
    expect(h.store.sessions.session(sessionId)!.state).toBe('running');
  });
});
