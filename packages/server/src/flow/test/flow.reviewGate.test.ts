import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { REVIEW_FIRST } from '../../../../domain/src/transitions/approval.js';
import { Rig, issue, playbooks } from './flowRig.js';

type Start = Extract<FlowAction, { type: 'start-session' }>;

const CLOSED = '\n- `done`, only after your `review` report, when';
const OPEN = '\n- `done`, when';

/** The one start among the actions; any other releases an earlier session of the work item. */
function startOf(actions: FlowAction[]): Start {
  const starts = actions.filter((action): action is Start => action.type === 'start-session');

  expect(starts).toHaveLength(1);
  return starts[0]!;
}

/**
 * A rig whose `dev:gated` playbook asks for a review before done, whose `dev:gated-follow-up` one also runs an approved prompt in a new
 * session, and whose `dev:setup-gated` one also sets up a worktree first.
 */
function gatedRig(): Rig {
  return new Rig({
    playbooks: playbooks(undefined, {
      'dev:gated': { description: 'Review first', reports: ['done', 'review'], reviewBeforeDone: true, template: 'Fix {{ticket.sourceKey}}.' },
      'dev:gated-follow-up': { description: 'Review first, then publish in a new session', reports: ['done', 'review'], reviewBeforeDone: true, approveInNewSession: true, template: 'Fix {{ticket.sourceKey}}.' },
      'dev:setup-gated': { description: 'Set up, then review first', requiresWorktree: true, reports: ['done', 'review', 'worktree'], reviewBeforeDone: true, template: 'Fix {{ticket.sourceKey}}.' },
    }),
  });
}

/** A started task session of a work item on `playbook`, from a GitHub ticket, by Start or, on an auto-start playbook, by triage. */
function started(h: Rig, playbook: string): { session: string; start: Start } {
  const [triage] = h.poll(issue('1'));
  const triaged = h.triaged(triage, playbook);
  const start = startOf(triaged.length > 0 ? triaged : h.act({ type: 'start', workItemId: 1 }));

  return { session: h.started(start), start };
}

/** A started ad-hoc task: no playbook, so the review gate applies. */
function adhoc(h: Rig): { session: string; start: Start } {
  const start = startOf(h.act({ type: 'new-session', prompt: 'Fix the build', repoRoot: 'D:/scratch' }));

  return { session: h.started(start), start };
}

/** What a refused done report must leave unwritten: the session's outcome and done check, and the work item's status. */
function unchanged(h: Rig, session: string, status: string): void {
  expect(h.store.sessions.session(session)).toMatchObject({ outcome: null });
  expect(h.store.sessions.doneCheck(session)).toBeNull();
  expect(h.status(1)).toBe(status);
}

/** An ad-hoc task that reported review without a prompt, was answered in the session and reported done: a settled review. */
function settled(h: Rig): string {
  const { session } = adhoc(h);

  h.report(session, { kind: 'review', summary: 'Fixed', prompt: null, report: null });
  h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
  h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
  expect(h.report(session, { kind: 'done' }).refused).toBeNull();
  h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
  expect(h.status(1)).toBe('done');
  expect(h.approval(1)).toMatchObject({ state: 'none' });

  return session;
}

/** An ad-hoc task whose review waited when the operator marked it done, which keeps it for Reopen. */
function kept(h: Rig): string {
  const { session } = adhoc(h);

  h.report(session, { kind: 'review', summary: 'Fixed', prompt: null, report: null });
  h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
  h.act({ type: 'mark-done', workItemId: 1 });
  expect(h.approval(1)).toMatchObject({ state: 'kept' });

  return session;
}

