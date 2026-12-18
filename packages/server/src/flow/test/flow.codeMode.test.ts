import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { MESSAGES } from '../flow.js';
import { itemHarness } from '../../../../domain/src/transitions/starts.js';
import { launchOptions } from '../../../../domain/src/transitions/sessionStart.js';
import { Rig, issue, playbooks, settings } from './flowRig.js';
import { harnessSettings, STUB_HARNESSES, heldRecord, threadRecord } from '../../../../domain/src/harnesses/test/harnesses.js';

function only<T extends FlowAction['type']>(actions: FlowAction[], type: T): Extract<FlowAction, { type: T }> {
  expect(actions.map((action) => action.type)).toEqual([type]);

  return actions[0] as Extract<FlowAction, { type: T }>;
}

/** Marks the action's session as a Code Mode session held in the terminal holder, as `sessions.codeMode` does at its start, and starts it. */
function held(h: Rig, action: FlowAction | undefined, launchId = 'launch-1'): string {
  if (action?.type !== 'start-session') {
    throw new Error(`Expected a start-session action, got ${JSON.stringify(action)}`);
  }

  h.store.sessions.updateSession(action.sessionId, { harnessRecord: heldRecord(true) });
  h.act({ type: 'session-started', sessionId: action.sessionId, nativeSessionId: `${action.sessionId}-native-uuid`, shortId: `${action.sessionId}-short`, launchId });

  return action.sessionId;
}

const release = (sessionId: string) => ({ type: 'stop-session', sessionId, harness: 'claude', shortId: `${sessionId}-short`, reason: 'release' });

/** A held task session of an approval playbook, started by Start. */
function heldTask(h: Rig): string {
  const [triage] = h.poll(issue('7'));

  h.triaged(triage, 'dev:question');

  return held(h, h.act({ type: 'start', workItemId: 1 })[0]);
}

/** A held setup session of a playbook that needs a worktree. */
function heldSetup(h: Rig): string {
  const [triage] = h.poll(issue('15619'));

  return held(h, h.triaged(triage, 'dev:develop')[0]);
}

describe('sessions.codeMode', () => {
  const adhoc = (h: Rig, prompt = 'Write hello.txt') => only(h.act({ type: 'adhoc', prompt, repoRoot: 'D:/scratch', start: true }), 'start-session');

  it('starts a held Claude session without Code Mode while it is off, with its Claude session ID and launch stored before the start', () => {
    const h = new Rig();
    const start = adhoc(h);

    expect(start).toMatchObject({ harness: 'claude', harnessRecord: heldRecord(false), nativeSessionId: 'uuid-1', launchId: 'uuid-2' });
    expect(h.store.sessions.session(start.sessionId)).toMatchObject({ harnessRecord: heldRecord(false), nativeSessionId: 'uuid-1', launchId: 'uuid-2', state: 'starting' });
  });

  it('starts a Code Mode session with its Claude session ID and launch stored before the start while it is on', () => {
    const h = new Rig({ settings: settings({ harnesses: { claude: { codeMode: true } } }) });
    const start = adhoc(h);

    expect(start).toMatchObject({ harness: 'claude', harnessRecord: heldRecord(true), nativeSessionId: 'uuid-1', launchId: 'uuid-2' });
    expect(h.store.sessions.session(start.sessionId)).toMatchObject({ harnessRecord: heldRecord(true), nativeSessionId: 'uuid-1', launchId: 'uuid-2', shortId: null, state: 'starting' });
  });

  it('starts setup and task sessions of a playbook in Code Mode', () => {
    const h = new Rig({ settings: settings({ harnesses: { claude: { codeMode: true } } }) });
    const [triage] = h.poll(issue('15619'));
    const setup = only(h.triaged(triage, 'dev:develop'), 'start-session');

    expect(setup).toMatchObject({ kind: 'setup', harnessRecord: heldRecord(true), nativeSessionId: 'uuid-1', launchId: 'uuid-2' });
  });

  it('drops the IDs of a start that failed, so the session cannot be resumed', () => {
    const h = new Rig({ settings: settings({ harnesses: { claude: { codeMode: true } } }) });
    const start = adhoc(h);

    h.act({ type: 'session-start-failed', sessionId: start.sessionId, message: 'Claude could not start.' });

    expect(h.store.sessions.session(start.sessionId)).toMatchObject({ state: 'ended', outcome: 'failed', harnessRecord: heldRecord(true), nativeSessionId: null, launchId: null, shortId: null });
    expect(h.item(1)).toMatchObject({ status: 'failed', error: 'Claude could not start.' });
  });

  it('starts Codex through app-server independently of Claude Code Mode', () => {
    const h = new Rig({ settings: settings({ harness: 'codex', harnesses: { claude: { codeMode: true } } }) });
    const start = adhoc(h);

    expect(start.harness).toBe('codex');
    expect(start.harnessRecord).toEqual(threadRecord(null));
    expect(h.store.sessions.session(start.sessionId)).toMatchObject({ harnessRecord: threadRecord(null), nativeSessionId: null, launchId: 'uuid-1' });
  });

  it('changes only later starts, so a session keeps the mode it started in', () => {
    const h = new Rig({ settings: settings({ sessions: { concurrency: 2 }, harnesses: { claude: { codeMode: true } } }) });
    const first = held(h, adhoc(h, 'First'), 'uuid-2');

    h.settings = settings({ sessions: { concurrency: 2 }, harnesses: { claude: { codeMode: false } } });
    const second = adhoc(h, 'Second');

    expect(second).toMatchObject({ harnessRecord: heldRecord(false) });
    expect(h.store.sessions.session(first)).toMatchObject({ harnessRecord: heldRecord(true), launchId: 'uuid-2' });
    expect(h.store.sessions.session(second.sessionId)).toMatchObject({ harnessRecord: heldRecord(false) });
  });
});

