import { t } from '@volant/shared/language/serverTexts';
import { describe, expect, it } from 'vitest';
import { approvable, approvalLine, approve, approvesInNewSession, keptWhenDone, promptUnsent, promptUnsentText, reviewError } from '../../../../domain/src/transitions/approval.js';
import type { FlowAction } from '../../flow/flow.js';
import type { WorkItemStatus } from '../../../../domain/src/model.js';
import type { PolledTicket } from '../../../../domain/src/contract/source.js';
import { usedSlots } from '../../../../domain/src/transitions/starts.js';
import { liveSessions } from '../startsStore.js';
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
  const approval = { workItemId: 3, prompt: '/publish', caption: null, summary: null, draft: null, state: 'none' as const, approved: false, sessionId: 's1', sending: null };
  const item = { id: 3, status: 'in-review' as const, readyAt: 500, playbook: 'dev:publish' };
  const newSession = new Map([['dev:publish', { kind: 'task' as const, approveInNewSession: true as const }]]);
  const inSession = new Map([['dev:publish', { kind: 'task' as const }]]);
  const session = { id: 's1', refusesMessages: null };
  const event = { type: 'approve', workItemId: 3 } as const;

  it('queue the approved prompt on Approve where the playbook runs it in a new session, and refuse an unknown, done or not waiting work item', () => {
    const records = { item, approval, playbooks: newSession, session };

    expect(approve(records, event, 1000)).toEqual({
      changes: { workItem: { id: 3, patch: { status: 'queued', queuedAt: 1000, error: null, statusAt: 1000, readyAt: null } }, message: null },
      fact: { type: 'approved' },
    });
    expect(approvalLine({ type: 'approved' })).toEqual({ category: 'you', icon: 'check', text: 'You approved the session\'s work', tone: 'accent' });
    expect(approve({ ...records, item: null, approval: null }, { type: 'approve', workItemId: 9 }, 1000)).toEqual({ refused: 'Unknown work item 9.' });
    expect(approve({ ...records, item: { ...item, status: 'done' } }, event, 1000)).toEqual({ refused: 'The work item is already done.' });
    expect(approve({ ...records, item: { ...item, status: 'running' }, approval: { ...approval, state: 'pending' } }, event, 1000)).toEqual({ refused: 'The work item is not awaiting approval.' });
    expect(approve({ ...records, item: { ...item, status: 'queued' } }, event, 1000)).toEqual({ refused: 'The work item is not awaiting approval.' });
    expect(approve({ ...records, approval: null }, event, 1000)).toEqual({ refused: 'The work item is not awaiting approval.' });
    // The session that reported it plays no part.
    expect(approve({ ...records, session: null }, event, 1000)).toMatchObject({ changes: { message: null } });
  });

  it('send the prompt to the session that reported the review by default, for a work item without a playbook too, and refuse when that session cannot take it', () => {
    const sent = { changes: { workItem: { id: 3, patch: { status: 'running', error: null, statusAt: 1000, runStartedAt: 1000, readyAt: null } }, message: { sessionId: 's1', text: '/publish' } }, fact: { type: 'approved' } };

    expect(approve({ item, approval, playbooks: inSession, session }, event, 1000)).toEqual(sent);
    expect(approve({ item: { ...item, playbook: null }, approval, playbooks: newSession, session }, event, 1000)).toEqual(sent);
    expect(approve({ item, approval, playbooks: inSession, session: null }, event, 1000)).toEqual({ refused: t('work.approve.sessionGone.error') });
    expect(approve({ item, approval, playbooks: inSession, session: { ...session, refusesMessages: "Session ended; it can't be resumed." } }, event, 1000)).toEqual({
      refused: "The session that reported this review cannot receive a message now: Session ended; it can't be resumed. Send the prompt in a reply, or select \"Mark done\".",
    });
    expect([approvesInNewSession(item, newSession), approvesInNewSession(item, inSession), approvesInNewSession({ playbook: null }, newSession)]).toEqual([true, false, false]);
  });

  it('refuse Approve of a review without a prompt, which the operator answers in the session, and offer it only with one', () => {
    const unprompted = { ...approval, prompt: null };

    expect(approve({ item, approval: unprompted, playbooks: inSession, session }, event, 1000)).toEqual({ refused: 'This review has no prompt to approve. Reply in the session.' });
    expect([approvable(item, approval), approvable(item, unprompted), approvable({ status: 'running' }, approval), approvable(item, null)]).toEqual([true, false, false, false]);
  });

  it('open the review again for an undelivered prompt, with why and what to do, only for the message that used it', () => {
    const failed = { type: 'prompt-unsent', workItemId: 3, sessionId: 's1', messageId: 'm-1', delivery: 'not-sent', error: 'Claude Code is signed out.' } as const;
    const text = 'The approved prompt did not reach the session: Claude Code is signed out. Approve again, reply in the session, or Mark done.';

    expect(promptUnsentText('not-sent', 'Claude Code is signed out.')).toBe(text);
    const run = { status: 'running' as const, readyAt: null };
    const idle = { state: 'idle' as const };

    expect(promptUnsent(run, { sending: 'm-1' }, idle, failed, 1000)).toEqual({
      release: true,
      status: { patch: { status: 'in-review', error: text, statusAt: 1000, readyAt: 1000 }, approval: 'none' },
      fact: { type: 'prompt-unsent', delivery: 'not-sent', error: 'Claude Code is signed out.' },
    });
    // The run failed first.
    expect(promptUnsent({ ...run, status: 'blocked' }, { sending: 'm-1' }, { state: 'ended' }, failed, 1000)).toMatchObject({ status: { patch: { status: 'in-review', error: text }, approval: 'none' } });
    // The current turn may be the prompt's, so Approve waits for its end.
    expect((['running', 'waiting'] as const).map((state) => promptUnsent(run, { sending: 'm-1' }, { state }, failed, 1000)?.status)).toEqual([1, 2].map(() => ({ patch: { status: 'running', error: text }, approval: 'pending' })));
    expect(promptUnsent({ ...run, status: 'done' }, { sending: 'm-1' }, idle, failed, 1000)).toMatchObject({ release: true, status: null });
    // An older prompt's failure is told in History alone, and changes no newer approval.
    expect(promptUnsent(item, { sending: null }, idle, failed, 1000)).toMatchObject({ release: false, status: null });
    expect(promptUnsent(run, { sending: 'm-2' }, idle, failed, 1000)).toMatchObject({ release: false, status: null });
    expect(promptUnsent(null, { sending: 'm-1' }, null, failed, 1000)).toBeNull();
    expect(promptUnsentText('uncertain', 'Claude Code is signed out.')).toBe('The approved prompt may not have reached the session: Claude Code is signed out. Check its conversation before you Approve again.');
    // The run's own cause does not replace why the prompt did not arrive.
    expect([reviewError({ error: text }, 'The turn failed.'), reviewError({ error: promptUnsentText('uncertain', 'x') }, null), reviewError({ error: 'Older.' }, 'The turn failed.'), reviewError({ error: 'Older.' }, null)]).toEqual([text, promptUnsentText('uncertain', 'x'), 'The turn failed.', null]);
    expect(approvalLine({ type: 'prompt-unsent', delivery: 'not-sent', error: 'Claude Code is signed out.' })).toEqual({ category: 'session', icon: 'warning', text, tone: 'warning' });
  });

  it('keep an open review at Done unless a done report covers it', () => {
    const at = (status: WorkItemStatus) => ({ status });
    const none = { state: 'none', approved: false, sending: null } as const;
    const pendingApproval = { state: 'pending', approved: false, sending: null } as const;
    const approved = { state: 'none', approved: true, sending: null } as const;

    expect(keptWhenDone(at('in-review'), none, false)).toBe(true);
    expect(keptWhenDone(at('running'), pendingApproval, false)).toBe(true);
    // Approved and not yet started.
    expect(keptWhenDone(at('queued'), approved, false)).toBe(true);
    expect(keptWhenDone(at('queued'), none, false)).toBe(false);
    expect(keptWhenDone(at('queued'), null, false)).toBe(false);
    // Its approved run started.
    expect(keptWhenDone(at('running'), approved, false)).toBe(false);
    // Its prompt went to the session.
    expect(keptWhenDone(at('running'), { ...none, sending: 'm-1' }, false)).toBe(false);
    expect(keptWhenDone(at('in-review'), none, true)).toBe(false);
  });
});

