import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { MESSAGES } from '../flow.js';
import { groupOf, holdsSlot, markOf, needsYou, QUESTION_CARD, turnOf, waitsOnQuestion } from '../../../../domain/src/list/group.js';
import { newlyNeeding } from '../../alerts/needs.js';
import type { Snapshot } from '../../read-model/snapshot.js';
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
  /** A session work item from New session, held, whose first turn ran and ended on a question card. */
  function asking(): { h: Rig; id: string } {
    const h = rig();
    const start = h.act({ type: 'new-session', repoRoot: 'D:/folder' })[0] as Extract<FlowAction, { type: 'start-session' }>;
    const id = held(h, start);

    h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    h.questionCards.add(id);
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });

    return { h, id };
  }

  /** The row of a session work item, and as the needs-you rules read it, with its unsnoozed ticket. */
  const own = (h: Rig) => ({ ...row(h), session: true });
  const needing = (h: Rig) => ({ ...own(h), ticket: { snoozed: false } });

  it('puts a session work item in Blocked on you on the operator\'s turn, alerting once, until the card is settled', () => {
    const { h, id } = asking();

    expect(h.store.sessions.session(id)).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    expect(h.item(1)).toMatchObject({ status: 'running', readyAt: null });
    expect([groupOf(own(h)), markOf(own(h)), turnOf(own(h)), needsYou(needing(h)), holdsSlot(own(h))]).toEqual(['blocked', 'question', 'operator', true, false]);

    // The alert goes once: on the change from running to waiting, not again while the card stays open.
    const snapshot = (item: object) => ({ workItems: [item] }) as unknown as Snapshot;
    const runningRow = { ...needing(h), sessions: own(h).sessions.map((one) => ({ ...one, state: 'running' as const, stateDetail: null })) };
    expect(newlyNeeding(snapshot(runningRow), snapshot(needing(h)))).toHaveLength(1);
    expect(newlyNeeding(snapshot(needing(h)), snapshot(needing(h)))).toHaveLength(0);

    // The last card dismissed while idle: the flow runner's questionsSettled sends this idle marker.
    h.questionCards.delete(id);
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(h.store.sessions.session(id)?.stateDetail).toBeNull();
    expect([groupOf(own(h)), markOf(own(h)), turnOf(own(h))]).toEqual(['progress', 'idle', null]);

    // A reply's turn that ends without a card leaves it with no turn too.
    h.questionCards.add(id);
    h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    expect(h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null })).toEqual([]);
    expect(turnOf(own(h))).toBe('operator');
    h.questionCards.delete(id);
    h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    expect(turnOf(own(h))).toBe('agent');
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect([h.status(1), markOf(own(h)), turnOf(own(h))]).toEqual(['running', 'idle', null]);
    h.store.close();
  });

  it.each(['release', 'holder loss'] as const)('keeps a session work item on the operator\'s turn when its session ends by %s while it waits on a card', (end) => {
    const { h, id } = asking();

    if (end === 'release') {
      h.act({ type: 'idle-release', sessionId: id });
      h.act({ type: 'stop-succeeded', sessionId: id, reason: 'release', shortId: `${id}-short` });
    } else {
      h.act({ type: 'session-ended', sessionId: id, cause: MESSAGES.holderStopped });
    }

    expect(h.store.sessions.session(id)?.state).toBe('ended');
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: null, readyAt: null });
    expect([groupOf(own(h)), markOf(own(h)), turnOf(own(h))]).toEqual(['blocked', 'blocked', 'operator']);

    // A reply resumes it and runs a turn; a later card puts it back in Blocked on you, not Ready for review.
    h.act({ type: 'resumed', sessionId: id, launchId: 'launch-2' });
    h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'running', readyAt: null });
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect([groupOf(own(h)), markOf(own(h)), turnOf(own(h))]).toEqual(['blocked', 'question', 'operator']);
    h.store.close();
  });

  it('leaves a session work item whose session ends without a card open, with no turn', () => {
    const { h, id } = asking();

    h.questionCards.delete(id);
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    h.act({ type: 'session-ended', sessionId: id, cause: MESSAGES.holderStopped });
    expect([h.status(1), markOf(own(h)), turnOf(own(h))]).toEqual(['running', 'idle', null]);
    h.store.close();
  });

  it('blocks a playbook work item with no error when its session is released while it waits on a card', () => {
    const h = rig();
    const id = heldTask(h);

    h.questionCards.add(id);
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });

    h.act({ type: 'idle-release', sessionId: id });
    h.act({ type: 'stop-succeeded', sessionId: id, reason: 'release', shortId: `${id}-short` });
    expect(h.store.sessions.session(id)?.state).toBe('ended');
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: null });
    h.store.close();
  });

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
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: null });
  });

  it("keeps a session work item on the operator's turn when its parent ends on an open card while a child works", () => {
    const h = rig();
    const start = h.act({ type: 'new-session', repoRoot: 'D:/folder' })[0] as Extract<FlowAction, { type: 'start-session' }>;
    const parent = held(h, start);
    const child = h.started(h.send({ type: 'child-start', sessionId: parent, prompt: 'Review.', harness: 'codex', label: 'Codex' }).actions[0], 'c1short');
    const own = () => ({ ...row(h), session: true });

    h.questionCards.add(parent);
    h.act({ type: 'state-observed', sessionId: parent, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: parent, reason: 'release' });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: null });

    // The child's end leaves it blocked, so the unanswered card stays the operator's turn.
    h.act({ type: 'state-observed', sessionId: child, state: 'idle', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: null });
    expect([groupOf(own()), turnOf(own())]).toEqual(['blocked', 'operator']);
    h.store.close();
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