describe('Code Mode sessions in the flow', () => {
  it('records the launch of a started session', () => {
    const h = new Rig();
    const id = heldTask(h);

    expect(h.store.sessions.session(id)).toMatchObject({ harnessRecord: heldRecord(true), launchId: 'launch-1', nativeSessionId: `${id}-native-uuid`, state: 'running' });
  });

  it('keeps a held task session running after its turn, unlike a Claude background session', () => {
    const h = new Rig();
    const id = heldTask(h);

    expect(h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null })).toEqual([]);
    expect(h.store.sessions.session(id)).toMatchObject({ state: 'idle', released: false, releasing: false });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.turnEndedWithoutApproval });
  });

  it('asks to release a held setup session after its turn, which its harness ends later, and starts the task once a worktree is linked', () => {
    const h = new Rig();
    const setup = heldSetup(h);

    h.report(setup, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });

    const actions = h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null });

    expect(actions).toHaveLength(2);
    expect(actions[0]).toEqual(release(setup));
    expect(actions[1]).toMatchObject({ type: 'start-session', kind: 'task', cwd: 'D:/git/widgets-wt/15619' });
    expect(h.store.sessions.session(setup)).toMatchObject({ state: 'idle', released: false, releasing: true, outcome: 'done' });
    expect(h.status(1)).toBe('running');
  });

  it('leaves a held setup whose turn ended without a worktree in setup, and fails it once its release ends its process', () => {
    const h = new Rig();
    const setup = heldSetup(h);

    expect(h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null })).toEqual([release(setup)]);
    expect(h.status(1)).toBe('setup');

    h.act({ type: 'stop-succeeded', sessionId: setup, reason: 'release', shortId: `${setup}-short` });
    expect(h.item(1)).toMatchObject({ status: 'failed', error: MESSAGES.setupWithoutWorktree });
  });

  it('asks to release a held session when its work item becomes done after its turn, and at the turn end of one in a turn, leaving it running', () => {
    const h = new Rig();
    const idle = heldTask(h);

    h.act({ type: 'state-observed', sessionId: idle, state: 'idle', detail: null });
    expect(h.act({ type: 'mark-done', workItemId: 1 })).toEqual([release(idle)]);
    expect(h.store.sessions.session(idle)).toMatchObject({ state: 'idle', releasing: true, released: false });

    const other = new Rig();
    const running = heldTask(other);

    expect(other.act({ type: 'mark-done', workItemId: 1 })).toEqual([]);
    expect(other.act({ type: 'state-observed', sessionId: running, state: 'idle', detail: null })).toEqual([release(running)]);
  });

  it('asks to release an older held session, leaving it running, when a newer session of its work item starts', () => {
    const h = new Rig();
    const first = heldTask(h);

    h.report(first, { kind: 'approval', prompt: '/publish 7', summary: 'Post the answer', report: null });
    h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });

    const actions = h.act({ type: 'approve', workItemId: 1 });

    expect(actions).toHaveLength(2);
    expect(actions[0]).toEqual(release(first));
    expect(actions[1]).toMatchObject({ type: 'start-session', kind: 'task', prompt: expect.stringContaining('/publish 7') });
    expect(h.store.sessions.session(first)).toMatchObject({ state: 'idle', releasing: true, released: false });
  });

  it("asks to release an older held session whose turn ended when a newer session's done report makes the work item done", () => {
    const h = new Rig();
    const first = heldTask(h);

    h.report(first, { kind: 'approval', prompt: '/publish 7', summary: 'Post the answer', report: null });
    h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });

    const second = held(h, h.act({ type: 'approve', workItemId: 1 })[1], 'launch-2');

    // The first release failed, so the first session is still held and idle.
    h.act({ type: 'stop-failed', sessionId: first, reason: 'release', message: 'The terminal host did not answer.', shortId: `${first}-short` });
    expect(h.store.sessions.session(first)).toMatchObject({ state: 'idle', releasing: false, released: false });

    expect(h.report(second, { kind: 'done' })).toEqual({ actions: [release(first)], refused: null });
    expect(h.item(1)).toMatchObject({ status: 'done', doneReason: 'session' });
    expect(h.store.sessions.session(first)).toMatchObject({ releasing: true, released: false });
    expect(h.store.sessions.session(second)).toMatchObject({ state: 'running', outcome: 'done', releasing: false });
  });

  it('leaves an idle-limit end that waits for a terminal to its harness when a new turn starts, asking for no second end at its next turn end', () => {
    const h = new Rig();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    h.act({ type: 'idle-release', sessionId: id });
    expect(h.store.sessions.session(id)).toMatchObject({ releasing: true, released: false });

    expect(h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null })).toEqual([]);
    expect(h.store.sessions.session(id)).toMatchObject({ releasing: true, released: false });
    expect(h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null })).toEqual([]);
  });

  it('keeps a held session held when its end fails, so the idle limit can end it later', () => {
    const h = new Rig();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    h.act({ type: 'idle-release', sessionId: id });
    h.act({ type: 'stop-failed', sessionId: id, reason: 'release', message: 'The terminal host did not answer.', shortId: `${id}-short` });
    expect(h.store.sessions.session(id)).toMatchObject({ state: 'idle', releasing: false, released: false });
    expect(h.act({ type: 'idle-release', sessionId: id })).toEqual([release(id)]);
  });

  it('ignores a late failed end of a held session that has ended', () => {
    const h = new Rig();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    h.act({ type: 'idle-release', sessionId: id });
    h.act({ type: 'stop-succeeded', sessionId: id, reason: 'release', shortId: `${id}-short` });
    h.act({ type: 'stop-failed', sessionId: id, reason: 'release', message: 'The terminal host did not answer.', shortId: `${id}-short` });
    expect(h.store.sessions.session(id)).toMatchObject({ state: 'ended', released: true, releasing: false });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.turnEndedWithoutApproval });
  });

  it('ends a held session its harness finds idle past the limit once, in a turn or after it', () => {
    const h = new Rig();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(h.act({ type: 'idle-release', sessionId: id })).toEqual([release(id)]);
    expect(h.act({ type: 'idle-release', sessionId: id })).toEqual([]);
    expect(h.item(1).status).toBe('blocked');

    const other = new Rig();
    const running = heldTask(other);

    expect(other.act({ type: 'idle-release', sessionId: running })).toEqual([release(running)]);
  });

  describe('holder loss', () => {
    it('blocks the work item of a session in a turn with the cause, not as a finished run', () => {
      const h = new Rig();
      const id = heldTask(h);

      expect(h.act({ type: 'session-ended', sessionId: id, cause: MESSAGES.holderStopped })).toEqual([]);
      expect(h.store.sessions.session(id)).toMatchObject({ state: 'ended', released: true, outcome: 'failed', outcomeDetail: MESSAGES.holderStopped });
      expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.holderStopped });
    });

    it('blocks a setup in a turn too', () => {
      const h = new Rig();
      const setup = heldSetup(h);

      h.act({ type: 'session-ended', sessionId: setup, cause: MESSAGES.holderStopped });
      expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.holderStopped });
    });

    it('leaves the work item of a session whose turn had ended as it was', () => {
      const h = new Rig();
      const id = heldTask(h);

      h.report(id, { kind: 'approval', prompt: '/publish 7', summary: 'Post the answer', report: null });
      h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
      h.act({ type: 'session-ended', sessionId: id, cause: MESSAGES.holderStopped });
      expect(h.store.sessions.session(id)).toMatchObject({ state: 'ended', released: true, outcome: null });
      expect(h.item(1)).toMatchObject({ status: 'awaiting-approval', error: null });
    });

    it('fails a starting session', () => {
      const h = new Rig();
      const [triage] = h.poll(issue('7'));

      h.triaged(triage, 'dev:question');
      const start = only(h.act({ type: 'start', workItemId: 1 }), 'start-session');

      h.store.sessions.updateSession(start.sessionId, { harnessRecord: heldRecord(true) });
      h.act({ type: 'session-ended', sessionId: start.sessionId, cause: MESSAGES.holderStopped });
      expect(h.store.sessions.session(start.sessionId)).toMatchObject({ state: 'ended', outcome: 'failed', outcomeDetail: MESSAGES.holderStopped });
      expect(h.item(1)).toMatchObject({ status: 'failed', error: MESSAGES.holderStopped });
    });
  });

  describe('Delete', () => {
    it('ends a starting held session in the holder instead of refusing', () => {
      const h = new Rig();
      const [triage] = h.poll(issue('7'));

      h.triaged(triage, 'dev:question');
      const start = only(h.act({ type: 'start', workItemId: 1 }), 'start-session');

      h.store.sessions.updateSession(start.sessionId, { harnessRecord: heldRecord(true) });
      expect(h.act({ type: 'delete', workItemId: 1 })).toEqual([{ type: 'stop-session', sessionId: start.sessionId, harness: 'claude', shortId: null, reason: 'operator' }]);
      expect(h.store.work.workItem(1)).toBeNull();
    });

    it('stops every held session of the work item, after its turn too, but not an ended one', () => {
      const h = new Rig();
      const first = heldTask(h);

      h.report(first, { kind: 'approval', prompt: '/publish 7', summary: 'Post the answer', report: null });
      h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });

      const second = held(h, h.act({ type: 'approve', workItemId: 1 }).find((action) => action.type === 'start-session'), 'launch-2');

      h.act({ type: 'state-observed', sessionId: second, state: 'idle', detail: null });
      expect(h.act({ type: 'delete', workItemId: 1 })).toEqual(expect.arrayContaining([
        { type: 'stop-session', sessionId: first, harness: 'claude', shortId: `${first}-short`, reason: 'operator' },
        { type: 'stop-session', sessionId: second, harness: 'claude', shortId: `${second}-short`, reason: 'operator' },
      ]));

      const ended = new Rig();
      const gone = heldTask(ended);

      ended.act({ type: 'state-observed', sessionId: gone, state: 'idle', detail: null });
      ended.act({ type: 'idle-release', sessionId: gone });
      ended.act({ type: 'stop-succeeded', sessionId: gone, reason: 'release', shortId: `${gone}-short` });
      expect(ended.act({ type: 'delete', workItemId: 1 })).toEqual([]);
    });
  });

  it('stops a held session in any state with Stop, which blocks the work item', () => {
    const h = new Rig();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(h.act({ type: 'stop', workItemId: 1 })).toEqual([{ type: 'stop-session', sessionId: id, harness: 'claude', shortId: `${id}-short`, reason: 'operator' }]);
    h.act({ type: 'stop-succeeded', sessionId: id, reason: 'operator', shortId: `${id}-short` });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.stopped });
  });

  it('stops an older held session named by its ID, ending it as stopped without blocking the work item, and refuses one that is not held', () => {
    const h = new Rig();
    const first = heldTask(h);

    h.report(first, { kind: 'approval', prompt: '/publish 7', summary: 'Post the answer', report: null });
    h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });

    const second = held(h, h.act({ type: 'approve', workItemId: 1 }).find((action) => action.type === 'start-session'), 'launch-2');

    expect(h.act({ type: 'stop', workItemId: 1, sessionId: first })).toEqual([{ type: 'stop-session', sessionId: first, harness: 'claude', shortId: `${first}-short`, reason: 'operator' }]);
    h.act({ type: 'stop-succeeded', sessionId: first, reason: 'operator', shortId: `${first}-short` });
    expect(h.store.sessions.session(first)).toMatchObject({ state: 'ended', released: true, outcome: 'stopped', outcomeDetail: MESSAGES.stopped });
    expect(h.store.sessions.session(second)).toMatchObject({ state: 'running' });
    expect(h.status(1)).toBe('running');

    expect(h.send({ type: 'stop', workItemId: 1, sessionId: first }).refused).toBe(`Session ${first} is not a running open session of the work item.`);
    expect(h.send({ type: 'stop', workItemId: 1, sessionId: 'nope' }).refused).toBe('Session nope is not a running open session of the work item.');
    expect(h.act({ type: 'stop', workItemId: 1, sessionId: second })).toEqual([{ type: 'stop-session', sessionId: second, harness: 'claude', shortId: `${second}-short`, reason: 'operator' }]);
  });

  it('follows an ID change of the held process at once', () => {
    const h = new Rig();
    const id = heldTask(h);

    h.act({ type: 'roster', sessions: [{ sessionId: id, state: 'running', detail: null }], identities: [{ sessionId: id, nativeSessionId: 'new-native-uuid', shortId: 'new-nati', state: 'idle', detail: null }] });
    expect(h.store.sessions.session(id)).toMatchObject({ nativeSessionId: 'new-native-uuid', shortId: 'new-nati', retiredIds: [`${id}-native-uuid`], released: false, state: 'idle' });
  });
});

