import { groupOf, QUESTION_CARD } from '@volant/domain/list/group';
import { childRefusal } from '../../reports/reportsStore.js';
import { describe, expect, it } from 'vitest';
import type { Session } from '@volant/domain/model';
import { CHILD_COMMANDS, CHILD_START_STATUS, NOT_CURRENT } from '@volant/domain/transitions/sessionCommands';
import type { ChildStartEvent } from '@volant/domain/transitions/sessionCommands';
import type { NewSessionEvent } from '@volant/domain/transitions/adhoc';
import { itemHarness, queueWaits, usedSlots } from '../../../../domain/src/transitions/starts.js';
import { liveSessions, queueRecords, queuedItem } from '../startsStore.js';
import { currentSpans } from '../../conversation/conversation.js';
import { Rig, issue } from '../../flow/test/flowRig.js';

/** A work item running its task session `s1`, with a child session `c1` that `s1` started a minute later. */
function withChild(state: Session['state'] = 'running'): { h: Rig; parent: string } {
  const h = new Rig();
  const [triage] = h.poll(issue('1'));
  const parent = h.started(h.triaged(triage, 'support:defect')[0]);
  const { currentAt: _currentAt, currents: _currents, ...row } = h.store.sessions.session(parent)!;

  h.store.sessions.insertSession({ ...row, id: 'c1', kind: 'child', parentId: parent, shortId: 'c1', nativeSessionId: 'native-c1', launchId: 'launch-c1', state, startedAt: h.now + 60_000, stateAt: h.now + 60_000 });
  h.now += 120_000;

  return { h, parent };
}

const waitsOf = (h: Rig) => queueWaits(queueRecords(h.store, h.settings.sessions.concurrency, h.playbooks, {}), queuedItem(h.store, h.item(1), itemHarness(h.settings, h.playbooks, h.item(1))), h.now);

describe('child sessions', () => {
  it('keep the parent the current session, however late they start, and take no slot', () => {
    const { h, parent } = withChild();

    expect(h.store.sessions.sessionsFor(1).map((one) => one.id)).toEqual(['c1', parent]);
    expect(liveSessions(h.store).map((one) => [one.id, one.item.latest.id])).toEqual([
      [parent, parent],
      ['c1', parent],
    ]);
    expect(usedSlots(liveSessions(h.store))).toBe(1);
  });

  it("are not released at their turn's end, as a replaced session is, and are once the work item is done", () => {
    const { h } = withChild();

    expect(h.act({ type: 'state-observed', sessionId: 'c1', state: 'idle', detail: null })).toEqual([]);
    expect(h.store.sessions.session('c1')).toMatchObject({ state: 'idle', releasing: false });

    expect(h.act({ type: 'mark-done', workItemId: 1 })).toContainEqual(expect.objectContaining({ type: 'stop-session', sessionId: 'c1', reason: 'release' }));
  });

  it("do not hold their work item's next start while in a turn, as its own earlier session does", () => {
    const { h, parent } = withChild();

    expect(waitsOf(h)).toEqual([{ kind: 'session', sessionId: parent, shortId: 'abc12345' }]);

    h.act({ type: 'state-observed', sessionId: parent, state: 'idle', detail: null });
    expect(waitsOf(h)).toEqual([]);
  });

  it("have no time they became current, so the parent's span stays open for the artifacts it announces", () => {
    const { h, parent } = withChild();

    expect(h.store.sessions.session('c1')!.currents).toEqual([]);
    expect(currentSpans(h.store.sessions.sessionsFor(1)).get(parent)).toEqual([{ from: h.store.sessions.session(parent)!.currentAt }]);
  });

  it('wait on their own usage limit while the work item is open, leaving the work item as it was', () => {
    const { h } = withChild('idle');

    h.act({ type: 'limit-found', sessionId: 'c1', limit: { kind: 'usage', window: null, resetsAt: h.now + 3_600_000, exact: true, cli: false, message: null } });
    expect(h.store.sessions.session('c1')!.rateLimit).toMatchObject({ kind: 'usage', resetsAt: h.now + 3_600_000 });
    expect(h.status(1)).toBe('running');
  });

  it('end on a stop, from the page or their parent, leaving the work item running with its parent', () => {
    const { h, parent } = withChild();

    h.act({ type: 'stop', workItemId: 1, sessionId: 'c1' });
    h.act({ type: 'stop-succeeded', sessionId: 'c1', reason: 'operator' });
    expect(h.store.sessions.session('c1')).toMatchObject({ state: 'ended', outcome: 'stopped' });
    expect(h.status(1)).toBe('running');
    expect(h.store.sessions.session(parent)!.state).not.toBe('ended');
  });

  it('take a reply from the page without becoming current', () => {
    const { h, parent } = withChild('idle');

    expect(h.send({ type: 'pick-session', workItemId: 1, sessionId: 'c1' })).toMatchObject({ refused: null, actions: [] });
    expect(h.store.sessions.sessionsFor(1).at(-1)?.id).toBe(parent);
  });
});

