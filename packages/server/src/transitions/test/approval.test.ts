import { describe, expect, it } from 'vitest';
import { approvable, approvalLine, approve, keptWhenDone, returnsToApproval } from '../../../../domain/src/transitions/approval.js';
import type { FlowAction } from '../../flow/flow.js';
import type { WorkItemStatus } from '../../../../domain/src/model.js';
import type { PolledTicket } from '../../../../domain/src/contract/source.js';
import { HOUR, Rig, T0, issue, playbooks } from '../../flow/test/flowRig.js';

function only<T extends FlowAction['type']>(actions: FlowAction[], type: T): Extract<FlowAction, { type: T }> {
  expect(actions).toHaveLength(1);
  expect(actions[0]?.type).toBe(type);
  return actions[0] as Extract<FlowAction, { type: T }>;
}

function running(h: Rig): { item: number; session: string } {
  const [triage] = h.poll(issue('1'));
  h.triaged(triage, 'dev:question');
  const session = h.started(h.act({ type: 'start', workItemId: 1 })[0]);

  return { item: 1, session };
}

describe('the approval transitions, from their records alone', () => {
  const approval = { workItemId: 3, prompt: '/publish', summary: null, draft: null, state: 'none' as const, approved: false };
  const item = { id: 3, status: 'in-review' as const, readyAt: 500 };

  it('queue the approved prompt on Approve with its History fact, and refuse an unknown, done or not waiting work item', () => {
    expect(approve({ item, approval }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({
      changes: { workItem: { id: 3, patch: { status: 'queued', queuedAt: 1000, error: null, statusAt: 1000 } }, approvalState: 'none', approved: true },
      fact: { type: 'approved' },
    });
    expect(approvalLine({ type: 'approved' })).toEqual({ category: 'you', icon: 'check', text: 'You approved it', tone: 'accent' });
    expect(approve({ item: null, approval: null }, { type: 'approve', workItemId: 9 }, 1000)).toEqual({ refused: 'Unknown work item 9.' });
    expect(approve({ item: { ...item, status: 'done' }, approval }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({ refused: 'The work item is done.' });
    expect(approve({ item: { ...item, status: 'running' }, approval: { ...approval, state: 'pending', approved: false } }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({ refused: 'The work item is not awaiting approval.' });
    expect(approve({ item: { ...item, status: 'queued' }, approval }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({ refused: 'The work item is not awaiting approval.' });
    expect(approve({ item, approval: null }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({ refused: 'The work item is not awaiting approval.' });
  });

  it('refuse Approve of a review without a prompt, which the operator answers in the session, and offer it only with one', () => {
    const unprompted = { ...approval, prompt: null };

    expect(approve({ item, approval: unprompted }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({ refused: 'This review has no prompt to approve; reply in the session.' });
    expect([approvable(item, approval), approvable(item, unprompted), approvable({ status: 'running' }, approval), approvable(item, null)]).toEqual([true, false, false, false]);
  });

  it('return a run or a stop to the pending approval, and keep it at Done unless a done report covers it', () => {
    const at = (status: WorkItemStatus) => ({ status });
    const none = { state: 'none', approved: false } as const;
    const pendingApproval = { state: 'pending', approved: false } as const;
    const approved = { state: 'none', approved: true } as const;

    expect(returnsToApproval(at('running'), pendingApproval)).toBe(true);
    expect(returnsToApproval(at('in-review'), none)).toBe(true);
    expect(returnsToApproval(at('queued'), none)).toBe(false);
    expect(returnsToApproval(at('running'), none)).toBe(false);
    expect(returnsToApproval(at('in-review'), null)).toBe(false);

    expect(keptWhenDone(at('in-review'), none, false)).toBe(true);
    expect(keptWhenDone(at('running'), pendingApproval, false)).toBe(true);
    // Approved and not yet started.
    expect(keptWhenDone(at('queued'), approved, false)).toBe(true);
    expect(keptWhenDone(at('queued'), none, false)).toBe(false);
    expect(keptWhenDone(at('queued'), null, false)).toBe(false);
    // Its approved run started.
    expect(keptWhenDone(at('running'), approved, false)).toBe(false);
    expect(keptWhenDone(at('in-review'), none, true)).toBe(false);
  });
});

describe('review reports', () => {
  it('waits for approval with the prompt, summary and report, and Approve runs that prompt in a new task session', () => {
    const h = new Rig();
    const { item, session } = running(h);

    h.report(session, { kind: 'review', prompt: '/review-pr pr:123 publish', summary: 'Review ready to post.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.approval(item)).toMatchObject({ prompt: '/review-pr pr:123 publish', summary: 'Review ready to post.', draft: 'review-pr/review.md' });

    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item).status).toBe('in-review');
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

    const start = only(h.act({ type: 'approve', workItemId: item }), 'start-session');
    expect(start).toMatchObject({ kind: 'task', sessionId: 's2' });
    expect(start.prompt).toBe('/review-pr pr:123 publish');
    expect(start.contract).toMatch(/^Report to Volant Code with these commands:\nRun `.* report <command> s2 <arguments>`/);
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ prompt: '/review-pr pr:123 publish' });

    // The playbook offers no done report, but the approved prompt's session finishes the work item with one.
    expect(start.contract).toContain('\n- `done`, when every part of the work item is complete');
    expect(start.contract).not.toContain('`approval');
    h.started(start);
    expect(h.report('s2', { kind: 'review', prompt: '/again', summary: null, report: null }).refused).toBe("This session's report contract does not offer the review report.");
    expect(h.report('s2', { kind: 'done' }).refused).toBeNull();
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'session' });
  });
});

describe('a resumed session after a review report', () => {
  const APPROVAL = { prompt: '/publish', summary: 'Ready.', draft: 'review-pr/review.md' };
  // dev:question offers approval and done, so a resumed run can finish either way.
  const rig = () => new Rig({ playbooks: playbooks(undefined, { 'dev:question': { description: 'Answer a question', reports: ['review', 'done'], template: 'Answer {{ticket.title}}.' } }) });

  function awaitingApproval(h: Rig): { item: number; session: string } {
    const run = running(h);

    h.report(run.session, { kind: 'review', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
    h.act({ type: 'state-observed', sessionId: run.session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: run.session, reason: 'release' });

    return run;
  }

  function resume(h: Rig, session: string): void {
    h.act({ type: 'roster', sessions: [{ sessionId: session, state: 'running', detail: null }] });
  }

  it('runs in Ready for review with the approval pending and Approve refused, then waits for approval again when the turn ends', () => {
    const h = rig();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending', ...APPROVAL });
    expect(h.send({ type: 'approve', workItemId: item }).refused).toBe('The work item is not awaiting approval.');

    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review', error: null });
    expect(h.approval(item)).toMatchObject({ state: 'none', ...APPROVAL });

    // The resumed session stays open idle in VS Code; Approve runs the pending approval prompt without waiting for it to close.
    expect(only(h.act({ type: 'approve', workItemId: item }), 'start-session').prompt).toBe('/publish');
  });

  it('waits for the reply to a review without a prompt: Approve is refused, the reply runs with the review pending, its turn end returns to Ready for review, and a later done report closes it', () => {
    const h = rig();
    const { item, session } = running(h);

    expect(h.report(session, { kind: 'review', prompt: null, summary: 'Answer drafted.', report: null }).refused).toBeNull();
    expect(h.item(item)).toMatchObject({ status: 'in-review', error: null });
    expect(h.approval(item)).toEqual({ workItemId: item, prompt: null, summary: 'Answer drafted.', draft: null, state: 'none', approved: false });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.send({ type: 'approve', workItemId: item }).refused).toBe('This review has no prompt to approve; reply in the session.');
    expect(h.item(item)).toMatchObject({ status: 'in-review' });

    // The operator's reply starts a turn in the same session, which holds the review.
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending', prompt: null });

    // A turn that ends with no report returns to the review.
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review', error: null });
    expect(h.approval(item)).toMatchObject({ state: 'none', prompt: null, summary: 'Answer drafted.' });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.report(session, { kind: 'done' }).refused).toBeNull();
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'session' });
  });

  it('drops the hold when a status write outside the flow, a new review report or Approve, moves the work item on', () => {
    const h = rig();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    expect(h.approval(item)).toMatchObject({ state: 'pending' });
    h.report(session, { kind: 'review', prompt: '/publish v2', summary: null, report: null });
    expect(h.item(item).status).toBe('in-review');
    expect(h.approval(item)).toMatchObject({ state: 'none', prompt: '/publish v2' });

    // Approve writes the approval with the status, so even a hold stored beside a waiting approval does not outlive it.
    h.store.work.setApprovalState(item, 'pending');
    h.act({ type: 'approve', workItemId: item });
    expect(h.item(item).status).not.toBe('in-review');
    expect(h.approval(item)).toMatchObject({ state: 'none' });
  });

  it('runs again when the operator answers a question the session asked after its review report', () => {
    const h = rig();
    const { item, session } = running(h);

    h.report(session, { kind: 'review', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
    // The approval turn itself goes on running; an unchanged state does not hold the approval.
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.approval(item)).toMatchObject({ state: 'none' });

    h.act({ type: 'state-observed', sessionId: session, state: 'waiting', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.approval(item)).toMatchObject({ state: 'none' });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending' });

    // A permission prompt during the resumed run keeps the approval pending.
    h.act({ type: 'state-observed', sessionId: session, state: 'waiting', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending' });

    h.act({ type: 'roster', sessions: [] });
    expect(h.item(item)).toMatchObject({ status: 'in-review', error: null });
    expect(h.approval(item)).toMatchObject({ state: 'none', ...APPROVAL });
  });

  it('runs again when the operator prompts a session whose approval turn ended with background tasks', () => {
    const h = rig();
    const { item, session } = running(h);
    const background = 'turn ended with background tasks';

    h.report(session, { kind: 'review', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
    // Claude keeps the session running while a background task remains; that turn end does not hold the approval.
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: background });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.approval(item)).toMatchObject({ state: 'none' });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending', ...APPROVAL });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: background });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending' });

    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.approval(item)).toMatchObject({ state: 'none', ...APPROVAL });
  });

  it('waits for approval again with the cause when the resumed turn fails or the operator stops it', () => {
    const h = rig();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    expect(h.item(item)).toMatchObject({ status: 'running', error: null });
    expect(h.approval(item)).toMatchObject({ state: 'pending' });
    h.act({ type: 'state-observed', sessionId: session, state: 'failed', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review', error: 'The turn failed: unknown error.' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    h.act({ type: 'stop', workItemId: item });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'operator' });
    expect(h.item(item)).toMatchObject({ status: 'in-review', error: 'Stopped by you.' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });
  });

  it('keeps the approval when a Claude background session is stopped after its turn ends', () => {
    const h = rig();
    const { item, session } = running(h);

    h.report(session, { kind: 'review', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
    h.act({ type: 'state-observed', sessionId: session, state: 'waiting', detail: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    h.act({ type: 'stop', workItemId: item });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'operator' });

    expect(h.item(item)).toMatchObject({ status: 'in-review', error: 'Stopped by you.' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });
  });

  it('keeps the approval when the operator stops the session that reported it', () => {
    const h = rig();
    const { item, session } = running(h);

    h.report(session, { kind: 'review', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
    h.act({ type: 'stop', workItemId: item });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'operator' });

    expect(h.item(item)).toMatchObject({ status: 'in-review', error: 'Stopped by you.' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });
  });

  it('takes a new approval or done report from the resumed run', () => {
    const h = rig();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    h.report(session, { kind: 'review', prompt: '/publish v2', summary: 'Revised.', report: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.approval(item)).toMatchObject({ state: 'none', prompt: '/publish v2', summary: 'Revised.', draft: null });

    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    h.report(session, { kind: 'done' });
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'session' });
  });

  it('keeps a pending approval that a done report leaves blocked, and never starts it', () => {
    const h = rig();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    h.report(session, { kind: 'done', assigned: true });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending', ...APPROVAL });
    h.act({ type: 'done-checked', sessionId: session, attempt: h.store.sessions.doneCheck(session)?.attempt ?? 0, assigned: true });
    expect(h.item(item)).toMatchObject({ status: 'blocked' });
    expect(h.approval(item)).toMatchObject({ state: 'none', ...APPROVAL });
    expect(h.send({ type: 'approve', workItemId: item }).refused).toBe('The work item is not awaiting approval.');

    // Retry is refused and starts nothing.
    h.act({ type: 'roster', sessions: [] });
    expect(h.send({ type: 'retry', workItemId: item })).toEqual({ refused: 'The work item has not failed.', actions: [] });
    expect(h.item(item)).toMatchObject({ status: 'blocked' });
    expect(h.approval(item)).toMatchObject({ state: 'none', ...APPROVAL });
  });

  it('clears an earlier done outcome, so a resumed run that ends returns to approval', () => {
    const h = rig();
    const { item, session } = running(h);

    h.report(session, { kind: 'done', assigned: true });
    h.report(session, { kind: 'review', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

    resume(h, session);
    expect(h.store.sessions.session(session)?.outcome).toBeNull();
    h.act({ type: 'roster', sessions: [] });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });
  });

  it('finishes as unassigned when the ticket leaves during the resumed run', () => {
    const h = rig();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    h.poll();
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'unassigned' });
  });

  it('never holds an approval for a blocked work item resumed after Approve', () => {
    const h = rig();
    const { item, session } = awaitingApproval(h);
    const start = only(h.act({ type: 'approve', workItemId: item }), 'start-session');

    h.started(start);
    h.act({ type: 'state-observed', sessionId: start.sessionId, state: 'idle', detail: null });
    expect(h.item(item).status).toBe('blocked');
    h.act({ type: 'stop-succeeded', sessionId: start.sessionId, reason: 'release' });

    h.act({ type: 'roster', sessions: [{ sessionId: start.sessionId, state: 'running', detail: null }] });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'none' });
    h.act({ type: 'state-observed', sessionId: start.sessionId, state: 'idle', detail: null });
    expect(h.item(item).status).toBe('blocked');

    // The older approval session is not the latest, so its resume changes nothing.
    h.act({ type: 'roster', sessions: [{ sessionId: session, state: 'running', detail: null }] });
    expect(h.item(item)).toMatchObject({ status: 'blocked' });
    expect(h.approval(item)).toMatchObject({ state: 'none' });
  });
});

describe('Snoozed', () => {
  const pool = (key: string): PolledTicket => ({ sourceKey: key, ref: `#${key}`, repo: '', sourceId: key, title: key, url: '', assigned: false, pool: true, sortAt: 1, enteredAt: null });
  const snoozedTicket = (patch: { source?: string; sourceKey?: string; pool?: boolean; snoozedUntil?: number | null; title?: string; url?: string } = {}) => ({
    project: 'p',
    source: 'github',
    sourceKey: '1',
    ref: '#1',
    sourceId: null,
    title: 't',
    url: '',
    assigned: false,
    pool: false,
    snoozed: true,
    snoozedUntil: null,
    sortAt: patch.pool ? 1 : null,
    arrivedAt: null,
    lastPolledAt: null,
    repoRoot: '',
    ...patch,
  });

  it('holds a snoozed pool ticket from triage until restored', () => {
    const h = new Rig();
    expect(h.send({ type: 'snooze', ticketId: 1, until: null }).refused).toBe('Unknown ticket 1.');
    expect(h.send({ type: 'restore', ticketId: 1 }).refused).toBe('Unknown ticket 1.');
    expect(h.act({ type: 'poll', source: 'zoho', tickets: [pool('500')] })).toHaveLength(1);

    const h2 = new Rig();
    h2.store.work.insertTicket(snoozedTicket({ source: 'zoho', sourceKey: '501', pool: true }));

    expect(h2.act({ type: 'tick' })).toEqual([]);
    expect(only(h2.act({ type: 'restore', ticketId: 1 }), 'triage').ticket.sourceKey).toBe('501');
    expect(h2.store.work.ticket(1)).toMatchObject({ snoozed: false, snoozedUntil: null });
  });

  it('holds a snoozed work item from triage and start until restored', () => {
    const h = new Rig();
    h.store.work.insertTicket(snoozedTicket({ title: 'Issue 1', url: 'u' }));

    expect(h.poll(issue('1'))).toEqual([]);
    expect(h.item(1).status).toBe('triaging');

    const triage = only(h.act({ type: 'restore', ticketId: 1 }), 'triage');
    h.triaged(triage, 'support:defect');
    expect(h.item(1).status).toBe('running');

    h.act({ type: 'snooze', ticketId: 1, until: null });
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: null });
  });

  it('wakes a snoozed pool ticket when its wake time passes, on any event', () => {
    const h = new Rig();
    h.store.work.insertTicket(snoozedTicket({ source: 'zoho', sourceKey: '501', pool: true, snoozedUntil: T0 + HOUR }));

    h.now = T0 + HOUR - 1;
    expect(h.act({ type: 'tick' })).toEqual([]);
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: T0 + HOUR });

    h.now = T0 + HOUR;
    expect(only(h.act({ type: 'tick' }), 'triage').ticket.sourceKey).toBe('501');
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: false, snoozedUntil: null });
  });

  it('wakes a snoozed work item into its queued start when its wake time passes; a second snooze replaces the wake time', () => {
    const h = new Rig();
    const [triage] = h.poll(issue('1'));
    h.triaged(triage, 'dev:question');
    h.act({ type: 'snooze', ticketId: 1, until: T0 + 2 * HOUR });
    h.act({ type: 'snooze', ticketId: 1, until: T0 + HOUR });
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: T0 + HOUR });

    expect(h.act({ type: 'start', workItemId: 1 })).toEqual([]);
    expect(h.item(1).status).toBe('queued');

    h.now = T0 + HOUR;
    expect(only(h.poll(issue('1')), 'start-session').workItemId).toBe(1);
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: false, snoozedUntil: null });
  });

  it('refuses a wake time that has passed and leaves the ticket as it was', () => {
    const h = new Rig();
    h.poll(issue('1'));

    expect(h.send({ type: 'snooze', ticketId: 1, until: T0 }).refused).toBe('The snooze time has passed.');
    expect(h.send({ type: 'snooze', ticketId: 1, until: T0 - 1 }).refused).toBe('The snooze time has passed.');
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: false, snoozedUntil: null });
    expect(h.send({ type: 'snooze', ticketId: 1, until: T0 + 1 }).refused).toBeNull();
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: T0 + 1 });
  });

  it('queues the task after setup when the ticket was snoozed meanwhile', () => {
    const h = new Rig();
    const [triage] = h.poll(issue('15619'));
    const setup = h.started(only(h.triaged(triage, 'dev:develop'), 'start-session'));

    h.act({ type: 'snooze', ticketId: 1, until: null });
    h.report(setup, { kind: 'worktree', path: 'D:/wt/1', branch: null });
    expect(h.act({ type: 'roster', sessions: [] })).toEqual([]);
    expect(h.item(1).status).toBe('queued');
    expect(only(h.act({ type: 'restore', ticketId: 1 }), 'start-session').kind).toBe('task');
  });

  it('queues the task after setup when a poll saw a blocker meanwhile, and starts it once the blocker closes', () => {
    const h = new Rig();
    const [triage] = h.poll(issue('15619'));
    const setup = h.started(only(h.triaged(triage, 'dev:develop'), 'start-session'));

    h.poll({ ...issue('15619'), blockers: [{ url: 'https://github.com/acme/widgets/issues/12', ref: '#12', title: 'Issue 12' }] });
    h.report(setup, { kind: 'worktree', path: 'D:/wt/1', branch: null });
    expect(h.act({ type: 'roster', sessions: [] })).toEqual([]);
    expect(h.item(1).status).toBe('queued');
    expect(only(h.poll({ ...issue('15619'), blockers: [] }), 'start-session').kind).toBe('task');
  });

  it('keeps the work items of a snoozed ticket listed however long ago they were done', () => {
    const h = new Rig();
    h.poll(issue('1'), issue('2'));
    h.act({ type: 'mark-done', workItemId: 1 });
    h.act({ type: 'mark-done', workItemId: 2 });
    h.act({ type: 'snooze', ticketId: 1, until: null });

    expect(h.store.work.workItems(h.now + 1).map((item) => item.id)).toEqual([1]);
  });

  it('ends the snooze when the ticket leaves the assigned state or the pool, and keeps it while the ticket stays in scope', () => {
    const h = new Rig();
    h.poll(issue('1'), issue('2'), issue('3'));
    h.act({ type: 'poll', source: 'zoho', tickets: [pool('500')] });
    for (const ticketId of [1, 2, 3, 4]) {
      h.act({ type: 'snooze', ticketId, until: T0 + HOUR });
    }

    h.poll(issue('1'), issue('2', false));
    h.act({ type: 'poll', source: 'zoho', tickets: [] });

    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: T0 + HOUR });
    for (const ticketId of [2, 3, 4]) {
      expect(h.store.work.ticket(ticketId)).toMatchObject({ snoozed: false, snoozedUntil: null });
    }
    // Item 2's triage is still running, so its deletion waits for the triage to end; item 3 waited for a triage slot.
    expect(h.item(2)).toMatchObject({ status: 'triaging', unassignedAt: T0 });
    expect(h.store.work.workItem(3)).toBeNull();
  });

  it('does not start a queued work item of a snoozed ticket', () => {
    const h = new Rig();
    const [triage] = h.poll(issue('1'));
    h.triaged(triage, 'dev:question');
    h.act({ type: 'snooze', ticketId: 1, until: null });

    expect(h.act({ type: 'start', workItemId: 1 })).toEqual([]);
    expect(h.item(1).status).toBe('queued');
    expect(only(h.act({ type: 'restore', ticketId: 1 }), 'start-session').workItemId).toBe(1);
  });
});