describe('Code Mode fixes from the step 8 confirming review', () => {
  it('ends a session that reported done like a process end when the holder is lost, so the done recheck still settles', () => {
    const h = new Rig();
    const [triage] = h.poll(issue('7'));
    const id = held(h, h.triaged(triage, 'support:defect')[0]);

    h.report(id, { kind: 'done', assigned: true });
    expect(h.item(1).status).toBe('running');

    h.act({ type: 'session-ended', sessionId: id, cause: MESSAGES.holderStopped });
    const attempt = h.store.sessions.doneCheck(id)!.attempt;

    h.act({ type: 'done-checked', sessionId: id, attempt, assigned: false });
    expect(h.item(1).status).toBe('done');
  });

  it('follows a held process back to an ID it retired, as /resume after /clear does', () => {
    const h = new Rig();
    const id = heldTask(h);
    const native = h.store.sessions.session(id)!.nativeSessionId!;
    const move = (to: string) =>
      h.act({ type: 'roster', checked: [id], sessions: [{ sessionId: id, state: 'idle', detail: null }], identities: [{ sessionId: id, nativeSessionId: to, shortId: to.slice(0, 8), state: 'idle', detail: null }] });

    move('native-b');
    expect(h.store.sessions.session(id)).toMatchObject({ nativeSessionId: 'native-b', retiredIds: [native] });

    move(native);
    expect(h.store.sessions.session(id)).toMatchObject({ nativeSessionId: native, retiredIds: ['native-b'] });
  });
});