describe('review reports', () => {
  it('waits for approval with the prompt, summary and report, and Approve runs that prompt in a new task session', () => {
    const h = new Rig();
    const { item, session } = running(h);

    h.report(session, { kind: 'review', prompt: '/review-pr pr:123 publish', caption: null, summary: 'Review ready to post.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.approval(item)).toMatchObject({ prompt: '/review-pr pr:123 publish', caption: null, summary: 'Review ready to post.', draft: 'review-pr/review.md' });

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
    expect(h.report('s2', { kind: 'review', prompt: '/again', caption: null, summary: null, report: null }).refused).toBe("This session's report contract does not offer the review report.");
    expect(h.report('s2', { kind: 'done' }).refused).toBeNull();
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'session' });
  });
});

describe('Approve in the session that reported the review', () => {
  // dev:reply leaves Approve's default: the prompt goes to the session that reported the review.
  const rig = () => new Rig({ playbooks: playbooks(undefined, { 'dev:reply': { description: 'Answer and post', reports: ['review', 'done'], template: 'Answer {{ticket.title}}.' } }) });

  function reviewed(h: Rig, turnEnds = true): { item: number; session: string } {
    const [triage] = h.poll(issue('1'));
    h.triaged(triage, 'dev:reply');
    const session = h.started(h.act({ type: 'start', workItemId: 1 })[0]);

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    h.report(session, { kind: 'review', prompt: '/publish', caption: 'ship', summary: 'Ready.', report: null });
    if (turnEnds) h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    return { item: 1, session };
  }

  /** Approves at a later time than the last event, as the operator does. */
  function approved(h: Rig, item: number): string {
    h.now += 1000;
    const action = only(h.act({ type: 'approve', workItemId: item }), 'send-prompt');

    h.now += 1000;
    return action.messageId;
  }

  const observed = (h: Rig, sessionId: string, state: 'running' | 'idle') => {
    h.now += 1000;
    h.act({ type: 'state-observed', sessionId, state, detail: null });
  };

  it('uses the review: the work item is In progress from the press and between turns while background tasks run, until a new review', () => {
    const h = rig();
    const { item, session } = reviewed(h);

    expect(h.item(item)).toMatchObject({ status: 'in-review', readyAt: expect.any(Number) });
    // The summary is the state the list and the session menu show, and starts no chapter in the conversation.
    expect([h.store.conversations.workItemState(item)?.headline, h.store.conversations.latestState(session)?.headline]).toEqual(['Ready.', 'Ready.']);
    expect(h.store.conversations.stageReports(session)).toEqual([]);
    const messageId = approved(h, item);

    expect(h.store.conversations.message(messageId)).toMatchObject({ sessionId: session, workItemId: item, origin: 'typed', text: '/publish', delivery: 'open', opId: expect.stringMatching(/^approve-/), pastedAt: null });
    expect(h.item(item)).toMatchObject({ status: 'running', readyAt: null, error: null });
    expect(h.approval(item)).toMatchObject({ state: 'none', approved: false, prompt: '/publish', sending: messageId });
    expect(h.store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'approve', refused: null, fact: { type: 'approved' } });
    expect(h.store.sessions.sessionsFor(item).map((one) => one.id)).toEqual([session]);
    expect(h.send({ type: 'approve', workItemId: item })).toEqual({ refused: 'The work item is not awaiting approval.', actions: [] });

    // Its turn ends without a report, then one for a later message, while a CI watch runs: each leaves it In progress.
    h.store.conversations.updateMessage(messageId, { delivery: 'sent' });
    h.background.add(session);

    for (let turn = 0; turn < 2; turn++) {
      observed(h, session, 'running');
      observed(h, session, 'idle');
      expect(h.item(item)).toMatchObject({ status: 'running', readyAt: null, error: null });
      expect(h.approval(item)).toMatchObject({ state: 'none', sending: messageId });
      // Between turns it holds no slot.
      expect(usedSlots(liveSessions(h.store))).toBe(0);
    }

    // Only a new review returns it to Ready for review, with Approve for its own prompt.
    observed(h, session, 'running');
    h.report(session, { kind: 'review', prompt: '/publish v2', caption: null, summary: 'Again.', report: null });
    observed(h, session, 'idle');
    expect(h.item(item)).toMatchObject({ status: 'in-review', readyAt: expect.any(Number) });
    expect(h.approval(item)).toMatchObject({ prompt: '/publish v2', sending: null });
    expect(approvable(h.item(item), h.approval(item))).toBe(true);
    approved(h, item);

    observed(h, session, 'running');
    expect(h.report(session, { kind: 'done' }).refused).toBeNull();
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'session' });
    // No later start runs the prompt: it was never approved for one.
    expect(h.approval(item)).toMatchObject({ approved: false });
  });

  it('blocks approved work once its agent stops with nothing running, a wake moving it on, and when its process dies with work running', () => {
    const h = rig();
    const { item, session } = reviewed(h);

    approved(h, item);
    h.background.add(session);
    observed(h, session, 'running');
    observed(h, session, 'idle');
    expect(h.item(item)).toMatchObject({ status: 'running' });

    // The CI watch ends, which wakes the agent; it stops without a report.
    h.background.delete(session);
    observed(h, session, 'running');
    observed(h, session, 'idle');
    expect(h.item(item)).toMatchObject({ status: 'blocked', readyAt: null, error: null });

    h.background.add(session);
    observed(h, session, 'running');
    observed(h, session, 'idle');
    expect(h.item(item)).toMatchObject({ status: 'running', readyAt: null });
    // The harness still lists the task of a process that died, as after its terminal host crashed.
    h.act({ type: 'session-ended', sessionId: session, cause: 'The process exited.' });
    expect(h.item(item)).toMatchObject({ status: 'blocked', readyAt: null });
  });

  it('blocks approved work whose session is gone from its harness’s list, though its task is still listed', () => {
    const h = rig();
    const { item, session } = reviewed(h);

    approved(h, item);
    h.background.add(session);
    observed(h, session, 'running');
    observed(h, session, 'idle');
    h.act({ type: 'roster', sessions: [] });
    expect(h.item(item)).toMatchObject({ status: 'blocked', readyAt: null });
  });

  it('blocks a session work item too once its approved agent stops, which stays open between turns before that', () => {
    const h = new Rig();
    const session = h.started(h.act({ type: 'new-session', prompt: 'Fix it', repoRoot: 'D:/scratch' }).find((action) => action.type === 'start-session'));

    observed(h, session, 'running');
    observed(h, session, 'idle');
    expect(h.item(1).status).toBe('running');
    observed(h, session, 'running');
    h.report(session, { kind: 'review', prompt: '/publish', caption: 'ship', summary: 'Ready.', report: null });
    observed(h, session, 'idle');
    approved(h, 1);
    observed(h, session, 'running');
    observed(h, session, 'idle');
    expect(h.item(1).status).toBe('blocked');
  });

  it('does not take the end of the turn that reported the review for the approved agent’s stop, unless that turn took the prompt', () => {
    for (const taken of [false, true]) {
      const h = rig();
      const { item, session } = reviewed(h, false);
      const messageId = approved(h, item);

      if (taken) h.store.conversations.updateMessage(messageId, { delivery: 'sent', provisional: false });
      observed(h, session, 'idle');
      expect(h.item(item).status).toBe(taken ? 'blocked' : 'running');
      observed(h, session, 'running');
      observed(h, session, 'idle');
      expect(h.item(item).status).toBe('blocked');
    }
  });

  it('uses the review during the turn that reported it too', () => {
    const h = rig();
    const { item, session } = reviewed(h, false);

    approved(h, item);
    observed(h, session, 'idle');
    expect(h.item(item)).toMatchObject({ status: 'running', readyAt: null });
  });

  it('blocks the work item when the approved turn fails or the operator stops it, also after a done report the review replaced', () => {
    for (const end of ['failed', 'stopped'] as const) {
      const h = rig();
      const { item, session } = reviewed(h);

      h.store.sessions.updateSession(session, { outcome: 'done', outcomeDetail: null });
      approved(h, item);
      expect(h.store.sessions.session(session)).toMatchObject({ outcome: null });
      observed(h, session, 'running');

      if (end === 'failed') h.act({ type: 'state-observed', sessionId: session, state: 'failed', detail: 'API error' });
      else h.act({ type: 'stop-succeeded', sessionId: session, reason: 'operator' });
      expect(h.item(item)).toMatchObject({ status: 'blocked', readyAt: null, error: expect.stringContaining(end === 'failed' ? 'API error' : 'Stopped by you') });
    }
  });

  it('keeps why the prompt did not arrive, whichever of it and the end of the run comes first', () => {
    const ends = {
      turn: (h: Rig, session: string) => h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null }),
      failure: (h: Rig, session: string) => h.act({ type: 'state-observed', sessionId: session, state: 'failed', detail: 'API error' }),
      process: (h: Rig, session: string) => h.act({ type: 'session-ended', sessionId: session, cause: 'The process exited.' }),
    };

    for (const end of Object.values(ends)) {
      for (const first of ['prompt', 'end'] as const) {
        const h = rig();
        const { item, session } = reviewed(h);
        const messageId = approved(h, item);
        const unsent = () => h.act({ type: 'prompt-unsent', workItemId: item, sessionId: session, messageId, delivery: 'unconfirmed', error: 'No transcript line showed it.' });

        observed(h, session, 'running');

        if (first === 'prompt') {
          unsent();
          expect(h.item(item)).toMatchObject({ status: 'running', error: promptUnsentText('unconfirmed', 'No transcript line showed it.') });
          expect(h.send({ type: 'approve', workItemId: item }).refused).toBe('The work item is not awaiting approval.');
          end(h, session);
        } else {
          end(h, session);
          unsent();
        }

        expect(h.item(item)).toMatchObject({ status: 'in-review', readyAt: expect.any(Number), error: promptUnsentText('unconfirmed', 'No transcript line showed it.') });
        expect(approvable(h.item(item), h.approval(item))).toBe(true);
      }
    }
  });

  it('shows a prompt that did not reach the session on the work item and in History, and offers Approve again', () => {
    const h = rig();
    const { item, session } = reviewed(h);
    const messageId = approved(h, item);
    const error = 'Claude Code is signed out.';

    // Another message's outcome changes nothing.
    h.act({ type: 'prompt-unsent', workItemId: item, sessionId: session, messageId: 'm-other', delivery: 'not-sent', error });
    expect(h.approval(item)).toMatchObject({ sending: messageId });
    // The conversation deletes a message not sent, then tells the flow.
    h.store.conversations.deleteMessage(messageId);
    h.act({ type: 'prompt-unsent', workItemId: item, sessionId: session, messageId, delivery: 'not-sent', error });
    expect(h.approval(item)).toMatchObject({ sending: null, approved: false });
    expect(h.item(item)).toMatchObject({ status: 'in-review', error: promptUnsentText('not-sent', error) });
    expect(h.store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'prompt-unsent', refused: null, fact: { type: 'prompt-unsent', delivery: 'not-sent', error } });
    expect(approvable(h.item(item), h.approval(item))).toBe(true);
    expect(approved(h, item)).toMatch(/^m-approve-/);
  });

  it('keeps why the prompt did not arrive when the turn turns out to have stopped at a usage limit', () => {
    const h = rig();
    const { item, session } = reviewed(h);
    const messageId = approved(h, item);
    const error = promptUnsentText('unconfirmed', 'No transcript line showed it.');

    observed(h, session, 'running');
    h.act({ type: 'prompt-unsent', workItemId: item, sessionId: session, messageId, delivery: 'unconfirmed', error: 'No transcript line showed it.' });
    observed(h, session, 'idle');
    h.act({ type: 'limit-found', sessionId: session, limit: { kind: 'usage', window: null, resetsAt: h.now + HOUR, exact: true, cli: false, message: null } });
    expect(h.item(item)).toMatchObject({ status: 'running', error });
    expect(h.approval(item)).toMatchObject({ state: 'pending' });
    h.act({ type: 'limit-skipped', sessionId: session, reason: 'typed' });
    expect(h.item(item)).toMatchObject({ status: 'in-review', error });
    expect(approvable(h.item(item), h.approval(item))).toBe(true);
  });

  it('returns to an open review when the usage-limit wait of a message’s turn times out, and blocks an approved one', () => {
    for (const used of [false, true]) {
      const h = rig();
      const { item, session } = reviewed(h);

      if (used) approved(h, item);
      observed(h, session, 'running');
      h.now += 1000;
      h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null, limit: { kind: 'usage', window: null, resetsAt: h.now + HOUR, exact: true, cli: false, message: null } });
      expect(h.item(item)).toMatchObject({ status: 'running' });
      h.now += 30 * 24 * HOUR;
      h.act({ type: 'tick' });
      expect(h.item(item)).toMatchObject({ status: used ? 'blocked' : 'in-review', error: t('session.limit.timedOut.error') });
    }
  });

  it('holds Approve through a message’s turn first seen waiting on a permission prompt', () => {
    const h = rig();
    const { item, session } = reviewed(h);

    h.now += 1000;
    h.act({ type: 'state-observed', sessionId: session, state: 'waiting', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending' });
    expect(h.send({ type: 'approve', workItemId: item }).refused).toBe('The work item is not awaiting approval.');
    observed(h, session, 'idle');
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(approvable(h.item(item), h.approval(item))).toBe(true);
  });

  it('drops a used review at Mark done, so Reopen does not return to it', () => {
    const h = rig();
    const { item } = reviewed(h);

    approved(h, item);
    h.act({ type: 'mark-done', workItemId: item });
    h.act({ type: 'reopen', workItemId: item });
    expect(h.item(item).status).not.toBe('in-review');
    expect(h.approval(item)).toBeNull();
  });

  it('takes done after the prompt ran where the playbook sets Review before done, as the used review stays its review', () => {
    const h = new Rig({ playbooks: playbooks(undefined, { 'dev:reply': { description: 'Answer and post', reports: ['review', 'done'], reviewBeforeDone: true, template: 'Answer {{ticket.title}}.' } }) });
    const { item, session } = reviewed(h);
    const messageId = approved(h, item);

    h.store.conversations.updateMessage(messageId, { delivery: 'sent' });
    observed(h, session, 'running');
    observed(h, session, 'idle');
    observed(h, session, 'running');
    expect(h.report(session, { kind: 'done' }).refused).toBeNull();
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'session' });
  });

  it('tells an older prompt\'s late failure in History alone, leaving a newer prompt’s review used', () => {
    const h = rig();
    const { item, session } = reviewed(h);
    const older = approved(h, item);

    h.store.conversations.updateMessage(older, { delivery: 'sent' });
    observed(h, session, 'running');
    h.report(session, { kind: 'review', prompt: '/publish v2', caption: null, summary: 'Again.', report: null });
    observed(h, session, 'idle');
    const newer = approved(h, item);

    h.store.conversations.updateMessage(newer, { delivery: 'sent' });
    observed(h, session, 'running');
    observed(h, session, 'idle');
    expect(h.approval(item)).toMatchObject({ sending: newer });
    h.act({ type: 'prompt-unsent', workItemId: item, sessionId: session, messageId: older, delivery: 'unconfirmed', error: 'No transcript line showed it.' });
    expect(h.store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'prompt-unsent' });
    expect(h.approval(item)).toMatchObject({ sending: newer });
    expect(h.item(item)).toMatchObject({ status: 'blocked', error: null });
  });

  it('sends it to the session the idle release ended, which the message resumes', () => {
    const h = rig();
    const { item, session } = reviewed(h);

    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });
    expect(h.store.sessions.session(session)?.state).toBe('ended');
    const messageId = approved(h, item);

    expect(h.store.conversations.message(messageId)).toMatchObject({ sessionId: session, delivery: 'open' });
    h.store.conversations.updateMessage(messageId, { delivery: 'sent' });
    h.act({ type: 'roster', sessions: [{ sessionId: session, state: 'running', detail: null }] });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'none', sending: messageId });
    h.act({ type: 'roster', sessions: [] });
    expect(h.item(item)).toMatchObject({ status: 'blocked' });
  });

  it('makes the reporting session the work item’s session again when a later one replaced it', () => {
    const h = rig();
    const { item, session } = reviewed(h);
    const later = h.started(h.act({ type: 'item-session', workItemId: item, prompt: 'One more thing' }).find((action) => action.type === 'start-session'));

    h.act({ type: 'state-observed', sessionId: later, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.store.sessions.sessionsFor(item).at(-1)?.id).toBe(later);

    h.now += 1000;
    expect(h.act({ type: 'approve', workItemId: item })).toEqual(expect.arrayContaining([{ type: 'send-prompt', workItemId: item, sessionId: session, messageId: expect.any(String) }]));
    expect(h.store.sessions.sessionsFor(item).at(-1)?.id).toBe(session);
    expect(h.store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'approve', fact: { type: 'approved' } });
  });

  it('refuses, writing nothing, when the session that reported the review cannot take a message or is gone', () => {
    const h = rig();
    const { item, session } = reviewed(h);
    const reason = 'Codex is signed out, so you cannot send messages to the session from this page.';

    h.noMessages.set(session, reason);
    expect(h.send({ type: 'approve', workItemId: item })).toEqual({ refused: `The session that reported this review cannot receive a message now: ${reason} Send the prompt in a reply, or select "Mark done".`, actions: [] });
    expect(h.store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'approve', refused: expect.stringContaining(reason) });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.approval(item)).toMatchObject({ sending: null });
    expect(h.store.conversations.conversation(session, null, 10).items).toEqual([]);
    h.noMessages.delete(session);

    h.store.work.setApproval({ ...h.approval(item)!, sessionId: null });
    expect(h.send({ type: 'approve', workItemId: item }).refused).toBe(t('work.approve.sessionGone.error'));
    expect(h.approval(item)).toMatchObject({ approved: false, state: 'none' });

    // The operator can still Mark done.
    h.act({ type: 'mark-done', workItemId: item });
    expect(h.item(item)).toMatchObject({ status: 'done' });
  });
});

