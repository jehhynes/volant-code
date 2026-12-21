import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { QUESTION_CARD } from '@volant/domain/list/group';
import { Rig } from './flowRig.js';
import { legacyPrompt } from '../../test/legacyPrompt.js';

type Start = Extract<FlowAction, { type: 'start-session' }>;

const CLOSED = '\n- `done`, only after your `review` report, when';
const REVIEW = '\n- `review --summary <text> [--prompt <prompt>]';

function startOf(actions: FlowAction[] | undefined): Start {
  const starts = (actions ?? []).filter((action): action is Start => action.type === 'start-session');

  expect(starts).toHaveLength(1);
  return starts[0]!;
}

/** A started New session work item, with its first message. */
function opened(h: Rig, shortId = 'first111'): string {
  return h.started(startOf(h.act({ type: 'new-session', prompt: 'Fix the build', repoRoot: 'D:/scratch' })), shortId);
}

/** A New session work item that reported review and runs the operator's reply, which holds the review until the run ends. */
function held(h: Rig): string {
  const session = opened(h);

  h.report(session, { kind: 'review', summary: 'Fixed', prompt: null, report: null });
  h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
  expect(h.status(1)).toBe('in-review');
  h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
  expect([h.status(1), h.approval(1)?.state]).toEqual(['running', 'pending']);

  return session;
}