describe('Code Mode resume and the resume guard', () => {
  const TREE = [{ pid: 100, created: '133' }, { pid: 101, created: '134' }];

  /** A held task session whose process the holder no longer holds. */
  function ended(h: Rig): string {
    const id = heldTask(h);

    h.act({ type: 'roster', checked: [id], sessions: [{ sessionId: id, state: 'running', detail: null, tree: TREE }] });
    h.act({ type: 'session-ended', sessionId: id, cause: MESSAGES.holderStopped });

    return id;
  }

  it('reads a session without a stored process tree as having none, and stores one as written', () => {
    const h = new Rig();
    const id = heldTask(h);

    expect(h.store.sessions.session(id)!.lastTree).toBeNull();
    h.store.sessions.updateSession(id, { lastTree: TREE });
    expect(h.store.sessions.session(id)!.lastTree).toEqual(TREE);
  });

  it('stores the process tree a roster read gives a held session, without logging it', () => {
    const h = new Rig();
    const id = heldTask(h);

    expect(h.act({ type: 'roster', checked: [id], sessions: [{ sessionId: id, state: 'running', detail: null, tree: TREE }] })).toEqual([]);
    expect(h.store.sessions.session(id)!.lastTree).toEqual(TREE);

    h.act({ type: 'roster', checked: [id], sessions: [{ sessionId: id, state: 'running', detail: null, tree: [] }] });
    expect(h.store.sessions.session(id)!.lastTree).toEqual(TREE);

    const changes = h.store.ticketHistory(1)!.events.flatMap((event) => event.changes);

    expect(JSON.stringify(changes)).not.toContain('lastTree');
  });

  it('holds an ended session again on a resume, leaving its outcome and work item as they were', () => {
    const h = new Rig();
    const id = ended(h);

    expect(h.act({ type: 'resumed', sessionId: id, launchId: 'launch-2' })).toEqual([]);
    expect(h.store.sessions.session(id)).toMatchObject({ state: 'idle', stateDetail: null, endedAt: null, released: false, releasing: false, launchId: 'launch-2', lastTree: null, outcome: 'failed' });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.holderStopped });

    h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    expect(h.status(1)).toBe('running');
  });

  it('stores the launch of a resume about to spawn on the ended session, and nothing for a live one', () => {
    const h = new Rig();
    const id = ended(h);

    expect(h.act({ type: 'resuming', sessionId: id, launchId: 'launch-2' })).toEqual([]);
    expect(h.store.sessions.session(id)).toMatchObject({ state: 'ended', launchId: 'launch-2', released: true });

    const live = new Rig();
    const running = heldTask(live);

    live.act({ type: 'resuming', sessionId: running, launchId: 'launch-2' });
    expect(live.store.sessions.session(running)).toMatchObject({ state: 'running', launchId: 'launch-1' });
  });

  it("makes a pending credential current at a confirmed resume, and after a deadline's unconfirmed one only at the roster read that finds it", () => {
    const h = new Rig();
    const id = ended(h);
    const resume = (launchId: string, confirmed: boolean): string => {
      h.act({ type: 'resuming', sessionId: id, launchId });
      const credential = h.store.credentials.issue(id, launchId, launchId)!;

      h.act({ type: 'resumed', sessionId: id, launchId, ...(confirmed ? {} : { confirmed: false as const }) });
      return credential;
    };

    const unconfirmed = resume('launch-2', false);

    expect(h.store.credentials.owner(unconfirmed)?.pending).toBe(true);
    h.act({ type: 'roster', checked: [id], sessions: [{ sessionId: id, state: 'idle', detail: null }] });
    expect(h.store.credentials.owner(unconfirmed)).toEqual({ sessionId: id, pending: false, launchId: 'launch-2' });

    h.act({ type: 'session-ended', sessionId: id, cause: MESSAGES.holderStopped });
    const confirmed = resume('launch-3', true);

    expect(h.store.credentials.owner(confirmed)).toEqual({ sessionId: id, pending: false, launchId: 'launch-3' });
    expect(h.store.credentials.owner(unconfirmed)).toBeNull();
  });

  it('makes a start’s credential current when the session starts under its launch', () => {
    const h = new Rig();
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');
    const start = only(h.act({ type: 'start', workItemId: 1 }), 'start-session');
    const credential = h.store.credentials.issue(start.sessionId, start.launchId!, start.launchId!)!;

    // A roster read never confirms a starting session.
    h.act({ type: 'roster', checked: [start.sessionId], sessions: [{ sessionId: start.sessionId, state: 'running', detail: null }] });
    expect(h.store.credentials.owner(credential)?.pending).toBe(true);
    held(h, start, start.launchId);
    expect(h.store.credentials.owner(credential)).toEqual({ sessionId: start.sessionId, pending: false, launchId: start.launchId });
  });

  it('keeps no report credential that a session event carries, such as a failed turn echoing its environment', () => {
    const h = new Rig();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: `exited: VOLANT_SESSION_TOKEN=vsc_${'F'.repeat(43)}` });
    expect(h.store.sessions.session(id)!.stateDetail).toBe('exited: VOLANT_SESSION_TOKEN=vsc_[redacted]');
  });

  it('ignores a resume of a live session', () => {
    const h = new Rig();
    const id = heldTask(h);

    h.act({ type: 'resumed', sessionId: id, launchId: 'launch-2' });
    expect(h.store.sessions.session(id)).toMatchObject({ state: 'running', launchId: 'launch-1' });
  });

  it("stops the processes an ended session's last run left while the resume guard holds them, and clears its tree once they have ended", () => {
    const h = new Rig();
    const id = ended(h);

    // The row offers this Stop only once the resume guard found the processes still running.
    expect(h.send({ type: 'stop', workItemId: 1 }).refused).toBe('The work item has no active session.');
    h.guarded.add(id);
    expect(h.act({ type: 'stop', workItemId: 1 })).toEqual([{ type: 'stop-session', sessionId: id, harness: 'claude', shortId: `${id}-short`, reason: 'operator', leftovers: true }]);
    h.act({ type: 'stop-succeeded', sessionId: id, reason: 'operator', shortId: `${id}-short`, leftovers: true });
    expect(h.store.sessions.session(id)).toMatchObject({ state: 'ended', lastTree: null, outcome: 'failed' });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.holderStopped });
    expect(h.send({ type: 'stop', workItemId: 1 }).refused).toBe('The work item has no active session.');
  });

  it('shows a failed stop of those processes on the work item', () => {
    const h = new Rig();
    const id = ended(h);

    h.guarded.add(id);
    h.act({ type: 'stop', workItemId: 1 });
    h.act({ type: 'stop-failed', sessionId: id, reason: 'operator', message: 'Process 100 could not be ended: Access is denied.', shortId: `${id}-short`, leftovers: true });
    expect(h.item(1).error).toBe('Stop failed: Process 100 could not be ended: Access is denied.');
    expect(h.store.sessions.session(id)!.lastTree).toEqual(TREE);
  });

  it('refuses Stop of an ended session that left no process tree', () => {
    const h = new Rig();
    const id = heldTask(h);

    h.act({ type: 'session-ended', sessionId: id, cause: MESSAGES.holderStopped });
    expect(h.send({ type: 'stop', workItemId: 1 }).refused).toBe('The work item has no active session.');
  });
});

