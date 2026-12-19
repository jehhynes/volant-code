import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { MESSAGES } from '../flow.js';
import { groupOf, holdsSlot, markOf, QUESTION_CARD, waitsOnQuestion } from '../../../../domain/src/list/group.js';
import { sessionViewOf } from '../../../../domain/src/harnesses/harness.js';
import { HARNESSES, heldRecord, threadRecord } from '../../../../domain/src/harnesses/test/harnesses.js';
import { Rig, issue, playbooks, settings } from './flowRig.js';

/** Starts the action's session as a Code Mode session held in the terminal holder. */
function held(h: Rig, action: FlowAction | undefined): string {
  if (action?.type !== 'start-session') {
    throw new Error(`Expected a start-session action, got ${JSON.stringify(action)}`);
  }

  h.store.sessions.updateSession(action.sessionId, { harnessRecord: heldRecord(true) });
  h.act({ type: 'session-started', sessionId: action.sessionId, nativeSessionId: `${action.sessionId}-native`, shortId: `${action.sessionId}-short`, launchId: 'launch-1' });

  return action.sessionId;
}

/** A held task session of a playbook: `dev:question` offers approval, so a turn without a card blocks; `dev:read` offers neither, so it finishes. */
function heldTask(h: Rig, playbook = 'dev:question'): string {
  const [triage] = h.poll(issue('7'));

  h.triaged(triage, playbook);

  return held(h, h.act({ type: 'start', workItemId: 1 })[0]);
}

const rig = (patch: Parameters<typeof settings>[0] = { harnesses: { claude: { codeMode: true } } }) => new Rig({ settings: settings(patch), playbooks: playbooks(undefined, { 'dev:read': { description: 'Read it', template: 'Read {{ticket.title}}.' } }) });

/** The row's view of the work item, as the list groups and marks it, with each session as its harness shows it. */
function row(h: Rig) {
  return { ...h.item(1), sessions: h.store.sessions.sessionsFor(1).map((session) => ({ ...session, view: sessionViewOf(HARNESSES, session) })), triage: null, approvalSends: false, approval: null };
}