describe('a turn a restart cut off, as the roster read reports it', () => {
  const cut = (sessionId: string) => ({ type: 'roster' as const, sessions: [{ sessionId, state: 'failed' as const, detail: 'The turn was interrupted.' }], checked: [sessionId] });

  it("blocks a task's work item with why, and fails a child without settling its parent's", () => {
    const { h, parent } = withChild();

    h.store.results.openFor('c1', parent, 0, h.now);
    h.act(cut('c1'));
    expect(h.store.sessions.session('c1')).toMatchObject({ state: 'failed', stateDetail: 'The turn was interrupted.' });
    expect(h.status(1)).toBe('running');
    h.act(cut(parent));
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: expect.stringContaining('The turn was interrupted.') });
  });
});

describe('a work item with a child session settles', () => {
  it("once its child's turn ends, not at its parent's turn end while the child runs", () => {
    const { h, parent } = withChild();

    h.act({ type: 'state-observed', sessionId: parent, state: 'idle', detail: null });
    expect(h.status(1)).toBe('running');
    // The turn end the parent's was: its playbook offers done, which it did not report.
    h.act({ type: 'state-observed', sessionId: 'c1', state: 'idle', detail: null });
    expect(h.status(1)).toBe('blocked');
  });

  it("not at its child's turn end while a result for the parent is open or waits for delivery, which starts the parent's next turn", () => {
    const { h, parent } = withChild();

    h.store.results.openFor('c1', parent, 0, h.now);
    h.act({ type: 'state-observed', sessionId: parent, state: 'idle', detail: null });
    h.act({ type: 'state-observed', sessionId: 'c1', state: 'idle', detail: null });
    expect(h.status(1)).toBe('running');

    const result = h.store.results.open('c1')!;

    h.store.results.freeze(result.id, 'done', 'Done.', null, h.now);
    h.act({ type: 'state-observed', sessionId: parent, state: 'running', detail: null });
    expect(h.status(1)).toBe('running');
    h.store.results.claim(result.id, h.now);
    h.act({ type: 'state-observed', sessionId: parent, state: 'idle', detail: null });
    expect(h.status(1)).toBe('blocked');
  });

  it("blocks on its parent's failure at once, and never waits on a child's lettered questions, which go to its parent", () => {
    const { h, parent } = withChild();

    // The child asks in its reply; even were its conversation read as a card, its turn end is no card's wait.
    h.questionCards.add('c1');
    h.act({ type: 'state-observed', sessionId: 'c1', state: 'idle', detail: null });
    expect(h.store.sessions.session('c1')).toMatchObject({ state: 'idle', stateDetail: null });
    expect(groupOf({ ...h.item(1), sessions: h.store.sessions.sessionsFor(1), triage: null })).toBe('progress');
    h.act({ type: 'state-observed', sessionId: parent, state: 'failed', detail: 'boom' });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: 'The turn failed: boom.' });
  });

  it("takes the parent's done and review past a question card a child stored before children asked their parent", () => {
    const { h, parent } = withChild();

    h.store.sessions.updateSession('c1', { state: 'idle', stateAt: h.now, stateDetail: QUESTION_CARD });
    expect(groupOf({ ...h.item(1), sessions: h.store.sessions.sessionsFor(1), triage: null })).not.toBe('blocked');
    expect(childRefusal(h.store.sessions, 'review', 1)).toBeNull();
    expect(h.report(parent, { kind: 'done' }).refused).toBeNull();
  });

  it('in progress again when the operator gives a child a new turn after it settled, and settles again at its end; not after a failure', () => {
    const { h, parent } = withChild('idle');

    h.act({ type: 'state-observed', sessionId: parent, state: 'idle', detail: null });
    expect(h.status(1)).toBe('blocked');
    h.act({ type: 'state-observed', sessionId: 'c1', state: 'running', detail: null });
    expect(h.status(1)).toBe('running');
    h.act({ type: 'state-observed', sessionId: 'c1', state: 'idle', detail: null });
    expect(h.status(1)).toBe('blocked');

    // The child's process disappears from the roster mid-turn: its end settles the work item.
    h.act({ type: 'state-observed', sessionId: 'c1', state: 'running', detail: null });
    expect(h.status(1)).toBe('running');
    h.act({ type: 'roster', sessions: [], checked: ['c1'] });
    expect(h.store.sessions.session('c1')!.state).toBe('ended');
    expect(h.store.sessions.session(parent)!.state).toBe('idle');
    expect(h.status(1)).toBe('blocked');

    // A work item its parent's failure blocked stays blocked when the child runs again.
    const failed = withChild('idle');

    failed.h.act({ type: 'state-observed', sessionId: failed.parent, state: 'failed', detail: 'boom' });
    failed.h.act({ type: 'state-observed', sessionId: 'c1', state: 'running', detail: null });
    expect(failed.h.item(1)).toMatchObject({ status: 'blocked', error: 'The turn failed: boom.' });
  });

  it("once a stop ends its last child after the parent's turn end, or a result that never reached the parent lets it", () => {
    const { h, parent } = withChild();

    h.act({ type: 'state-observed', sessionId: parent, state: 'idle', detail: null });
    h.act({ type: 'stop', workItemId: 1, sessionId: 'c1' });
    expect(h.status(1)).toBe('running');
    h.act({ type: 'stop-succeeded', sessionId: 'c1', reason: 'operator' });
    expect(h.status(1)).toBe('blocked');
  });

  it('settles on children-settled once no result for the parent waits', () => {
    const { h, parent } = withChild('idle');

    h.store.results.openFor('c1', parent, 0, h.now);
    h.act({ type: 'state-observed', sessionId: parent, state: 'idle', detail: null });
    h.act({ type: 'children-settled', workItemId: 1 });
    expect(h.status(1)).toBe('running');
    const result = h.store.results.open('c1')!;

    h.store.results.freeze(result.id, 'done', 'Done.', null, h.now);
    h.store.results.claim(result.id, h.now);
    // Its message waits to be typed into the parent.
    h.store.conversations.addMessage({ id: 'm9', sessionId: parent, workItemId: 1, at: h.now, origin: 'typed', text: 'Result.', transcriptUuid: null, provisional: false, withdrawn: false, delivery: 'open', error: null, opId: 'm9', pastedAt: null, fromSession: 'c1' });
    h.store.results.carriedBy(result.id, 'm9');
    h.act({ type: 'children-settled', workItemId: 1 });
    expect(h.status(1)).toBe('running');
    h.store.conversations.updateMessage('m9', { delivery: 'not-sent' });
    h.act({ type: 'children-settled', workItemId: 1 });
    expect(h.status(1)).toBe('blocked');
  });

  it('refuses done from the parent while a child is active, and takes it once it is not', () => {
    const { h, parent } = withChild();

    expect(h.report(parent, { kind: 'done' }).refused).toBe('Stop c1 or let it finish first.');
    h.act({ type: 'state-observed', sessionId: 'c1', state: 'idle', detail: null });
    expect(h.report(parent, { kind: 'done' }).refused).toBeNull();
  });
});