describe("a work item's earlier sessions", () => {
  it('keeps every session that Approve and Retry replace, oldest first, through Mark done and Reopen, so the page can still list them', () => {
    const h = new Rig();
    const { item, session } = running(h);

    h.report(session, { kind: 'review', prompt: '/publish', summary: 'Ready.', report: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

    // Approve starts the approval prompt in a new session; its start fails, and Retry starts another.
    h.now += HOUR;
    const approved = only(h.act({ type: 'approve', workItemId: item }), 'start-session');

    h.act({ type: 'session-start-failed', sessionId: approved.sessionId, message: 'Workspace not trusted' });
    h.now += HOUR;
    const retried = h.started(only(h.act({ type: 'retry', workItemId: item }), 'start-session'));

    // Marked done and reopened, the work item keeps them all.
    h.act({ type: 'stop', workItemId: item });
    h.act({ type: 'stop-succeeded', sessionId: retried, reason: 'operator' });
    h.act({ type: 'mark-done', workItemId: item });
    h.act({ type: 'reopen', workItemId: item });
    expect(h.item(item).status).not.toBe('done');

    expect(h.store.sessions.sessionsFor(item).map((one) => [one.id, one.kind, one.state])).toEqual([
      [session, 'task', 'ended'],
      [approved.sessionId, 'task', 'ended'],
      [retried, 'task', 'ended'],
    ]);
  });
});
