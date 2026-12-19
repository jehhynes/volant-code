import { UNREAD_LIMIT } from '@volant/domain/model';
import type { ModelRef } from '@volant/shared/models';
import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { Rig, issue, playbooks, settings } from './flowRig.js';
import { IN_TURN_AGAIN, ITEM_SESSION_STATUS } from '../../../../domain/src/transitions/workItemCommands.js';
import { heldRecord, threadRecord } from '../../../../domain/src/harnesses/test/harnesses.js';
import { legacyPrompt } from '../../test/legacyPrompt.js';

function only<T extends FlowAction['type']>(actions: FlowAction[], type: T): Extract<FlowAction, { type: T }> {
  expect(actions.map((action) => action.type)).toEqual([type]);

  return actions[0] as Extract<FlowAction, { type: T }>;
}

/** The one start among the actions; any other releases an earlier session of the work item, which the new one replaces. */
function startOf(actions: FlowAction[]): Extract<FlowAction, { type: 'start-session' }> {
  expect(actions.filter((action) => action.type !== 'start-session').map((action) => action.type === 'stop-session' && action.reason)).not.toContain(false);

  return only(actions.filter((action) => action.type === 'start-session'), 'start-session');
}

/** A dev:develop work item whose setup made its worktree and whose task session ran a turn and stopped for the operator. */
function developed(h: Rig): { setup: string; task: string } {
  const [triage] = h.poll(issue('15619'));
  const setup = h.started(only(h.triaged(triage, 'dev:develop'), 'start-session'));

  h.report(setup, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
  h.report(setup, { kind: 'done' });

  const task = h.started(startOf(h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null })), 'task1234');

  h.act({ type: 'state-observed', sessionId: task, state: 'idle', detail: null });

  return { setup, task };
}