describe("a child session's reports", () => {
  it("records its stage as its own state, never its work item's, and refuses the reports that stay its parent's", () => {
    const h = new Rig();
    const [triage] = h.poll(issue('1'));
    const parent = h.started(h.triaged(triage, 'support:defect')[0]);
    const child = h.started(h.send({ type: 'child-start', sessionId: parent, prompt: 'Review.', harness: 'codex', label: 'Codex' }).actions[0], 'c1short');

    expect(h.report(child, { kind: 'stage', stage: 'Reviewing the diff' }).refused).toBeNull();
    expect(h.store.conversations.latestState(child)?.headline).toBe('Reviewing the diff');
    expect(h.store.conversations.workItemState(1)).toBeNull();
    expect(h.report(child, { kind: 'done' }).refused).toBe("This session's report contract does not offer the done report.");
    expect(h.status(1)).toBe('running');
  });
});

describe('session start', () => {
  const start = (sessionId: string, more: Partial<ChildStartEvent> = {}): ChildStartEvent => ({ type: 'child-start', sessionId, prompt: '[from parent Claude session s1]\nReview the diff.', harness: 'codex', label: 'Codex', ...more });

  it("starts a child in the caller's folder in the harness named, under a child's contract, leaving the work item's status and current session as they were", () => {
    const h = new Rig();
    const [triage] = h.poll(issue('1'));
    const parent = h.started(h.triaged(triage, 'support:defect')[0]);
    const result = h.send(start(parent, { name: 'Finder' }));

    expect(result.refused).toBeNull();
    expect(result.made).toEqual({ workItemId: 1, sessionId: 's2' });
    expect(result.actions).toEqual([
      expect.objectContaining({ type: 'start-session', sessionId: 's2', kind: 'child', harness: 'codex', cwd: h.store.sessions.session(parent)!.cwd, prompt: '[from parent Claude session s1]\nReview the diff.', contract: expect.stringMatching(/your last reply goes to the session that started you\.\n\n## Questions\nWhen you need a decision, end your turn with the question in your reply[^\n]*$/) }),
    ]);
    expect(h.store.sessions.session('s2')).toMatchObject({ kind: 'child', parentId: parent, name: 'Finder', reports: ['stage', 'link'], state: 'starting' });
    expect(h.store.sessions.sessionsFor(1).map((one) => one.id)).toEqual(['s2', parent]);
    expect(h.status(1)).toBe('running');
  });

  it('starts a child in the worktree the server added for it, which the next task session never starts in', () => {
    const h = new Rig();
    const [triage] = h.poll(issue('1'));
    const parent = h.started(h.triaged(triage, 'support:defect')[0]);

    expect(h.send({ ...start(parent), folder: 'D:/repo.worktrees/c-1', worktree: true }).actions).toEqual([expect.objectContaining({ kind: 'child', cwd: 'D:/repo.worktrees/c-1' })]);
    expect(h.store.work.worktreesFor(h.item(1).ticketId)).toEqual([]);
    // The check before git adds the worktree writes nothing.
    expect(h.send({ ...start(parent), worktree: true, check: true })).toMatchObject({ refused: null, actions: [] });
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(2);
    expect(h.send({ ...start(parent), folder: 'D:/repo.worktrees/c-2' }).refused).toMatch(/is not one of this work item's folders/);
  });

  it("refuses a child caller, a replaced parent, a work item that is done, triaging, queued or setting up, a harness that is not Ready, and a folder not the work item's", () => {
    const { h, parent } = withChild();

    expect(h.send(start('c1')).refused).toBe(CHILD_COMMANDS);
    h.unready.set('codex', 'Codex is signed out.');
    expect(h.send(start(parent)).refused).toBe('Codex is signed out.');
    h.unready.clear();
    expect(h.send(start(parent, { folder: 'D:/elsewhere' })).refused).toBe("D:/elsewhere is not one of this work item's folders: give a linked worktree or a folder one of its sessions runs in.");

    for (const status of ['done', 'triaging', 'queued', 'setup'] as const) {
      h.store.work.updateWorkItem(1, { status });
      expect(h.send(start(parent)).refused).toBe(CHILD_START_STATUS);
    }

    h.store.work.updateWorkItem(1, { status: 'running' });
    const { currentAt: _currentAt, currents: _currents, ...row } = h.store.sessions.session(parent)!;
    h.store.sessions.insertSession({ ...row, id: 's9', startedAt: h.now });
    expect(h.send(start(parent)).refused).toBe(NOT_CURRENT);
    expect(h.send(start('s9', { folder: h.store.sessions.session(parent)!.cwd })).refused).toBeNull();
  });
});

describe('session new', () => {
  const made = (h: Rig, by: string, more: Partial<NewSessionEvent> = {}) =>
    h.send({ type: 'new-session', by, repoRoot: h.store.sessions.session(by)!.cwd, harness: 'codex', prompt: 'Port the importer.', attachPrompt: () => '[from Claude session s1 · Issue 1]\nPort the importer.', ...more });

  it("makes a running session work item in the caller's project and folder, titled from the message, whose current task session gets the message under the sender's line", () => {
    const h = new Rig();
    const [triage] = h.poll(issue('1'));
    const parent = h.started(h.triaged(triage, 'support:defect')[0]);
    const result = made(h, parent);

    expect(result.refused).toBeNull();
    expect(result.made).toEqual({ workItemId: 2, sessionId: 's2' });
    expect(result.actions).toEqual([expect.objectContaining({ type: 'start-session', sessionId: 's2', workItemId: 2, kind: 'task', harness: 'codex', cwd: h.store.sessions.session(parent)!.cwd, prompt: '[from Claude session s1 · Issue 1]\nPort the importer.' })]);
    expect(h.store.sessions.session('s2')).toMatchObject({ kind: 'task', parentId: null });
    expect(h.item(2)).toMatchObject({ status: 'running', playbook: null });
    const ticket = h.store.work.ticket(h.item(2).ticketId)!;
    expect(ticket).toMatchObject({ source: 'adhoc', title: 'Port the importer', project: h.store.work.ticket(h.item(1).ticketId)!.project });
    // The caller's work item is untouched.
    expect(h.store.sessions.sessionsFor(1).map((one) => one.id)).toEqual([parent]);
    expect(h.status(1)).toBe('running');

    // The session made it, and both work items' History record the message, as SessionCommands.newItem sends them; the page's New session stays the operator's.
    h.send({ type: 'session-messaged', sessionId: parent, sent: true, other: 'Codex session s2', title: 'Port the importer' });
    h.send({ type: 'session-messaged', sessionId: 's2', sent: false, other: 'Claude session s1', title: 'Issue 1' });
    h.send({ type: 'new-session', repoRoot: 'D:/scratch', prompt: 'Tidy up.' });
    const log = (ticketId: number) => h.store.ticketHistory(ticketId)!.events.filter((event) => event.type === 'new-session' || event.type === 'session-messaged').map((event) => [event.type, event.actor, event.fact]);

    expect(log(ticket.id)).toEqual([
      ['new-session', 'session', { type: 'session-opened' }],
      ['session-messaged', 'session', { type: 'message-got', other: 'Claude session s1', title: 'Issue 1' }],
    ]);
    expect(log(h.item(1).ticketId)).toEqual([['session-messaged', 'session', expect.objectContaining({ other: 'Codex session s2', title: 'Port the importer' })]]);
    expect(log(h.item(3).ticketId)).toEqual([['new-session', 'operator', { type: 'session-opened' }]]);
  });

  it("titles it with the title given, on one line and cut at 72 characters, which its session's title report does not replace and a name given in the harness does", () => {
    const h = new Rig();
    const [triage] = h.poll(issue('1'));
    const parent = h.started(h.triaged(triage, 'support:defect')[0]);
    const title = () => h.store.work.ticket(h.item(2).ticketId)!.title;

    made(h, parent, { title: '  Port the\n importer  ' });
    expect(title()).toBe('Port the importer');
    expect(h.item(2).titleOrigin).toBe('session');

    expect(h.report('s2', { kind: 'title', title: 'Importer port plan' }).refused).toBeNull();
    expect(title()).toBe('Port the importer');
    h.send({ type: 'conversation-title', workItemId: 2, sessionId: 's2', text: 'Importer v2', origin: 'harness-manual' });
    expect(title()).toBe('Importer v2');

    made(h, parent, { title: `${'word '.repeat(20)}end` });
    expect(h.store.work.ticket(h.item(3).ticketId)!.title).toBe('word '.repeat(14).trim());
    // A blank title falls back to the message's.
    made(h, parent, { title: ' ' });
    expect(h.store.work.ticket(h.item(4).ticketId)!.title).toBe('Port the importer');
    expect(h.item(4).titleOrigin).toBe('generated');

    // A title given that reads as New session's placeholder stays through the operator's next message and its session's title report.
    made(h, parent, { title: 'New session' });
    h.send({ type: 'conversation-title', workItemId: 5, text: 'Check the importer logs.' });
    expect(h.report('s5', { kind: 'title', title: 'Importer logs' }).refused).toBeNull();
    expect([h.store.work.ticket(h.item(5).ticketId)!.title, h.item(5).titleOrigin]).toEqual(['New session', 'session']);
  });

  it("makes it in the caller's own project, whichever project Settings lists first, and in a linked worktree of the caller's work item when named", () => {
    const h = new Rig();
    const [triage] = h.poll(issue('1'));
    const parent = h.started(h.triaged(triage, 'support:defect')[0]);
    const ticketId = h.item(1).ticketId;

    h.store.work.updateTicket(ticketId, { project: 'widgets' });
    h.store.work.linkWorktree({ ticketId, path: 'D:/git/widgets-wt/1-fix', branch: '1-fix', linkedBy: 'report', linkedAt: h.now });
    const result = made(h, parent, { repoRoot: 'D:/git/widgets-wt/1-fix' });

    expect(result.actions).toEqual([expect.objectContaining({ type: 'start-session', workItemId: 2, cwd: 'D:/git/widgets-wt/1-fix' })]);
    expect(h.store.work.ticket(h.item(2).ticketId)).toMatchObject({ project: 'widgets', repoRoot: 'D:/git/widgets-wt/1-fix' });
  });

  it('keeps the work item it made, failed with why, when its session cannot start, and answers no session', () => {
    const h = new Rig();
    const [triage] = h.poll(issue('1'));
    const parent = h.started(h.triaged(triage, 'support:defect')[0]);

    (h.settings as { harnesses: Record<string, Record<string, unknown>> }).harnesses = { ...h.settings.harnesses, codex: { ...h.settings.harnesses['codex'], model: '' } };
    const result = made(h, parent);

    expect(result).toMatchObject({ refused: null, made: { workItemId: 2 }, actions: [] });
    expect(result.made).not.toHaveProperty('sessionId');
    expect(h.item(2)).toMatchObject({ status: 'failed', error: expect.stringMatching(/^No model is chosen/) });
  });

  it("refuses, making nothing, a child caller, a replaced session, a work item that is done, triaging, queued or setting up, a harness that is not Ready, and a folder not the caller's work item's", () => {
    const { h, parent } = withChild();
    const items = () => h.store.work.workItems(100).length;
    const before = items();

    expect(made(h, 'c1').refused).toBe(CHILD_COMMANDS);
    h.unready.set('codex', 'Codex is signed out.');
    expect(made(h, parent).refused).toBe('Codex is signed out.');
    h.unready.clear();
    expect(made(h, parent, { repoRoot: 'D:/elsewhere' }).refused).toBe("D:/elsewhere is not one of this work item's folders: give a linked worktree or a folder one of its sessions runs in.");

    for (const status of ['done', 'triaging', 'queued', 'setup'] as const) {
      h.store.work.updateWorkItem(1, { status });
      expect(made(h, parent).refused).toBe(CHILD_START_STATUS);
    }

    h.store.work.updateWorkItem(1, { status: 'running' });
    const { currentAt: _currentAt, currents: _currents, ...row } = h.store.sessions.session(parent)!;
    h.store.sessions.insertSession({ ...row, id: 's9', startedAt: h.now });
    expect(made(h, parent).refused).toBe(NOT_CURRENT);
    expect(items()).toBe(before);
  });
});