describe('a resumed session after a review report', () => {
  const APPROVAL = { prompt: '/publish', caption: null, summary: 'Ready.', draft: 'review-pr/review.md' };
  // dev:question offers review and done, so a resumed run can finish either way, and Approve runs the prompt in a new session.
  const rig = () => new Rig({ playbooks: playbooks(undefined, { 'dev:question': { description: 'Answer a question', reports: ['review', 'done'], approveInNewSession: true, template: 'Answer {{ticket.title}}.' } }) });

  function awaitingApproval(h: Rig): { item: number; session: string } {
    const run = running(h);

    h.report(run.session, { kind: 'review', prompt: '/publish', caption: null, summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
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

    expect(h.report(session, { kind: 'review', prompt: null, caption: null, summary: 'Answer drafted.', report: null }).refused).toBeNull();
    expect(h.item(item)).toMatchObject({ status: 'in-review', error: null });
    expect(h.approval(item)).toEqual({ workItemId: item, prompt: null, caption: null, summary: 'Answer drafted.', draft: null, state: 'none', approved: false, sessionId: session, sending: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.send({ type: 'approve', workItemId: item }).refused).toBe('This review has no prompt to approve. Reply in the session.');
    expect(h.item(item)).toMatchObject({ status: 'in-review' });

    // The operator's reply starts a turn in the same session, which holds the review.
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending', prompt: null });

    // A turn that ends with no report returns to the review.
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review', error: null });
    expect(h.approval(item)).toMatchObject({ state: 'none', prompt: null, caption: null, summary: 'Answer drafted.' });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.report(session, { kind: 'done' }).refused).toBeNull();
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'session' });
  });

  it('drops the hold when a status write outside the flow, a new review report or Approve, moves the work item on', () => {
    const h = rig();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    expect(h.approval(item)).toMatchObject({ state: 'pending' });
    h.report(session, { kind: 'review', prompt: '/publish v2', caption: null, summary: null, report: null });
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

    h.report(session, { kind: 'review', prompt: '/publish', caption: null, summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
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

    h.report(session, { kind: 'review', prompt: '/publish', caption: null, summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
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

    h.report(session, { kind: 'review', prompt: '/publish', caption: null, summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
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

    h.report(session, { kind: 'review', prompt: '/publish', caption: null, summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
    h.act({ type: 'stop', workItemId: item });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'operator' });

    expect(h.item(item)).toMatchObject({ status: 'in-review', error: 'Stopped by you.' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });
  });

  it('takes a new approval or done report from the resumed run', () => {
    const h = rig();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    h.report(session, { kind: 'review', prompt: '/publish v2', caption: null, summary: 'Revised.', report: null });
    expect(h.item(item)).toMatchObject({ status: 'in-review' });
    expect(h.approval(item)).toMatchObject({ state: 'none', prompt: '/publish v2', caption: null, summary: 'Revised.', draft: null });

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
    h.report(session, { kind: 'review', prompt: '/publish', caption: null, summary: 'Ready.', report: 'D:\\wt\\review.md', artifact: 'review-pr/review.md' });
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

  it('blocks a work item whose approved session ends turns without a report, holds no review as it resumes, and ignores the session it replaced', () => {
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
    expect(h.send({ type: 'snooze', ticketId: 1, until: null }).refused).toBe('This environment does not have this ticket.');
    expect(h.send({ type: 'restore', ticketId: 1 }).refused).toBe('This environment does not have this ticket.');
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

    h.report(session, { kind: 'review', prompt: '/publish', caption: 'ship', summary: 'Ready.', report: null });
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