describe('the review gate', () => {
  it("refuses done before a review where the playbook asks for one, writing no outcome or done check, and takes it after the operator's reply", () => {
    const h = gatedRig();
    const { session, start } = started(h, 'dev:gated');

    expect(start.contract).toContain(CLOSED);
    // A playbook's work item is titled by its ticket, so its session is not asked to name itself.
    expect(start.contract).not.toContain('`title <title>`');
    expect(h.report(session, { kind: 'title', title: 'Renamed' }).refused).toBe("This session's report contract does not offer the title report.");
    expect(h.report(session, { kind: 'done' }).refused).toBe(REVIEW_FIRST);
    unchanged(h, session, 'running');

    h.report(session, { kind: 'review', summary: 'Fixed', prompt: null, report: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.status(1)).toBe('in-review');
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.report(session, { kind: 'done' }).refused).toBeNull();
    expect(h.item(1)).toMatchObject({ status: 'done', doneReason: 'session' });
  });

  it('takes done at once on a playbook without reviewBeforeDone, and from the setup session of one with it', () => {
    const h = gatedRig();
    const { session, start } = started(h, 'support:defect');

    expect(start.contract).toContain(OPEN);
    expect(h.report(session, { kind: 'done' }).refused).toBeNull();
    expect(h.status(1)).toBe('done');

    const g = gatedRig();
    const [triage] = g.poll(issue('2'));

    g.triaged(triage, 'dev:setup-gated');

    const setup = startOf(g.act({ type: 'start', workItemId: 1 }));

    expect(setup).toMatchObject({ kind: 'setup' });
    expect(setup.contract).toContain(OPEN);
    g.started(setup);
    g.report(setup.sessionId, { kind: 'worktree', path: 'D:/git/widgets-wt/2', branch: '2-fix' });
    expect(g.report(setup.sessionId, { kind: 'done' }).refused).toBeNull();

    const task = startOf(g.act({ type: 'state-observed', sessionId: setup.sessionId, state: 'idle', detail: null }));

    expect(task).toMatchObject({ kind: 'task' });
    expect(task.contract).toContain(CLOSED);
    expect(g.report(g.started(task, 'task1234'), { kind: 'done' }).refused).toBe(REVIEW_FIRST);
  });

  it('gates the session of a source ticket whose triage failed, which has no playbook', () => {
    const h = gatedRig();
    const [triage] = h.poll(issue('1'));

    if (triage?.type !== 'triage') throw new Error('Expected a triage action.');
    h.act({ type: 'triage-failed', triageId: triage.triageId, error: 'Timed out.', context: null });
    expect(h.item(1)).toMatchObject({ status: 'failed', playbook: null });

    const start = startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Fix it anyway' }));
    const session = h.started(start);

    expect(start.contract).toContain(CLOSED);
    expect(h.report(session, { kind: 'done' }).refused).toBe(REVIEW_FIRST);
    unchanged(h, session, 'running');
    h.report(session, { kind: 'review', summary: 'Fixed', prompt: null, report: null });
    expect(h.report(session, { kind: 'done' }).refused).toBeNull();
  });

  it('refuses done for an active child first, then for the closed gate', () => {
    const h = gatedRig();
    const { session } = started(h, 'dev:gated');
    const child = h.started(h.send({ type: 'child-start', sessionId: session, prompt: 'Review.', harness: 'codex', label: 'Codex' }).actions[0], 'c1short');

    expect(h.report(session, { kind: 'done' }).refused).toBe(`Stop ${child} or let it finish first.`);
    h.act({ type: 'state-observed', sessionId: child, state: 'idle', detail: null });
    expect(h.report(session, { kind: 'done' }).refused).toBe(REVIEW_FIRST);
    unchanged(h, session, 'running');
  });

  it('stays open after Approve sends the prompt to the session that reported the review, so its done follows', () => {
    const h = new Rig();
    const { session } = adhoc(h);

    h.report(session, { kind: 'review', summary: 'Ready to publish', prompt: '/publish', report: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.act({ type: 'approve', workItemId: 1 })).toEqual([{ type: 'send-prompt', workItemId: 1, sessionId: session, messageId: expect.stringMatching(/^m-approve-1-/) }]);
    expect(h.approval(1)).toMatchObject({ approved: false, sessionId: session });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.status(1)).toBe('running');
    expect(h.report(session, { kind: 'done' }).refused).toBeNull();
    expect(h.status(1)).toBe('done');
  });

  it('opens for an approved follow-up, closes again on Reopen, and lets the resumed follow-up report review before done', () => {
    const h = gatedRig();
    const { session, start } = started(h, 'dev:gated-follow-up');

    expect(start.contract).toContain(CLOSED);
    h.report(session, { kind: 'review', summary: 'Ready to publish', prompt: '/publish', report: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

    const approved = startOf(h.act({ type: 'approve', workItemId: 1 }));
    const followUp = h.started(approved, 'follow12');

    expect(approved).toMatchObject({ prompt: '/publish' });
    expect(approved.contract).toContain(OPEN);
    expect(h.store.sessions.session(followUp)!.reports).not.toContain('review');
    expect(h.report(followUp, { kind: 'done' }).refused).toBeNull();
    h.act({ type: 'state-observed', sessionId: followUp, state: 'idle', detail: null });
    expect(h.status(1)).toBe('done');

    // A playbook work item whose session's turn ended reopens finished.
    h.act({ type: 'reopen', workItemId: 1 });
    expect(h.status(1)).toBe('finished');
    expect(h.approval(1)).toBeNull();
    expect(h.store.sessions.session(followUp)!.reports).toEqual(['stage', 'worktree', 'done', 'link', 'review']);

    // The operator's reply resumes the follow-up, whose contract now offers review.
    h.act({ type: 'state-observed', sessionId: followUp, state: 'running', detail: null });
    expect(h.report(followUp, { kind: 'done' }).refused).toBe(REVIEW_FIRST);
    unchanged(h, followUp, 'running');
    expect(h.report(followUp, { kind: 'review', summary: 'Published again', prompt: null, report: null }).refused).toBeNull();
    expect(h.status(1)).toBe('in-review');
    expect(h.report(followUp, { kind: 'done' }).refused).toBeNull();
    expect(h.status(1)).toBe('done');
  });

  it('keeps the gate open through a Retry of an approved follow-up whose start failed', () => {
    const h = gatedRig();
    const { session } = started(h, 'dev:gated-follow-up');

    h.report(session, { kind: 'review', summary: 'Ready to publish', prompt: '/publish', report: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

    const approved = startOf(h.act({ type: 'approve', workItemId: 1 }));

    h.act({ type: 'session-start-failed', sessionId: approved.sessionId, message: 'claude exited with code 1' });
    expect(h.status(1)).toBe('failed');

    const retried = startOf(h.act({ type: 'retry', workItemId: 1 }));

    expect(retried).toMatchObject({ prompt: '/publish' });
    expect(retried.contract).toContain(OPEN);
    expect(h.approval(1)).toMatchObject({ approved: true });
    expect(h.report(h.started(retried, 'retry123'), { kind: 'done' }).refused).toBeNull();
    expect(h.status(1)).toBe('done');
  });
});

describe('Reopen and New session in a done work item', () => {
  it('drop a settled review, so done waits for a new one', () => {
    const h = new Rig();
    const session = settled(h);

    h.act({ type: 'reopen', workItemId: 1 });
    expect(h.status(1)).toBe('running');
    expect(h.approval(1)).toBeNull();
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.report(session, { kind: 'done' }).refused).toBe(REVIEW_FIRST);

    const n = new Rig();

    settled(n);

    const start = startOf(n.act({ type: 'item-session', workItemId: 1, prompt: 'One more thing' }));

    expect(n.approval(1)).toBeNull();
    expect(start.contract).toContain(CLOSED);
    expect(n.report(n.started(start, 'again123'), { kind: 'done' }).refused).toBe(REVIEW_FIRST);
  });

  it('restore a kept review, which keeps the gate open', () => {
    const h = new Rig();
    const session = kept(h);

    h.act({ type: 'reopen', workItemId: 1 });
    expect(h.status(1)).toBe('in-review');
    expect(h.approval(1)).toMatchObject({ summary: 'Fixed' });
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.report(session, { kind: 'done' }).refused).toBeNull();

    const n = new Rig();

    kept(n);

    const start = startOf(n.act({ type: 'item-session', workItemId: 1, prompt: 'One more thing' }));

    expect(n.approval(1)).toMatchObject({ state: 'pending', summary: 'Fixed' });
    expect(start.contract).toContain(OPEN);
    expect(n.report(n.started(start, 'again123'), { kind: 'done' }).refused).toBeNull();
  });

  it('keep the gate closed without a review', () => {
    const h = new Rig();
    const { session } = adhoc(h);

    h.act({ type: 'mark-done', workItemId: 1 });
    h.act({ type: 'reopen', workItemId: 1 });
    expect(h.approval(1)).toBeNull();
    expect(h.report(session, { kind: 'done' }).refused).toBe(REVIEW_FIRST);

    const n = new Rig();

    const idle = adhoc(n).session;

    n.act({ type: 'state-observed', sessionId: idle, state: 'idle', detail: null });
    n.act({ type: 'mark-done', workItemId: 1 });
    expect(startOf(n.act({ type: 'item-session', workItemId: 1, prompt: 'One more thing' })).contract).toContain(CLOSED);
  });

  it('let a reply in the earlier session that reported done settle the new run: its failed turn blocks with why', () => {
    const h = new Rig();
    const first = settled(h);
    const second = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'One more thing' })), 'again123');

    h.act({ type: 'state-observed', sessionId: second, state: 'idle', detail: null });
    h.store.sessions.updateSession(first, { state: 'idle', released: false });
    h.act({ type: 'pick-session', workItemId: 1, sessionId: first });
    expect(h.store.sessions.session(first)).toMatchObject({ outcome: null });
    h.act({ type: 'state-observed', sessionId: first, state: 'running', detail: null });
    h.act({ type: 'state-observed', sessionId: first, state: 'failed', detail: 'overloaded' });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: 'The turn failed: overloaded.' });
  });

  it("end a done check of a session a later one replaced, so it cannot settle the new run", () => {
    const h = gatedRig();
    const { session: first } = started(h, 'support:defect');

    h.report(first, { kind: 'done', assigned: true });
    h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });
    expect(h.store.sessions.doneCheck(first)).not.toBeNull();
    h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'One more thing' })), 'again123');
    h.act({ type: 'mark-done', workItemId: 1 });
    h.act({ type: 'reopen', workItemId: 1 });
    expect(h.store.sessions.doneCheck(first)).toBeNull();
  });

  it('leave a settled review dropped when the new session fails to start, and return to a kept one', () => {
    const h = new Rig();

    settled(h);

    const start = startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'One more thing' }));

    h.act({ type: 'session-start-failed', sessionId: start.sessionId, message: 'claude exited with code 1' });
    expect(h.item(1)).toMatchObject({ status: 'failed', error: 'claude exited with code 1' });
    expect(h.approval(1)).toBeNull();
    expect(startOf(h.act({ type: 'retry', workItemId: 1 })).contract).toContain(CLOSED);

    const n = new Rig();

    kept(n);

    const again = startOf(n.act({ type: 'item-session', workItemId: 1, prompt: 'One more thing' }));

    n.act({ type: 'session-start-failed', sessionId: again.sessionId, message: 'claude exited with code 1' });
    expect(n.item(1)).toMatchObject({ status: 'in-review', error: 'claude exited with code 1' });
    expect(n.approval(1)).toMatchObject({ summary: 'Fixed' });
  });
});