describe('a session work item', () => {
  it('starts offering review and done, with done closed until a review', () => {
    const h = new Rig();
    const start = startOf(h.act({ type: 'new-session', repoRoot: 'D:/scratch' }));
    const session = h.started(start);

    expect(h.store.sessions.session(session)!.reports).toEqual(expect.arrayContaining(['done', 'review']));
    expect(start.contract).toContain(CLOSED);
    expect(start.contract).toContain(REVIEW);
    expect(start.name).toBe('');
  });

  it('starts an unstarted typed prompt an earlier build made with its prompt as the first message, offering review and done', () => {
    const h = new Rig();
    const id = legacyPrompt(h.store.work, { prompt: 'Write hello.txt', repoRoot: 'D:/scratch' }, h.now);
    const start = startOf(h.act({ type: 'start', workItemId: id }));

    expect(start).toMatchObject({ prompt: expect.stringContaining('Write hello.txt'), name: '', cwd: 'D:/scratch' });
    expect(start.contract).toContain(CLOSED);
    expect(h.store.sessions.session(start.sessionId)!.reports).toEqual(expect.arrayContaining(['done', 'review']));
  });

  it('waits on an unanswered question card at its turn end, for New session and an earlier build\'s typed prompt', () => {
    const fresh = new Rig();
    const session = opened(fresh);

    fresh.questionCards.add(session);
    fresh.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect([fresh.store.sessions.session(session)!.stateDetail, fresh.status(1)]).toEqual([QUESTION_CARD, 'running']);

    const typed = new Rig();
    const id = legacyPrompt(typed.store.work, { prompt: 'Write hello.txt', repoRoot: 'D:/scratch' }, typed.now);
    const prompt = typed.started(startOf(typed.act({ type: 'start', workItemId: id })));

    typed.questionCards.add(prompt);
    typed.act({ type: 'state-observed', sessionId: prompt, state: 'idle', detail: null });
    expect([typed.store.sessions.session(prompt)!.stateDetail, typed.status(id)]).toEqual([QUESTION_CARD, 'running']);
  });

  it("waits for Start again when an earlier build's typed prompt marked done before its start is reopened, and Start runs its prompt", () => {
    const h = new Rig();
    const id = legacyPrompt(h.store.work, { prompt: 'Write hello.txt', repoRoot: 'D:/scratch' }, h.now);

    h.act({ type: 'mark-done', workItemId: id });
    expect(h.status(id)).toBe('done');
    h.act({ type: 'reopen', workItemId: id });
    expect(h.status(id)).toBe('unstarted');

    const start = startOf(h.act({ type: 'start', workItemId: id }));

    expect(start).toMatchObject({ prompt: expect.stringContaining('Write hello.txt'), cwd: 'D:/scratch' });
    h.started(start);
    expect(h.status(id)).toBe('running');
  });

  describe("settles a run that ends without a report: a held review waits again, a failure blocks, a successful end leaves it open", () => {
    it('at its turn end', () => {
      const ok = new Rig();
      ok.act({ type: 'state-observed', sessionId: opened(ok), state: 'idle', detail: null });
      expect(ok.item(1)).toMatchObject({ status: 'running', error: null });

      const failed = new Rig();
      failed.act({ type: 'state-observed', sessionId: opened(failed), state: 'failed', detail: 'overloaded' });
      expect(failed.item(1)).toMatchObject({ status: 'blocked', error: 'The turn failed: overloaded.' });

      const review = new Rig();
      review.act({ type: 'state-observed', sessionId: held(review), state: 'idle', detail: null });
      expect(review.item(1)).toMatchObject({ status: 'in-review', error: null });

      const failedReview = new Rig();
      failedReview.act({ type: 'state-observed', sessionId: held(failedReview), state: 'failed', detail: 'overloaded' });
      expect(failedReview.item(1)).toMatchObject({ status: 'in-review', error: 'The turn failed: overloaded.' });
    });

    it('when its session leaves the harness roster', () => {
      const ok = new Rig();
      const session = opened(ok);
      ok.act({ type: 'roster', sessions: [] });
      expect(ok.store.sessions.session(session)!.state).toBe('ended');
      expect(ok.item(1)).toMatchObject({ status: 'running', error: null });

      const review = new Rig();
      held(review);
      review.act({ type: 'roster', sessions: [] });
      expect(review.item(1)).toMatchObject({ status: 'in-review', error: null });
    });

    /** A session work item whose second session, from New session in this work item…, runs, with its first ended and released. */
    function replaced(h: Rig, first: string): void {
      h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });
      h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Try another way' })), 'second22');
      h.store.sessions.updateSession(first, { state: 'ended', released: true, releasing: false });
    }

    it('when a reply picks an earlier session', () => {
      const ok = new Rig();
      const first = opened(ok);
      replaced(ok, first);
      ok.store.sessions.updateSession(first, { state: 'idle', released: false });
      ok.act({ type: 'pick-session', workItemId: 1, sessionId: first });
      expect(ok.item(1)).toMatchObject({ status: 'running', error: null });

      const failed = new Rig();
      const one = opened(failed);
      replaced(failed, one);
      failed.store.sessions.updateSession(one, { state: 'failed', stateDetail: 'overloaded', released: false });
      failed.act({ type: 'pick-session', workItemId: 1, sessionId: one });
      expect(failed.item(1)).toMatchObject({ status: 'blocked', error: 'The turn failed: overloaded.' });

      const review = new Rig();
      const two = opened(review);
      replaced(review, two);
      review.store.work.setApproval({ workItemId: 1, prompt: null, caption: null, summary: 'Fixed', draft: null, state: 'pending', approved: false, sessionId: null, sending: null, taken: false });
      review.store.sessions.updateSession(two, { state: 'failed', stateDetail: 'overloaded', released: false });
      review.act({ type: 'pick-session', workItemId: 1, sessionId: two });
      expect(review.item(1)).toMatchObject({ status: 'in-review', error: 'The turn failed: overloaded.' });
    });

    it("once its children have, after its own turn's end waited on them", () => {
      const h = new Rig();
      const session = opened(h);
      const child = h.started(h.send({ type: 'child-start', sessionId: session, prompt: 'Review.', harness: 'codex', label: 'Codex' }).actions[0], 'c1short');

      h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
      h.act({ type: 'state-observed', sessionId: child, state: 'idle', detail: null });
      expect(h.item(1)).toMatchObject({ status: 'running', error: null });

    });

    it('returning to a review only once a child has finished, when a reply picks an earlier session meanwhile', () => {
      const h = new Rig();
      const first = opened(h);

      h.report(first, { kind: 'review', summary: 'Fixed', prompt: null, report: null });
      h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });
      expect(h.status(1)).toBe('in-review');

      const second = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Try another way' })), 'second22');
      const child = h.started(h.send({ type: 'child-start', sessionId: second, prompt: 'Review.', harness: 'codex', label: 'Codex' }).actions[0], 'c1short');

      h.act({ type: 'state-observed', sessionId: second, state: 'idle', detail: null });
      expect([h.status(1), h.approval(1)?.state]).toEqual(['running', 'pending']);
      h.act({ type: 'pick-session', workItemId: 1, sessionId: first });
      expect([h.status(1), h.approval(1)?.state]).toEqual(['running', 'pending']);
      h.act({ type: 'state-observed', sessionId: child, state: 'idle', detail: null });
      expect(h.item(1)).toMatchObject({ status: 'in-review', error: null });
    });

    it('blocking on a failed turn of a stopped earlier session a reply resumed', () => {
      const h = new Rig();
      const first = opened(h);

      h.act({ type: 'stop', workItemId: 1, sessionId: first });
      h.act({ type: 'stop-succeeded', sessionId: first, reason: 'operator' });
      expect(h.store.sessions.session(first)).toMatchObject({ state: 'ended', outcome: 'stopped' });

      const second = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Try another way' })), 'second22');

      h.act({ type: 'state-observed', sessionId: second, state: 'idle', detail: null });
      expect(h.status(1)).toBe('running');
      h.act({ type: 'pick-session', workItemId: 1, sessionId: first });
      h.act({ type: 'resumed', sessionId: first, launchId: 'launch-2' });
      h.act({ type: 'state-observed', sessionId: first, state: 'running', detail: null });
      h.act({ type: 'state-observed', sessionId: first, state: 'failed', detail: 'overloaded' });
      expect(h.item(1)).toMatchObject({ status: 'blocked', error: 'The turn failed: overloaded.' });
    });

    it('returning to a review the reply held only once the child the reply started has finished', () => {
      const h = new Rig();
      const session = held(h);
      const child = h.started(h.send({ type: 'child-start', sessionId: session, prompt: 'Review.', harness: 'codex', label: 'Codex' }).actions[0], 'c1short');

      h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
      expect([h.status(1), h.approval(1)?.state]).toEqual(['running', 'pending']);
      // The idle release that ends the parent meanwhile waits too.
      h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });
      expect([h.store.sessions.session(session)!.state, h.status(1), h.approval(1)?.state]).toEqual(['ended', 'running', 'pending']);
      h.act({ type: 'state-observed', sessionId: child, state: 'idle', detail: null });
      expect(h.item(1)).toMatchObject({ status: 'in-review', error: null });
    });
  });
});