describe("New session in this work item… in a work item", () => {
  it("starts a new task session in the work item's worktree with the first message as its prompt, keeping its earlier sessions and its own prompt", () => {
    const h = new Rig();
    const { setup, task } = developed(h);
    const before = h.item(1);
    const start = startOf(h.act({ type: 'item-session', workItemId: 1, prompt: '  Why did the build fail?  ' }));

    expect(start).toMatchObject({ workItemId: 1, kind: 'task', harness: 'claude', cwd: 'D:/git/widgets-wt/15619', name: 'volant · dev:develop · github 15619', harnessRecord: heldRecord(false) });
    expect(start.prompt).toContain('Why did the build fail?');
    expect(start.prompt).not.toContain('/plan-feature');
    expect(h.store.sessions.sessionsFor(1).map((one) => one.id)).toEqual([setup, task, start.sessionId]);
    expect(before.status).toBe('blocked');
    expect(h.item(1)).toMatchObject({ status: 'running', playbook: 'dev:develop', taskPrompt: before.taskPrompt, error: null });
    expect(h.store.sessions.session(start.sessionId)).toMatchObject({ kind: 'task', promptless: false, cwd: 'D:/git/widgets-wt/15619' });
  });

  it('refuses a new session, stopping nothing, once settings moved its playbook to another project', () => {
    const h = new Rig();
    const { task } = developed(h);

    h.playbooks.set('dev:develop', { ...h.playbooks.get('dev:develop')!, project: 'q' });
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Again' }).refused).toBe('Playbook dev:develop has moved to another project. Move it back in Settings to start a session in this work item.');
    expect(h.store.sessions.sessionsFor(1).at(-1)!.id).toBe(task);
    expect(h.item(1).status).toBe('blocked');
  });

  it("starts in the harness of the work item's latest session unless another is chosen, and a Codex start in the sessions' own options", () => {
    const h = new Rig({ settings: settings({ harness: 'codex' }) });

    only(h.act({ type: 'new-session', repoRoot: 'D:/scratch', harness: 'codex', prompt: 'Hello' }), 'start-session');
    h.store.sessions.updateSession('s1', { state: 'idle' });

    // The earlier Codex thread leaves its subscription, as before any new session of a work item; it stays listed, read-only.
    const [stop, same] = h.act({ type: 'item-session', workItemId: 1, prompt: 'Start over' }) as [Extract<FlowAction, { type: 'stop-session' }>, Extract<FlowAction, { type: 'start-session' }>];

    expect(stop).toMatchObject({ type: 'stop-session', sessionId: 's1', harness: 'codex' });

    expect(same).toMatchObject({ harness: 'codex', harnessRecord: threadRecord(null), cwd: 'D:/scratch', name: '' });
    expect(same.prompt).toContain('Start over');
    h.store.sessions.updateSession(same.sessionId, { state: 'idle' });

    const other = h.act({ type: 'item-session', workItemId: 1, prompt: 'Now in Claude', harness: 'claude' }).find((action) => action.type === 'start-session') as Extract<FlowAction, { type: 'start-session' }>;

    expect(other).toMatchObject({ harness: 'claude', harnessRecord: heldRecord(false), cwd: 'D:/scratch' });
    expect(h.store.sessions.sessionsFor(1).map((one) => one.harness)).toEqual(['codex', 'codex', 'claude']);
    // The conversation stays a session work item, offered review and done as its first session.
    expect(h.store.sessions.session(other.sessionId)!.reports).toEqual(expect.arrayContaining(['done', 'review']));
  });

  it("starts in the chosen model; with Default, in the playbook's model only in the playbook's harness, else in the harness's setting", () => {
    const h = new Rig({ settings: settings({ harnesses: { claude: { model: 'claude-set' }, codex: { model: 'gpt-set' } } }) });
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');

    const first = startOf(h.act({ type: 'start', workItemId: 1 }));
    const model = (event: { harness?: string; model?: ModelRef }) => {
      h.store.sessions.updateSession(h.store.sessions.sessionsFor(1).at(-1)!.id, { state: 'idle' });

      return startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Again', ...event })).model;
    };

    expect(first.model).toBe('opus');
    expect(model({ harness: 'claude', model: { id: ' claude-picked ' } })).toBe('claude-picked');
    expect(model({ harness: 'codex', model: { id: 'gpt-picked' } })).toBe('gpt-picked');
    // A followed family starts in its newest listed model.
    h.modelLists.set('codex', { from: 'listed', at: 0, providers: [], models: ['gpt-9', 'gpt-8'].map((id) => ({ harness: 'codex', id, label: id, family: 'gpt', coding: true, efforts: [], speeds: [], isDefault: false, from: 'listed' as const, hidden: false, via: 'sign-in' as const })) });
    expect(model({ harness: 'codex', model: { follow: 'gpt' } })).toBe('gpt-9');
    expect(h.store.sessions.sessionsFor(1).at(-1)).toMatchObject({ requested: { follow: 'gpt' }, launched: 'gpt-9' });
    // Default: the playbook's model was chosen for Claude, so a Codex session takes Codex's own.
    expect(model({ harness: 'codex' })).toBe('gpt-set');
    expect(model({ harness: 'claude' })).toBe('opus');
  });

  it("with Default, takes the work item's own model only in the harness it was chosen for", () => {
    const h = new Rig({ settings: settings({ harnesses: { claude: { model: 'claude-set' } } }) });

    expect(only(h.act({ type: 'new-session', repoRoot: 'D:/scratch', harness: 'codex', model: { id: 'gpt-picked' }, prompt: 'Hello' }), 'start-session').model).toBe('gpt-picked');
    h.store.sessions.updateSession('s1', { state: 'idle' });
    expect(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'In Claude', harness: 'claude' })).model).toBe('claude-set');
    h.store.sessions.updateSession('s2', { state: 'idle' });
    expect(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'In Codex', harness: 'codex' })).model).toBe('gpt-picked');
  });

  it("starts in the chosen effort and speed, which a standalone session's work item keeps for its first start", () => {
    const h = new Rig({ settings: settings({}) });

    h.modelLists.set('codex', { from: 'listed', at: 0, providers: [], models: [{ harness: 'codex', id: 'gpt-picked', label: 'GPT', coding: true, efforts: ['low', 'high'], speeds: ['standard', 'fast'], isDefault: false, from: 'listed', hidden: false, via: 'sign-in' }] });
    expect(only(h.act({ type: 'new-session', repoRoot: 'D:/scratch', harness: 'codex', model: { id: 'gpt-picked' }, effort: 'low', speed: 'fast', prompt: 'Hello' }), 'start-session')).toMatchObject({ model: 'gpt-picked', effort: 'low', speed: 'fast' });
    h.store.sessions.updateSession('s1', { state: 'idle' });
    expect(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Again', harness: 'codex', model: { id: 'gpt-picked' }, effort: 'high' }))).toMatchObject({ model: 'gpt-picked', effort: 'high' });
  });

  it("stops the work item's session in a turn with Stop first, and starts the new session when sent again once that one ended", () => {
    const h = new Rig();
    const { task } = developed(h);

    h.act({ type: 'state-observed', sessionId: task, state: 'running', detail: null });

    const asked = h.send({ type: 'item-session', workItemId: 1, prompt: 'Read the docs' });

    expect(asked).toMatchObject({ refused: null, made: { workItemId: 1, stopping: [task] } });
    expect(asked.actions).toEqual([expect.objectContaining({ type: 'stop-session', sessionId: task, reason: 'operator' })]);
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(2);

    // Sent again while the stop runs, it starts nothing.
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Read the docs', afterStop: true })).toEqual({ actions: [], refused: IN_TURN_AGAIN });

    h.act({ type: 'stop-succeeded', sessionId: task, reason: 'operator', shortId: 'task1234' });
    expect(h.store.sessions.session(task)!.state).toBe('ended');

    const start = only(h.act({ type: 'item-session', workItemId: 1, prompt: 'Read the docs', afterStop: true }), 'start-session');

    expect(start).toMatchObject({ kind: 'task', cwd: 'D:/git/widgets-wt/15619' });
    expect(start.prompt).toContain('Read the docs');
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });
  });

  it('checks its other refusals before it stops a session in a turn, and then stops nothing', () => {
    const off = new Rig({ settings: settings({}) });
    const { task: running } = developed(off);

    off.act({ type: 'state-observed', sessionId: running, state: 'running', detail: null });
    expect(off.send({ type: 'item-session', workItemId: 1, prompt: 'Hi', harness: 'other' })).toEqual({ actions: [], refused: 'Choose Claude or Codex.' });
    expect(off.store.sessions.session(running)!.state).toBe('running');
  });

  it('refuses a new session with no model to launch before it stops a session in a turn', () => {
    const h = new Rig();
    const { task: running } = developed(h);

    h.act({ type: 'state-observed', sessionId: running, state: 'running', detail: null });
    h.modelLists.set('claude', { from: 'catalog', at: 0, providers: [], models: [] });
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Hi', model: { follow: 'mythos' } })).toEqual({ actions: [], refused: 'No listed model is the newest mythos. Choose another model, then Retry.' });
    expect(h.store.sessions.session(running)!.state).toBe('running');
  });

  it("leaves the work item to the current session when a replaced one's start result or usage limit arrives late", () => {
    const h = new Rig();
    const { task } = developed(h);
    const current = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Again' })), 'again123');

    expect(h.store.sessions.sessionsFor(1).at(-1)!.id).toBe(current);

    // A start result of the replaced session that arrives late, as after a server restart during its start.
    h.store.sessions.updateSession(task, { state: 'starting' });
    h.act({ type: 'session-start-unconfirmed', sessionId: task, message: 'The start was not confirmed.' });
    expect(h.item(1).error).toBeNull();

    // A turn of the replaced session, typed in its terminal, ends at a limit: nothing continues it, so it holds no limit.
    h.act({ type: 'session-started', sessionId: task, nativeSessionId: h.store.sessions.session(task)!.nativeSessionId, shortId: 'task1234' });
    h.act({ type: 'state-observed', sessionId: task, state: 'failed', detail: 'rate_limit', limit: UNREAD_LIMIT });
    expect(h.store.sessions.session(task)!.rateLimit ?? null).toBeNull();
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });
  });

  it('starts a work item not started at once, where Start would queue it behind a full slot, and leaves its playbook prompt unrun', () => {
    const h = new Rig({ settings: settings({ sessions: { concurrency: 1 } }) });
    const [busy] = h.poll(issue('1'));

    h.started(only(h.triaged(busy, 'support:defect'), 'start-session'));

    const [waiting] = h.poll(issue('2'));

    expect(h.triaged(waiting, 'dev:question')).toEqual([]);
    expect(h.item(2).status).toBe('unstarted');

    const start = only(h.act({ type: 'item-session', workItemId: 2, prompt: 'Look at the logs first' }), 'start-session');

    expect(start).toMatchObject({ workItemId: 2, kind: 'task', cwd: 'D:/git/widgets' });
    expect(start.prompt).toContain('Look at the logs first');
    expect(start.prompt).not.toContain('Answer Issue 2.');
    expect(h.item(2)).toMatchObject({ status: 'running', playbook: 'dev:question', queuedAt: null });
    expect(h.store.sessions.sessionsFor(2).map((one) => one.id)).toEqual([start.sessionId]);

    // Start on another work item not started waits for the slot.
    const [third] = h.poll(issue('3'));

    h.triaged(third, 'dev:question');
    expect(h.act({ type: 'start', workItemId: 3 })).toEqual([]);
    expect(h.item(3).status).toBe('queued');
  });

  it('refuses a work item not started whose playbook needs a worktree, which Start sets up', () => {
    const develop = { description: 'Plan and build the change', requiresWorktree: true, reports: ['done', 'worktree'], template: '/plan-feature {{ticket.sourceKey}}' };
    const h = new Rig({ playbooks: playbooks(undefined, { 'dev:develop': develop }) });
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:develop');
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Hi' })).toEqual({ actions: [], refused: 'This playbook requires a worktree. Start the work item to set one up.' });
    expect(h.item(1).status).toBe('unstarted');
  });

  it('returns a done work item to In progress with the new session, whose turn then settles it as any task session', () => {
    const h = new Rig();

    developed(h);
    h.act({ type: 'mark-done', workItemId: 1 });
    expect(h.item(1)).toMatchObject({ status: 'done', doneReason: 'operator' });

    const start = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'One more thing' })), 'again123');

    expect(h.item(1)).toMatchObject({ status: 'running', doneAt: null, doneReason: null, arrivedAt: null, error: null, warning: null });
    expect(h.store.sessions.sessionsFor(1).at(-1)!.id).toBe(start);

    // dev:develop offers done, so a turn that ends without it blocks the work item.
    h.act({ type: 'state-observed', sessionId: start, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('blocked');
  });

  it('holds the approval a done work item kept during the new run, so a run that ends without a report returns to it', () => {
    const h = new Rig();
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');

    const first = h.started(startOf(h.act({ type: 'start', workItemId: 1 })));

    h.report(first, { kind: 'review', prompt: '/publish 7', summary: 'Post the answer', report: null });
    h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('in-review');
    h.act({ type: 'mark-done', workItemId: 1 });

    const again = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Shorten it' })), 'again123');

    expect(h.item(1).status).toBe('running');
    expect(h.approval(1)).toMatchObject({ state: 'pending', summary: 'Post the answer' });

    h.act({ type: 'state-observed', sessionId: again, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('in-review');
  });

  /** A dev:question work item whose session reported an approval and ended its turn, so it awaits approval. */
  function awaiting(h: Rig): string {
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');

    const first = h.started(startOf(h.act({ type: 'start', workItemId: 1 })));

    h.report(first, { kind: 'review', prompt: '/publish 7', summary: 'Post the answer', report: null });
    h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('in-review');

    return first;
  }

  it('starts while the work item awaits approval, holding the approval until a new report replaces it or the turn ends without one', () => {
    const h = new Rig();

    awaiting(h);

    const again = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Shorten it' })), 'again123');

    expect(h.item(1).status).toBe('running');
    expect(h.approval(1)).toMatchObject({ state: 'pending', summary: 'Post the answer' });

    h.act({ type: 'state-observed', sessionId: again, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('in-review');
    expect(h.approval(1)).toMatchObject({ summary: 'Post the answer' });

    const third = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Shorter still' })), 'third123');

    h.report(third, { kind: 'review', prompt: '/publish 7', summary: 'Post the short answer', report: null });
    h.act({ type: 'state-observed', sessionId: third, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('in-review');
    expect(h.approval(1)).toMatchObject({ summary: 'Post the short answer' });
  });

  it('stops a run that holds the approval, and starts once it ended, holding the approval the stop returned to', () => {
    const h = new Rig();
    const first = awaiting(h);

    h.act({ type: 'state-observed', sessionId: first, state: 'running', detail: null });
    expect(h.item(1).status).toBe('running');
    expect(h.approval(1)).toMatchObject({ state: 'pending' });

    const asked = h.send({ type: 'item-session', workItemId: 1, prompt: 'Shorten it' });

    expect(asked).toMatchObject({ refused: null, made: { workItemId: 1, stopping: [first] } });
    expect(asked.actions).toEqual([expect.objectContaining({ type: 'stop-session', sessionId: first, reason: 'operator' })]);

    h.act({ type: 'stop-succeeded', sessionId: first, reason: 'operator', shortId: h.store.sessions.session(first)!.shortId });
    expect(h.item(1).status).toBe('in-review');

    h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Shorten it', afterStop: true })), 'again123');
    expect(h.item(1).status).toBe('running');
    expect(h.approval(1)).toMatchObject({ state: 'pending', summary: 'Post the answer' });
  });

  it('returns the work item to the approval it awaited when the new session\'s start fails', () => {
    const h = new Rig();

    awaiting(h);

    const start = startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Shorten it' }));

    h.act({ type: 'session-start-failed', sessionId: start.sessionId, message: 'claude exited with code 1' });
    expect(h.item(1)).toMatchObject({ status: 'in-review', error: 'claude exited with code 1' });
    expect(h.approval(1)).toMatchObject({ summary: 'Post the answer' });
  });

  it('keeps the work item awaiting its approval when the new session fails before it starts, as with a playbook no longer loaded', () => {
    const h = new Rig();

    awaiting(h);
    h.playbooks.delete('dev:question');

    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Shorten it' })).toMatchObject({ actions: [], refused: null });
    expect(h.item(1)).toMatchObject({ status: 'in-review', error: 'Playbook dev:question is not loaded.' });
    expect(h.approval(1)).toMatchObject({ summary: 'Post the answer', approved: false });
  });

  it('refuses an empty message, a queued work item and Claude without hooks, starting nothing', () => {
    const h = new Rig({ settings: settings({ sessions: { concurrency: 1 } }) });

    developed(h);
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: '   ' })).toEqual({ actions: [], refused: 'Write the first message of the new conversation.' });
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(2);

    legacyPrompt(h.store.work, { prompt: 'First', repoRoot: 'D:/scratch' }, h.now);
    legacyPrompt(h.store.work, { prompt: 'Second', repoRoot: 'D:/scratch' }, h.now);
    only(h.act({ type: 'start', workItemId: 2 }), 'start-session');
    h.act({ type: 'start', workItemId: 3 });
    expect(h.item(3).status).toBe('queued');
    expect(h.send({ type: 'item-session', workItemId: 3, prompt: 'Hi' })).toEqual({ actions: [], refused: ITEM_SESSION_STATUS });
    expect(h.item(3).status).toBe('queued');

    const off = new Rig({ settings: settings({ harness: 'codex' }) });

    only(off.act({ type: 'new-session', repoRoot: 'D:/scratch', harness: 'codex' }), 'start-session');
    off.store.sessions.updateSession('s1', { state: 'idle' });
    expect(off.send({ type: 'item-session', workItemId: 1, prompt: 'Hi', harness: 'other' }).refused).toBe('Choose Claude or Codex.');
    expect(off.store.sessions.sessionsFor(1)).toHaveLength(1);
  });
});
