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

describe('standalone sessions', () => {
  it('starts empty in its own work item with the chosen harness and model', () => {
    const h = new Rig();
    const action = start(h, 'codex', { id: 'gpt-6.2-sol' });
    const item = h.item(1);

    expect(action).toMatchObject({ harness: 'codex', model: 'gpt-6.2-sol', cwd: 'D:/git/widgets-app', prompt: '' });
    expect(action.contract).toContain('\n- `done`, only after your `review` report, when');
    expect(action.contract).toContain('\n- `title <title>`, at the start of your first turn');
    expect(h.store.sessions.session(action.sessionId)?.reports).toContain('title');
    expect(item).toMatchObject({ playbook: null, status: 'running', taskPrompt: null, model: { id: 'gpt-6.2-sol' } });
    expect(h.store.sessions.session(action.sessionId)).toMatchObject({ requested: { id: 'gpt-6.2-sol' }, launched: 'gpt-6.2-sol' });
    expect(h.store.work.ticket(item.ticketId)).toMatchObject({ title: 'New session' });
    expect(h.store.sessions.session(action.sessionId)).toMatchObject({ promptless: true });
  });

  it('starts with a first message as its first turn, titled from the message until the harness names it', () => {
    const h = new Rig();
    const action = start(h, 'codex', null, '  Please find why the inbox badge counts archived threads. Then fix it.\n');
    const item = h.item(1);

    expect(action).toMatchObject({ harness: 'codex', prompt: 'Please find why the inbox badge counts archived threads. Then fix it.' });
    expect(action.contract).toContain('\n- `done`, only after your `review` report, when');
    expect(item).toMatchObject({ playbook: null, status: 'running', taskPrompt: 'Please find why the inbox badge counts archived threads. Then fix it.', titleOrigin: 'generated' });
    expect(h.store.work.ticket(item.ticketId)?.title).toBe('find why the inbox badge counts archived threads');
    expect(h.store.sessions.session(action.sessionId)).toMatchObject({ promptless: false });
    // The first send's summary does not replace it; the session's title report does.
    h.act({ type: 'conversation-title', workItemId: 1, text: 'Something else entirely' });
    expect(h.store.work.ticket(item.ticketId)?.title).toBe('find why the inbox badge counts archived threads');
    h.act({ type: 'report', sessionId: action.sessionId, report: { kind: 'title', title: '  Inbox   badge fix ' } });
    expect([h.store.work.ticket(item.ticketId)?.title, h.store.sessions.session(action.sessionId)?.title]).toEqual(['Inbox badge fix', 'Inbox badge fix']);
    expect(h.store.ticketHistory(item.ticketId)!.events.at(-1)).toMatchObject({ type: 'report', refused: null, fact: { type: 'report', report: { kind: 'title', title: '  Inbox   badge fix ' } } });
  });

  it("follows its first task session's name through a handoff, and a later session names only itself", () => {
    const h = new Rig();
    const first = h.started(start(h, 'claude', null, 'Please find why the inbox badge counts archived threads.'));
    const item = () => h.item(1);
    const title = () => h.store.work.ticket(item().ticketId)?.title;

    // The first title report names it, and one after the operator redirects the work names it again.
    h.act({ type: 'report', sessionId: first, report: { kind: 'title', title: 'Inbox badge counts archived threads' } });
    expect([title(), item().titleOrigin, item().lastHarnessName]).toEqual(['Inbox badge counts archived threads', 'reply', null]);
    h.act({ type: 'report', sessionId: first, report: { kind: 'title', title: 'Unread counts across folders' } });
    expect(title()).toBe('Unread counts across folders');
    // The flow stops the session before the handoff's new one starts.
    h.store.sessions.updateSession(first, { state: 'ended', outcome: 'stopped' });
    h.now += 60_000;

    const next = h.act({ type: 'item-session', workItemId: 1, prompt: 'Read the handoff file', harness: 'codex', carried: { label: 'Claude Code', messages: 2, tokens: 10 } }).find((action) => action.type === 'start-session');
    const second = h.started(next);

    // The later session, such as one that ships the work, names only itself, by its title report or a name given in its harness.
    h.act({ type: 'report', sessionId: second, report: { kind: 'title', title: 'Ship the unread counts fix' } });
    expect([h.store.sessions.session(second)?.title, h.store.sessions.session(first)?.title]).toEqual(['Ship the unread counts fix', 'Unread counts across folders']);
    h.act({ type: 'conversation-title', workItemId: 1, sessionId: second, text: 'Badge counts', origin: 'harness-manual' });
    expect(title()).toBe('Unread counts across folders');
    // A name given in the first session's harness still names it, and its later title reports do not replace that name.
    h.act({ type: 'conversation-title', workItemId: 1, sessionId: first, text: 'Inbox badge rename', origin: 'harness-manual' });
    expect([title(), item().lastHarnessName]).toEqual(['Inbox badge rename', 'Inbox badge rename']);
    h.act({ type: 'report', sessionId: first, report: { kind: 'title', title: 'Something else' } });
    expect(title()).toBe('Inbox badge rename');
  });

  it('keeps a name that reads "New session" when a later message arrives, and titles from the first message only while it has no name', () => {
    const h = new Rig();
    const first = h.started(start(h, 'claude', null));
    const title = () => h.store.work.ticket(h.item(1).ticketId)?.title;

    h.act({ type: 'report', sessionId: first, report: { kind: 'title', title: 'New session' } });
    h.act({ type: 'conversation-title', workItemId: 1, text: 'Please fix the plug icon. It shows twice.' });
    expect([title(), h.item(1).titleOrigin]).toEqual(['New session', 'reply']);
  });

  it('takes the title of the session that follows one which failed mid-turn unnamed, and lets only the first session rename it', () => {
    const h = new Rig();
    const first = h.started(start(h, 'claude', null));
    const title = () => h.store.work.ticket(h.item(1).ticketId)?.title;

    h.store.conversations.addReply({ id: 'r1', sessionId: first, workItemId: 1, at: h.now, kind: 'reply', answers: null, opening: 'Hi.', primaryResponse: 'Hi.', source: 'transcript', withdrawn: false, transcriptUuid: 'u1' });
    h.store.sessions.updateSession(first, { state: 'ended', outcome: 'failed', outcomeDetail: 'Claude exited with code 1' });
    h.now += 60_000;
    const second = h.started(h.act({ type: 'item-session', workItemId: 1, prompt: 'Carry on', harness: 'codex' }).find((action) => action.type === 'start-session'));

    h.act({ type: 'conversation-title', workItemId: 1, sessionId: second, text: 'Please carry on with the badge.' });
    expect([title(), h.item(1).titleOrigin]).toEqual(['carry on with the badge', 'generated']);
    h.act({ type: 'report', sessionId: second, report: { kind: 'title', title: 'Fix the badge' } });
    expect([title(), h.item(1).titleOrigin]).toEqual(['Fix the badge', 'reply']);
    h.act({ type: 'report', sessionId: second, report: { kind: 'title', title: 'Ship the badge fix' } });
    expect(title()).toBe('Fix the badge');
    h.act({ type: 'report', sessionId: first, report: { kind: 'title', title: 'Inbox badge counts' } });
    expect(title()).toBe('Inbox badge counts');
  });

  it('takes its first name from its current session, also an earlier one picked again, and keeps a name given in its harness over the first session\'s title report', () => {
    const h = new Rig();
    const next = () => {
      h.now += 60_000;
      return h.started(only(h.act({ type: 'item-session', workItemId: 1, prompt: 'Carry on', harness: 'claude' })));
    };
    const end = (id: string) => h.store.sessions.updateSession(id, { state: 'ended', outcome: 'stopped' });
    const title = () => h.store.work.ticket(h.item(1).ticketId)?.title;
    const first = h.started(start(h, 'claude', null, 'Look around'));

    end(first);
    const second = next();
    end(second);
    const third = next();

    h.act({ type: 'conversation-title', workItemId: 1, sessionId: second, text: 'Tour', origin: 'harness-manual' });
    expect(title()).toBe('Look around');
    end(third);
    h.now += 60_000;
    h.act({ type: 'pick-session', workItemId: 1, sessionId: second });
    h.act({ type: 'conversation-title', workItemId: 1, sessionId: third, text: 'Other tour', origin: 'harness-manual' });
    expect(title()).toBe('Look around');
    h.act({ type: 'conversation-title', workItemId: 1, sessionId: second, text: 'Repository tour', origin: 'harness-manual' });
    expect(title()).toBe('Repository tour');

    h.act({ type: 'report', sessionId: first, report: { kind: 'title', title: 'Widgets overview' } });
    expect(title()).toBe('Repository tour');
    h.act({ type: 'conversation-title', workItemId: 1, sessionId: first, text: 'Widgets overview', origin: 'harness-manual' });
    expect(title()).toBe('Widgets overview');
  });

  it('names a session work item after a session retried after a failed start, which ran, and never after the failed one', () => {
    const h = new Rig();
    const first = start(h, 'claude', null, 'Look around');

    // A warning Codex gave before the start failed is Volant Code's note, not a reply, so the failed session never ran.
    h.store.conversations.addReply({ id: 'n1', sessionId: first.sessionId, workItemId: 1, at: h.now, kind: 'note', answers: null, opening: 'Codex warns: slow disk', primaryResponse: null, source: 'transcript', withdrawn: false, transcriptUuid: null });
    h.act({ type: 'session-start-failed', sessionId: first.sessionId, message: 'Daemon unavailable' });
    h.now += 60_000;
    const second = h.started(only(h.act({ type: 'retry', workItemId: 1 })));

    expect(h.report(first.sessionId, { kind: 'title', title: 'Failed start' }).refused).toBe('The session failed to start; retry the work item before reporting.');
    expect(h.store.work.ticket(h.item(1).ticketId)?.title).not.toBe('Failed start');
    h.act({ type: 'report', sessionId: second, report: { kind: 'title', title: 'Repository tour' } });
    expect(h.store.work.ticket(h.item(1).ticketId)?.title).toBe('Repository tour');
  });

  it("lets the harness title a session retried after a failed start, which continues no conversation", () => {
    const h = new Rig();
    const first = start(h, 'claude', null, 'Look around');

    h.act({ type: 'session-start-failed', sessionId: first.sessionId, message: 'Daemon unavailable' });
    h.now += 60_000;
    const second = h.started(only(h.act({ type: 'retry', workItemId: 1 })));

    h.act({ type: 'report', sessionId: second, report: { kind: 'title', title: 'Repository tour' } });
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
    expect(h.send({ type: 'new-session', prompt: 'x', repoRoot: 'D:/git/widgets-app', harness: 'codex', model: { id: 'm'.repeat(201) } }).refused).toBe('Choose a model name under 200 characters.');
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
    const first = only(h.act({ type: 'new-session', prompt: 'Sweep the logs', repoRoot: 'D:/git/widgets-app', harness: 'codex', model: { id: ' gpt-6.2-sol ' } }));
    expect(h.item(1)).toMatchObject({ model: { id: 'gpt-6.2-sol' }, taskPrompt: 'Sweep the logs' });
    expect(first).toMatchObject({ harness: 'codex', model: 'gpt-6.2-sol', prompt: 'Sweep the logs' });
    expect(first.contract).toContain('\n- `done`, only after your `review` report, when');
    h.act({ type: 'session-start-failed', sessionId: first.sessionId, message: 'Daemon unavailable' });
    expect(only(h.act({ type: 'retry', workItemId: 1 }))).toMatchObject({ model: 'gpt-6.2-sol', prompt: 'Sweep the logs' });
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