describe('launchOptions', () => {
  it("takes a task session's playbook mode, and the settings' for a setup session or another harness", () => {
    const all = playbooks();
    const own = all.get('dev:question')!;
    const s = settings({ harnesses: { claude: { permissionMode: 'auto', model: 'haiku' }, codex: { permissionMode: 'bypassPermissions', model: 'gpt-5' } } });

    expect(launchOptions(s, own, 'task', 'claude', harnessSettings('claude'))).toEqual({ permissionMode: 'acceptEdits' });
    expect(launchOptions(s, own, 'setup', 'claude', harnessSettings('claude'))).toEqual({ permissionMode: 'auto' });
    expect(launchOptions(s, null, 'task', 'codex', harnessSettings('codex'))).toEqual({ permissionMode: 'bypassPermissions' });
    // A harness's own keys give its mode; a harness that is not registered has none.
    const acme = { ...s, harnesses: { ...s.harnesses, acme: { mode: 'bold', model: 'acme-2' } } };
    expect(launchOptions(acme, null, 'task', 'acme', STUB_HARNESSES[0]![1].settings)).toEqual({ permissionMode: 'bold' });
    expect(launchOptions(acme, own, 'task', 'retired', undefined)).toEqual({ permissionMode: 'acceptEdits' });
    expect(launchOptions(acme, null, 'task', 'retired', undefined)).toEqual({ permissionMode: '' });
  });

  it("takes the settings' harness and mode for a work item whose playbook is a triage playbook, whatever task keys it sets", () => {
    const all = playbooks(['triage:github'], { 'triage:github': { description: 'GitHub triage', kind: 'triage', harness: 'codex', permissionMode: 'acceptEdits', model: 'opus', template: 'Classify.' } });
    const s = settings({ harness: 'claude', harnesses: { claude: { permissionMode: 'auto', model: 'haiku' } } });

    expect(launchOptions(s, all.get('triage:github')!, 'task', 'claude', harnessSettings('claude'))).toEqual({ permissionMode: 'auto' });
    expect(itemHarness(s, all, { playbook: 'triage:github', harness: null })).toBe('claude');
  });
});

