import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { usedSlots } from '../../../../domain/src/transitions/starts.js';
import { liveSessions } from '../../transitions/startsStore.js';
import { Rig, settings } from './flowRig.js';
import { heldRecord } from '../../../../domain/src/harnesses/test/harnesses.js';
import type { ModelRef } from '@volant/shared/models';

function start(h: Rig, harness: 'claude' | 'codex' = 'codex', model: ModelRef | null = null, prompt?: string) {
  const actions = h.act({ type: 'new-session', repoRoot: 'D:/git/widgets-app', harness, model, ...(prompt === undefined ? {} : { prompt }) });
  expect(actions).toHaveLength(1);
  return actions[0] as Extract<FlowAction, { type: 'start-session' }>;
}

function only(actions: FlowAction[]) {
  const starts = actions.filter((action) => action.type === 'start-session');
  expect(starts).toHaveLength(1);
  return starts[0] as Extract<FlowAction, { type: 'start-session' }>;
}

describe('standalone interactive sessions', () => {
  it('starts empty in its own work item with the chosen harness and model', () => {
    const h = new Rig();
    const action = start(h, 'codex', { id: 'gpt-6.2-sol' });
    const item = h.item(1);

    expect(action).toMatchObject({ harness: 'codex', model: 'gpt-6.2-sol', cwd: 'D:/git/widgets-app', prompt: '' });
    expect(action.contract).not.toContain('- `done`');
    expect(item).toMatchObject({ interactive: true, status: 'running', taskPrompt: null, model: { id: 'gpt-6.2-sol' } });
    expect(h.store.sessions.session(action.sessionId)).toMatchObject({ requested: { id: 'gpt-6.2-sol' }, launched: 'gpt-6.2-sol' });
    expect(h.store.work.ticket(item.ticketId)).toMatchObject({ title: 'New session' });
    expect(h.store.sessions.session(action.sessionId)).toMatchObject({ promptless: true });
  });

  it('starts with a first message as its first turn, titled from the message until the harness names it', () => {
    const h = new Rig();
    const action = start(h, 'codex', null, '  Please find why the inbox badge counts archived threads. Then fix it.\n');
    const item = h.item(1);

    expect(action).toMatchObject({ harness: 'codex', prompt: 'Please find why the inbox badge counts archived threads. Then fix it.' });
    expect(action.contract).not.toContain('- `done`');
    expect(item).toMatchObject({ interactive: true, status: 'running', taskPrompt: 'Please find why the inbox badge counts archived threads. Then fix it.', titleOrigin: 'generated' });
    expect(h.store.work.ticket(item.ticketId)?.title).toBe('find why the inbox badge counts archived threads');
    expect(h.store.sessions.session(action.sessionId)).toMatchObject({ promptless: false });
    // The first send's summary does not replace it; the harness's name does.
    h.act({ type: 'conversation-title', workItemId: 1, text: 'Something else entirely' });
    expect(h.store.work.ticket(item.ticketId)?.title).toBe('find why the inbox badge counts archived threads');
    h.act({ type: 'conversation-title', workItemId: 1, text: 'Inbox badge fix', origin: 'harness-auto' });
    expect(h.store.work.ticket(item.ticketId)?.title).toBe('Inbox badge fix');
  });

  it("keeps the work item's title through a handoff: the new session's automatic title and an earlier session's titles do not replace it", () => {
    const h = new Rig();
    const first = h.started(start(h, 'claude', null, 'Please find why the inbox badge counts archived threads.'));
    const item = h.item(1);
    const title = () => h.store.work.ticket(item.ticketId)?.title;

    h.act({ type: 'conversation-title', workItemId: 1, sessionId: first, text: 'Inbox badge fix', origin: 'harness-auto' });
    expect(title()).toBe('Inbox badge fix');
    // The flow stops the session before the handoff's new one starts.
    h.store.sessions.updateSession(first, { state: 'ended', outcome: 'stopped' });
    h.now += 60_000;

    const next = h.act({ type: 'item-session', workItemId: 1, prompt: 'Read the handoff file', harness: 'codex', carried: { label: 'Claude Code', messages: 2, tokens: 10 } }).find((action) => action.type === 'start-session');
    const second = h.started(next);

    // The handed-off session's harness titles it from the handoff prompt.
    h.act({ type: 'conversation-title', workItemId: 1, sessionId: second, text: 'Continue from handoff file', origin: 'harness-auto' });
    expect(title()).toBe('Inbox badge fix');
    // A name the operator gives in the new session's harness still applies.
    h.act({ type: 'conversation-title', workItemId: 1, sessionId: second, text: 'Badge counts', origin: 'harness-manual' });
    expect(title()).toBe('Badge counts');
    // Reading the ended session again reports its own titles, which no longer name the work item.
    h.act({ type: 'conversation-title', workItemId: 1, sessionId: first, text: 'Inbox badge rename', origin: 'harness-manual' });
    expect(title()).toBe('Badge counts');
  });

  it("lets the harness title a session retried after a failed start, which continues no conversation", () => {
    const h = new Rig();
    const first = start(h, 'claude', null, 'Look around');

    h.act({ type: 'session-start-failed', sessionId: first.sessionId, message: 'Daemon unavailable' });
    h.now += 60_000;
    const second = h.started(only(h.act({ type: 'retry', workItemId: 1 })));

    h.act({ type: 'conversation-title', workItemId: 1, sessionId: second, text: 'Repository tour', origin: 'harness-auto' });
    expect(h.store.work.ticket(h.item(1).ticketId)?.title).toBe('Repository tour');
  });

  it('sends the first message again after a failed start, even one refused after its thread started, and not after a session ran', () => {
    const h = new Rig();
    const first = start(h, 'codex', null, 'Look around');
    h.act({ type: 'session-start-failed', sessionId: first.sessionId, message: 'Daemon unavailable' });
    const second = only(h.act({ type: 'retry', workItemId: 1 }));
    expect(second).toMatchObject({ prompt: 'Look around' });
    // Codex stores the thread before its first turn, which may still be refused.
    h.act({ type: 'session-started', sessionId: second.sessionId, nativeSessionId: 'thread-2', shortId: 'thread-2' });
    h.act({ type: 'session-start-failed', sessionId: second.sessionId, message: 'The first turn was refused.' });
    const third = only(h.act({ type: 'retry', workItemId: 1 }));
    expect(third).toMatchObject({ prompt: 'Look around' });
    expect(h.store.sessions.session(third.sessionId)).toMatchObject({ promptless: false });
    // Once a session ran and ended, Retry opens an empty conversation.
    h.act({ type: 'session-started', sessionId: third.sessionId, nativeSessionId: 'thread-3', shortId: 'thread-3' });
    h.store.sessions.updateSession(third.sessionId, { state: 'ended', outcome: 'stopped' });
    h.store.work.updateWorkItem(1, { status: 'failed' });
    const fourth = only(h.act({ type: 'retry', workItemId: 1 }));
    expect(fourth).toMatchObject({ prompt: '' });
    expect(h.store.sessions.session(fourth.sessionId)).toMatchObject({ promptless: true });
  });

  it('refuses a blank or overlong model before creating an item', () => {
    const h = new Rig();
    expect(h.send({ type: 'new-session', repoRoot: 'D:/git/widgets-app', harness: 'codex', model: { id: ' ' } }).refused).toBe('Choose a model name under 200 characters.');
    expect(h.send({ type: 'adhoc', prompt: 'x', repoRoot: 'D:/git/widgets-app', harness: 'codex', model: { id: 'm'.repeat(201) } }).refused).toBe('Choose a model name under 200 characters.');
    expect(h.send({ type: 'new-session', repoRoot: 'D:/git/widgets-app', harness: 'claude', model: { follow: ' ' } }).refused).toBe('Choose a model name under 200 characters.');
    expect(h.store.work.adhocKeys()).toHaveLength(0);
  });

  it('holds Claude without Code Mode while it is off', () => {
    const h = new Rig();
    expect(h.act({ type: 'new-session', repoRoot: 'D:/git/widgets-app', harness: 'claude' })).toMatchObject([{ type: 'start-session', harnessRecord: heldRecord(false) }]);
  });

  it('stays in progress while idle and after the process ends, releasing its slot', () => {
    const h = new Rig();
    const action = start(h);
    h.act({ type: 'session-started', sessionId: action.sessionId, nativeSessionId: 'thread-1', shortId: 'thread-1' });
    expect(usedSlots(liveSessions(h.store))).toBe(0);
    h.act({ type: 'state-observed', sessionId: action.sessionId, state: 'running', detail: null });
    expect(usedSlots(liveSessions(h.store))).toBe(1);
    h.act({ type: 'state-observed', sessionId: action.sessionId, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('running');
    expect(usedSlots(liveSessions(h.store))).toBe(0);
    h.act({ type: 'roster', sessions: [], checked: [action.sessionId] } as never);
    expect(h.item(1).status).toBe('running');
  });

  it('retries an empty start with its model and reopens after Mark done', () => {
    const h = new Rig();
    const first = start(h, 'codex', { id: 'gpt-6.2-sol' });
    h.act({ type: 'session-start-failed', sessionId: first.sessionId, message: 'Daemon unavailable' });
    expect(h.item(1).status).toBe('failed');
    const second = h.act({ type: 'retry', workItemId: 1 })[0] as Extract<FlowAction, { type: 'start-session' }>;
    expect(second).toMatchObject({ harness: 'codex', model: 'gpt-6.2-sol', prompt: '' });
    h.act({ type: 'mark-done', workItemId: 1 });
    expect(h.item(1).status).toBe('done');
    h.act({ type: 'reopen', workItemId: 1 });
    expect(h.item(1).status).toBe('running');
  });

  it('keeps a task\'s model through its start and Retry', () => {
    const h = new Rig();
    // Queued, it starts at once while a slot is free.
    const first = only(h.act({ type: 'adhoc', prompt: 'Sweep the logs', repoRoot: 'D:/git/widgets-app', start: true, harness: 'codex', model: { id: ' gpt-6.2-sol ' } }));
    expect(h.item(1)).toMatchObject({ interactive: false, model: { id: 'gpt-6.2-sol' }, taskPrompt: 'Sweep the logs' });
    expect(first).toMatchObject({ harness: 'codex', model: 'gpt-6.2-sol', prompt: 'Sweep the logs' });
    expect(first.contract).toContain('\n- `done`, only after your `review` report, when');
    h.act({ type: 'session-start-failed', sessionId: first.sessionId, message: 'Daemon unavailable' });
    expect(only(h.act({ type: 'retry', workItemId: 1 }))).toMatchObject({ model: 'gpt-6.2-sol', prompt: 'Sweep the logs' });
    // Waiting for Start, it keeps the model too, a followed family as followed.
    h.act({ type: 'adhoc', prompt: 'Later', repoRoot: 'D:/git/widgets-app', start: false, model: { follow: ' opus ' } });
    expect(h.item(2)).toMatchObject({ status: 'unstarted', model: { follow: 'opus' } });
  });

  it('deletes its work item while retaining the ticket history', () => {
    const h = new Rig();
    const action = start(h);
    h.act({ type: 'session-started', sessionId: action.sessionId, nativeSessionId: 'thread-1', shortId: 'thread-1' });
    h.act({ type: 'mark-done', workItemId: 1 });
    h.act({ type: 'delete', workItemId: 1 });
    expect(h.store.work.workItem(1)).toBeNull();
    expect(h.store.work.ticket(1)?.source).toBe('adhoc');
  });
});