describe('a turn that ends with an unanswered question card', () => {
  it('leaves the work item running with the Answer a question mark in Blocked on you, holding no slot, until the next message runs a turn', () => {
    const h = rig();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    h.questionCards.add(id);
    expect(h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null })).toEqual([]);

    expect(h.store.sessions.session(id)).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    expect(h.item(1)).toMatchObject({ status: 'running', error: null, readyAt: null });
    expect(waitsOnQuestion(row(h))).toBe(true);
    expect(groupOf(row(h))).toBe('blocked');
    expect(markOf(row(h))).toBe('question');
    expect(holdsSlot(row(h))).toBe(false);

    // The operator's answer is a message, which starts a turn.
    h.questionCards.delete(id);
    h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    expect(h.store.sessions.session(id)).toMatchObject({ state: 'running', stateDetail: null });
    expect(markOf(row(h))).toBe('running');
    expect(holdsSlot(row(h))).toBe(true);

    // A turn that then ends without a card settles as before: this playbook offers approval, so it blocks.
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(h.store.sessions.session(id)).toMatchObject({ state: 'idle', stateDetail: null });
    expect(h.status(1)).toBe('blocked');
    h.store.close();
  });

  it('keeps a work item that would finish from becoming finished, so it never counts as ready', () => {
    const h = rig();
    const id = heldTask(h, 'dev:read');

    h.questionCards.add(id);
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'running', readyAt: null });
    expect(markOf(row(h))).toBe('question');

    // The card was answered while no turn ran, as when a later read finds the message; the next idle reading settles the turn.
    h.questionCards.delete(id);
    h.act({ type: 'roster', sessions: [{ sessionId: id, state: 'idle', detail: null }] });
    expect(h.store.sessions.session(id)?.stateDetail).toBeNull();
    expect(h.status(1)).toBe('finished');
    h.store.close();
  });

  it('waits the same way for a Codex app-server session', () => {
    const h = rig({ harness: 'codex' });
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:read');
    const start = h.act({ type: 'start', workItemId: 1 })[0] as Extract<FlowAction, { type: 'start-session' }>;
    h.act({ type: 'session-started', sessionId: start.sessionId, nativeSessionId: 'thread-1', shortId: 'thread-1' });
    expect(h.store.sessions.session(start.sessionId)?.harnessRecord).toEqual(threadRecord(null));

    h.questionCards.add(start.sessionId);
    h.act({ type: 'state-observed', sessionId: start.sessionId, state: 'idle', detail: null });
    expect(h.status(1)).toBe('running');
    expect(markOf(row(h))).toBe('question');
    h.store.close();
  });

  it('settles once a child finishes after the idle release ended a parent that asked in a card, clearing the card as a roster loss does', () => {
    const h = rig();
    const parent = heldTask(h);
    const child = h.started(h.send({ type: 'child-start', sessionId: parent, prompt: 'Review.', harness: 'codex', label: 'Codex' }).actions[0], 'c1short');

    h.questionCards.add(parent);
    h.act({ type: 'state-observed', sessionId: parent, state: 'idle', detail: null });
    expect([h.store.sessions.session(parent)?.stateDetail, h.status(1)]).toEqual([QUESTION_CARD, 'running']);
    h.act({ type: 'stop-succeeded', sessionId: parent, reason: 'release' });
    expect(h.store.sessions.session(parent)).toMatchObject({ state: 'ended', stateDetail: null });
    expect(h.status(1)).toBe('running');

    // The child's end settles it as a run that ended without its report: dev:question offers review.
    h.act({ type: 'state-observed', sessionId: child, state: 'idle', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: 'The session finished its turn without reporting review.' });
  });

  it('settles as before for a report, an unassigned ticket, or a server that reads no cards, and waits on a session work item\'s card too', () => {
    // A session work item, open between turns, waits on its card's answer.
    const standalone = rig();
    const conversation = standalone.act({ type: 'new-session', repoRoot: 'D:/folder' })[0] as Extract<FlowAction, { type: 'start-session' }>;
    standalone.act({ type: 'session-started', sessionId: conversation.sessionId, nativeSessionId: 'n', shortId: 'n-short', launchId: 'launch-1' });
    standalone.questionCards.add(conversation.sessionId);
    standalone.act({ type: 'state-observed', sessionId: conversation.sessionId, state: 'running', detail: null });
    standalone.act({ type: 'state-observed', sessionId: conversation.sessionId, state: 'idle', detail: null });
    expect(standalone.store.sessions.session(conversation.sessionId)?.stateDetail).toBe(QUESTION_CARD);
    expect([standalone.status(1), markOf({ ...row(standalone), session: true })]).toEqual(['running', 'question']);
    standalone.store.close();

    // A review report decides the turn.
    const approved = rig();
    const asked = heldTask(approved);
    approved.questionCards.add(asked);
    approved.report(asked, { kind: 'review', prompt: '/publish', summary: 'Posts it.', report: null });
    approved.act({ type: 'state-observed', sessionId: asked, state: 'idle', detail: null });
    expect(approved.status(1)).toBe('in-review');
    expect(approved.store.sessions.session(asked)?.stateDetail).toBeNull();
    approved.store.close();

    // A ticket that left the assigned state during the turn is done when it ends.
    const unassigned = rig();
    const left = heldTask(unassigned);
    unassigned.questionCards.add(left);
    unassigned.poll(issue('7', false));
    unassigned.act({ type: 'state-observed', sessionId: left, state: 'idle', detail: null });
    expect(unassigned.status(1)).toBe('done');
    unassigned.store.close();

    // A server that reads no cards leaves the rule as it was.
    const none = rig();
    const plain = heldTask(none);
    none.act({ type: 'state-observed', sessionId: plain, state: 'idle', detail: null });
    expect(none.status(1)).toBe('blocked');
    none.store.close();
  });

  it('settles the work item when the held session ends while it waits on the answer', () => {
    const h = rig();
    const id = heldTask(h, 'dev:read');

    h.questionCards.add(id);
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    h.act({ type: 'session-ended', sessionId: id, cause: MESSAGES.holderStopped });

    expect(h.store.sessions.session(id)).toMatchObject({ state: 'ended', stateDetail: null, outcome: null });
    expect(h.status(1)).toBe('finished');
    expect(waitsOnQuestion(row(h))).toBe(false);
    h.store.close();
  });
});
