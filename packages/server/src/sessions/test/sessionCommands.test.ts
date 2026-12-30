import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { registry } from '@volant/shared/registry';
import type { HarnessKind } from '@volant/domain/contract/harness';
import { CHILD_COMMANDS, CHILD_START_STATUS, NOT_CURRENT } from '@volant/domain/transitions/sessionCommands';
import type { ProjectSettings } from '@volant/domain/settings/settings';
import { Store } from '../../db/store.js';
import type { FlowEvent } from '../../flow/flow.js';
import { migrated } from '../../test/migrated.js';
import { storeOwners } from '../../test/owners.js';
import { SessionCommands } from '../sessionCommands.js';
import type { SessionCommandsDeps } from '../sessionCommands.js';
import type { MessageSender } from '@volant/domain/conversation/conversation';
import type { LinkSessionLine, LinkSessionMessageAnswer, LinkSessionNewAnswer } from '@volant/shared/routes/linkRoutes';
import { PEER_COMMAND_MS } from '../sessionCommands.js';
import { messageApprovalVia, scopedBy } from '../../conversation/test/sessionRouteCalls.js';
import type { PageScope } from '../../access/pageScopes.js';

const stores: Store[] = [];
/** A first line well over the 80 characters notes were once cut to, which a note keeps whole. */
const LONG = `Review the diff on main, ${'then the tests and the docs, '.repeat(12)}and report back.`;

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/**
 * Session commands over three work items, "Fix the login bug" running Claude session s1, "Review the plan" running Codex session s2 and a done one
 * with s3, where s1 started child c1 and s2 child c2; each session has a current credential under its launch, by its ID in `credential`.
 */
function commanding(store: Store = migrated.open()) {

  stores.push(store);
  storeOwners(store, [1, 2, 3], { s1: 1, s2: 2, s3: 3 });
  store.work.updateWorkItem(1, { name: 'Fix the login bug' });
  store.work.updateWorkItem(2, { name: 'Review the plan' });
  store.work.updateWorkItem(3, { status: 'done' });

  const child = (id: string, parentId: string) => store.sessions.insertSession({ ...store.sessions.session(parentId)!, id, kind: 'child', parentId, harness: 'codex', state: 'idle', currentAt: undefined as never, currents: undefined as never });

  store.sessions.updateSession('s2', { harness: 'codex' });
  child('c1', 's1');
  child('c2', 's2');

  const credential: Record<string, string> = {};

  for (const id of ['s1', 's2', 's3', 'c1', 'c2']) {
    store.sessions.updateSession(id, { shortId: `short-${id}`, launchId: `L-${id}` });
    credential[id] = store.credentials.issue(id, `L-${id}`, `L-${id}`)!;
    store.credentials.promote(id, `L-${id}`);
  }

  const harnesses = registry<HarnessKind>();

  for (const id of ['claude', 'codex']) harnesses.add(id, { session: () => ({}) } as unknown as HarnessKind);

  const sent: FlowEvent[] = [];
  const notes: Array<[string, string]> = [];
  const messages: Array<[string | MessageSender, string, string]> = [];
  const unready = new Map<string, string>();
  const opened: Array<[string, string, string | null]> = [];
  const stopped: string[] = [];
  const added: string[] = [];
  /** What happens while git adds a worktree. */
  const during = { git: async () => {} };
  /** The paired environment laptop, which answers `peer.listed` and `peer.answer`; `twin` names two pairings. */
  const peer: { listed: { sessions: LinkSessionLine[] } | { error: string }; answer: LinkSessionMessageAnswer | { notSent: string } | { unknown: string }; made: LinkSessionNewAnswer | { notSent: string } | { unknown: string }; delay: number } = {
    listed: { sessions: [{ id: 's-50', harness: 'Codex', state: 'idle', title: 'Port the importer' }] },
    answer: { outcome: 'sent', session: 's-50', harness: 'Codex', title: 'Port the importer' },
    made: { outcome: 'made', session: 's-60', harness: 'Codex', title: 'Run the Linux build' },
    delay: 0,
  };
  const peerCalls: unknown[][] = [];
  /** Settings' projects: p, which the work items are in, and q. */
  const projects: Record<string, ProjectSettings> = { p: { name: 'P', managedBy: null }, q: { name: 'Q', managedBy: null } };
  let clock = 0;
  const peers = {
    named: (name: string) =>
      name === 'laptop' || name === 'env-laptop'
        ? { environment: 'env-laptop', machine: 'laptop' }
        : name === 'twin'
          ? { error: 'twin names more than one paired environment: twin.a.example.ts.net and twin.b.example.ts.net. Use the full machine name.' }
          : { error: `This environment is not paired with ${name}. Pair the environments in Settings › Devices.` },
    sessionList: async (environment: string, project: string, deadline: number) => (peerCalls.push(['list', environment, project, deadline, clock]), peer.listed),
    sessionMessage: async (environment: string, message: unknown, deadline: number) => (peerCalls.push(['message', environment, message, deadline, clock]), peer.answer),
    sessionNew: async (environment: string, request: unknown, deadline: number) => (peerCalls.push(['new', environment, request, deadline, clock]), peer.made),
  };
  /** The work each Allow runs after its answer, which a test awaits; and how often the held messages changed. */
  const background: Promise<void>[] = [];
  const changes = { count: 0 };
  const make = (over: Partial<SessionCommandsDeps> = {}) => new SessionCommands({
    sessions: store.sessions,
    work: store.work,
    harnesses,
    credentials: store.credentials,
    now: () => clock,
    // A harness check that waits advances the clock by what it waited.
    sleep: async (ms) => void (clock += ms),
    harnessLabel: (harness) => ({ claude: 'Claude', codex: 'Codex' })[harness] ?? harness,
    // The flow starts child c3, or refuses with the event's harness named `refused`.
    send: (event) => (sent.push(event), event.type === 'child-start' && event.harness === 'refused' ? { actions: [], refused: 'Choose Claude or Codex.' } : { actions: [], refused: null, made: { workItemId: 1, sessionId: 'c3' } }),
    note: (sessionId, text) => notes.push([sessionId, text]),
    // The conversation takes a message to c1 at once and queues one to c2, a running session.
    message: (from, to, text) => (messages.push([from, to, text]), { queued: store.sessions.session(to)?.state === 'running', id: `m-${messages.length}` }),
    opened: (childId, parentId, messageId) => opened.push([childId, parentId, messageId]),
    stoppedByParent: (childId) => stopped.push(childId),
    addWorktree: async (folder) => {
      added.push(folder);
      await during.git();
      return folder === 'C:/broken' ? { error: "fatal: 'C:/r.worktrees/c-1' already exists" } : { path: 'C:/r.worktrees/c-1' };
    },
    harnessRefusal: (harness) => unready.get(harness) ?? null,
    stage: (sessionId) => store.conversations.latestState(sessionId)?.headline ?? null,
    peers,
    mayReply: (sessionId, environment, peerSession) => store.conversations.mayReply(sessionId, environment, peerSession),
    addReplyGrant: (sessionId, environment, peerSession, started) => store.conversations.addReplyGrant(sessionId, environment, peerSession, clock, started),
    startedWith: (sessionId, environment, peerSession) => store.conversations.startedWith(sessionId, environment, peerSession),
    projects: () => projects,
    harnessIds: () => ['claude', 'codex'],
    remoteFolder: (_project, typed) => ({ folder: typed ?? 'C:/r' }),
    approvals: store.approvals,
    transaction: (fn) => store.transaction(fn),
    changed: () => void changes.count++,
    background: (work) => void background.push(work()),
    ...over,
  });
  const commands = make();
  const caller = (sessionId: string, as = sessionId) => ({ sessionId, credential: credential[as] ?? null, environment: {} });

  return { store, commands, make, caller, sent, notes, messages, unready, opened, stopped, added, during, peer, peerCalls, harnesses, background, changes, projects };
}

describe('SessionCommands.list', () => {
  it("lists each open work item's current session, the caller's marked, then the caller's own children, and no other session's child", async () => {
    const { commands, caller } = commanding();

    expect(await commands.list(caller('s1'))).toEqual({
      lines: ['s2 · Codex · running · Review the plan', 's1 · Claude · running · Fix the login bug (you)', 'c1 · Codex · idle · your child session'],
    });
  });

  it('leaves out a session that never started', async () => {
    const { store, commands, caller } = commanding();

    store.sessions.updateSession('s2', { shortId: null });
    expect(await commands.list(caller('s1'))).toEqual({ lines: ['s1 · Claude · running · Fix the login bug (you)', 'c1 · Codex · idle · your child session'] });
  });

  it("refuses a caller without its session's current credential, a child session and an unknown session", async () => {
    const { store, commands, caller } = commanding();

    expect(await commands.list({ ...caller('s1'), credential: null })).toEqual({ refused: expect.stringMatching(/^This shell has no Volant Code credential for session s1, so the command was not run\./) });
    expect(await commands.list(caller('s1', 's2'))).toEqual({ refused: expect.stringMatching(/^This command carries another session's credential, so it was not run for session s1\./) });
    expect(await commands.list(caller('c1'))).toEqual({ refused: CHILD_COMMANDS });
    expect(await commands.list(caller('s9'))).toEqual({ refused: 'Volant Code has no session s9. Use the session ID in your instructions.' });

    // A relaunch makes the earlier credential stale.
    store.sessions.updateSession('s1', { launchId: 'L-s1-next' });
    expect(await commands.list(caller('s1'))).toEqual({ refused: expect.stringMatching(/^This command's credential is not session s1's current one, so it was not run\./) });
  });
});

describe('SessionCommands.start', () => {
  it("starts a child with the parent's message under a line naming the parent, under the name given on one line, in the caller's harness unless named, notes it in the parent's conversation and answers its ID", async () => {
    const { commands, caller, sent, notes, opened } = commanding();

    expect(await commands.start({ ...caller('s1'), text: `${LONG}\nThen reply.` })).toEqual({ id: 'c3' });
    expect(await commands.start({ ...caller('s1'), text: 'Review it.', name: ' Finder\n (security) ', harness: 'codex', model: 'gpt-5.5', effort: 'high', speed: 'fast', folder: 'D:/acme' })).toEqual({ id: 'c3' });
    expect(sent).toEqual([
      { type: 'child-start', sessionId: 's1', prompt: `[from parent Claude session s1]\n${LONG}\nThen reply.`, harness: 'claude', label: 'Claude' },
      { type: 'child-start', sessionId: 's1', prompt: '[from parent Claude session s1]\nReview it.', name: 'Finder (security)', harness: 'codex', label: 'Codex', model: 'gpt-5.5', effort: 'high', speed: 'fast', folder: 'D:/acme' },
    ]);
    expect(notes).toEqual([
      ['s1', `Started a Claude session, c3:\n${LONG}\nThen reply.`],
      ['s1', `Started a Codex session, c3:\nReview it.`],
    ]);
    // Each start opens the child's result.
    expect(opened).toEqual([
      ['c3', 's1', null],
      ['c3', 's1', null],
    ]);
  });

  it("answers the flow's refusal and the caller check's, sending nothing for a refused caller and noting nothing", async () => {
    const { commands, caller, sent, notes } = commanding();

    expect(await commands.start({ ...caller('s1'), text: 'Go.', harness: 'refused' })).toEqual({ refused: 'Choose Claude or Codex.' });
    expect(await commands.start({ ...caller('c1'), text: 'Go.' })).toEqual({ refused: CHILD_COMMANDS });
    expect([sent.length, notes]).toEqual([1, []]);
  });
});

describe('SessionCommands.newItem', () => {
  it("makes a work item through the flow with the message, under a line naming the caller and its work item, records it in both work items' History, notes it and opens no result", async () => {
    const { store, commands, caller, sent, notes, opened } = commanding();

    expect(await commands.newItem({ ...caller('s1'), text: `${LONG}\nvsc_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, title: 'Port vsc_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', harness: 'codex', model: 'gpt-5.5', effort: 'high' })).toEqual({ id: 'c3' });

    const [made, ...rest] = sent as [Extract<FlowEvent, { type: 'new-session' }>, ...FlowEvent[]];

    expect(made).toMatchObject({ type: 'new-session', by: 's1', repoRoot: store.sessions.session('s1')!.cwd, harness: 'codex', model: { id: 'gpt-5.5' }, effort: 'high', title: 'Port vsc_[redacted]', prompt: `${LONG}\nvsc_[redacted]` });
    expect(made.attachPrompt!(1)).toBe(`[from Claude session s1 · Fix the login bug]\n${LONG}\nvsc_[redacted]`);
    expect(rest).toEqual([
      { type: 'session-messaged', sessionId: 's1', sent: true, other: 'Codex session c3', title: 'Fix the login bug' },
      { type: 'session-messaged', sessionId: 'c3', sent: false, other: 'Claude session s1', title: 'Fix the login bug' },
    ]);
    expect(notes).toEqual([['s1', `Started a Codex session, c3, in a new work item · Fix the login bug:\n${LONG}\nvsc_[redacted]`]]);
    expect(opened).toEqual([]);
  });

  it('passes a session mode on to a harness that switches modes, and leaves it out for one that does not', async () => {
    const { commands, caller, sent, harnesses } = commanding();

    Object.assign(harnesses.get('claude')!, { modes: { run: 'switch' } });
    await commands.newItem({ ...caller('s1'), text: 'Go.', harness: 'claude', mode: 'structured' });
    await commands.newItem({ ...caller('s1'), text: 'Go.', harness: 'codex', mode: 'structured' });

    const made = sent.filter((event) => event.type === 'new-session');

    expect(made.map((event) => [event.harness, event.mode])).toEqual([['claude', 'structured'], ['codex', undefined]]);
  });

  it("answers the caller's harness and folder by default, the flow's refusal, and a work item made whose session did not start", async () => {
    const { store, make, caller } = commanding();
    const sent: FlowEvent[] = [];
    const answer = { made: { workItemId: 2 } as { workItemId: number; sessionId?: string } | undefined, refused: null as string | null };
    const commands = make({ send: (event) => (sent.push(event), { actions: [], refused: answer.refused, ...(answer.made === undefined ? {} : { made: answer.made }) }) });

    store.work.updateWorkItem(2, { status: 'failed', error: 'No model is set for Codex.' });
    expect(await commands.newItem({ ...caller('s1'), text: 'Go.' })).toEqual({ refused: 'Made the work item "Review the plan", but its session did not start: No model is set for Codex.' });
    expect(sent).toEqual([expect.objectContaining({ type: 'new-session', by: 's1', harness: 'claude', repoRoot: store.sessions.session('s1')!.cwd, prompt: 'Go.' })]);

    answer.refused = 'D:/elsewhere is not one of this work item\'s folders: give a linked worktree or a folder one of its sessions runs in.';
    answer.made = undefined;
    expect(await commands.newItem({ ...caller('s1'), text: 'Go.', folder: 'D:/elsewhere' })).toEqual({ refused: answer.refused });
  });

  it('refuses a child caller and an unknown session, sending nothing', async () => {
    const { commands, caller, sent } = commanding();

    expect(await commands.newItem({ ...caller('c1'), text: 'Go.' })).toEqual({ refused: CHILD_COMMANDS });
    expect(await commands.newItem({ ...caller('s9'), text: 'Go.' })).toEqual({ refused: 'Volant Code has no session s9. Use the session ID in your instructions.' });
    expect(sent).toEqual([]);
  });
});

describe('SessionCommands.start --worktree', () => {
  it("starts the child in the worktree git added from the caller's folder, and refuses with git's line when git fails", async () => {
    const { store, commands, caller, sent, notes } = commanding();

    expect(await commands.start({ ...caller('s1'), text: 'Try it.', worktree: true })).toEqual({ id: 'c3' });
    expect(sent).toEqual([expect.objectContaining({ type: 'child-start', worktree: true, check: true }), expect.objectContaining({ type: 'child-start', folder: 'C:/r.worktrees/c-1', worktree: true })]);
    expect(sent[0]).not.toHaveProperty('folder');
    expect(sent[1]).not.toHaveProperty('check');
    store.sessions.updateSession('s1', { cwd: 'C:/broken' });
    expect(await commands.start({ ...caller('s1'), text: 'Try it.', worktree: true })).toEqual({ refused: "git could not add a worktree: fatal: 'C:/r.worktrees/c-1' already exists" });
    expect(notes).toHaveLength(1);
  });

  it('adds no worktree for a start the flow refuses, and checks the caller again after git, naming the worktree it leaves', async () => {
    const { store, commands, caller, added, during } = commanding();

    expect(await commands.start({ ...caller('s1'), text: 'Try it.', harness: 'refused', worktree: true })).toEqual({ refused: 'Choose Claude or Codex.' });
    expect(added).toEqual([]);

    // The parent is relaunched while git runs, so its credential is no longer current.
    during.git = async () => store.sessions.updateSession('s1', { launchId: 'L-new' });
    expect(await commands.start({ ...caller('s1'), text: 'Try it.', worktree: true })).toEqual({ refused: expect.stringMatching(/ The worktree git added stays at C:\/r\.worktrees\/c-1\.$/) });
  });
});

describe('SessionCommands.send', () => {
  it("sends the parent's message to its child, by its ID or short ID, under the line naming the parent, notes it, and answers sent or queued", async () => {
    const { store, commands, caller, messages, notes, opened } = commanding();

    expect(await commands.send({ ...caller('s1'), target: 'c1', text: `${LONG}\nNow check the tests.` })).toEqual({ outcome: 'sent' });
    store.sessions.updateSession('c1', { state: 'running' });
    expect(await commands.send({ ...caller('s1'), target: 'short-c1', text: 'And the docs.' })).toEqual({ outcome: 'queued' });
    expect(messages).toEqual([
      ['s1', 'c1', `[from parent Claude session s1]\n${LONG}\nNow check the tests.`],
      ['s1', 'c1', '[from parent Claude session s1]\nAnd the docs.'],
    ]);
    expect(notes).toEqual([
      ['s1', `Sent a message to the Codex session c1:\n${LONG}\nNow check the tests.`],
      ['s1', `Sent a message to the Codex session c1:\nAnd the docs.`],
    ]);
    // Each message opens or joins the child's result.
    expect(opened).toEqual([
      ['c1', 's1', 'm-1'],
      ['c1', 's1', 'm-2'],
    ]);
  });

  it("sends a message to another work item's current session under the line naming the sender and its work item, records it in both work items' History and opens no result", async () => {
    const { commands, caller, messages, notes, opened, sent } = commanding();

    expect(await commands.send({ ...caller('s1'), target: 'short-s2', text: `${LONG}\nIs the plan final?` })).toEqual({ outcome: 'queued' });
    expect(messages).toEqual([['s1', 's2', `[from Claude session s1 · Fix the login bug]\n${LONG}\nIs the plan final?`]]);
    expect(sent).toEqual([
      { type: 'session-messaged', sessionId: 's1', sent: true, other: 'Codex session s2', title: 'Review the plan' },
      { type: 'session-messaged', sessionId: 's2', sent: false, other: 'Claude session s1', title: 'Fix the login bug' },
    ]);
    expect(notes).toEqual([['s1', `Sent a message to the Codex session s2 · Review the plan:\n${LONG}\nIs the plan final?`]]);
    expect(opened).toEqual([]);
  });

  it('refuses a message to the caller itself, an unknown session, a replaced session and one whose work item is done', async () => {
    const { store, commands, caller, messages } = commanding();

    expect(await commands.send({ ...caller('s1'), target: 's1', text: 'Hi.' })).toEqual({ refused: 'A session cannot message itself.' });
    expect(await commands.send({ ...caller('s1'), target: 's9', text: 'Hi.' })).toEqual({ refused: 'Volant Code has no session s9; `list` names the live ones.' });
    expect(await commands.send({ ...caller('s1'), target: 's3', text: 'Hi.' })).toEqual({ refused: "s3's work item is done, or Volant Code is triaging, queueing or setting it up." });
    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 's5', startedAt: 9, currentAt: undefined as never, currents: undefined as never });
    expect(await commands.send({ ...caller('s1'), target: 's2', text: 'Hi.' })).toEqual({ refused: "s2 is not current; its work item's current session is s5." });
    expect(messages).toEqual([]);
  });

  it("refuses a session that is not the caller's child or still starting, a harness not Ready, a replaced parent, a child caller and a work item done, triaging, queued or setting up", async () => {
    const { store, commands, caller, messages, notes, unready } = commanding();

    expect(await commands.send({ ...caller('s1'), target: 'c2', text: 'Hi.' })).toEqual({ refused: 'c2 is a child session; only its parent can message it.' });
    expect(await commands.send({ ...caller('c1'), target: 's1', text: 'Hi.' })).toEqual({ refused: CHILD_COMMANDS });
    store.sessions.updateSession('c1', { state: 'starting' });
    expect(await commands.send({ ...caller('s1'), target: 'c1', text: 'Hi.' })).toEqual({ refused: 'c1 is still starting; send again once `list` shows it running.' });
    store.sessions.updateSession('c1', { state: 'idle' });
    unready.set('codex', 'Codex is signed out.');
    expect(await commands.send({ ...caller('s1'), target: 'c1', text: 'Hi.' })).toEqual({ refused: 'Codex is signed out.' });
    unready.clear();

    for (const status of ['done', 'triaging', 'queued', 'setup'] as const) {
      store.work.updateWorkItem(1, { status });
      expect(await commands.send({ ...caller('s1'), target: 'c1', text: 'Hi.' })).toEqual({ refused: CHILD_START_STATUS });
    }

    store.work.updateWorkItem(1, { status: 'running' });
    store.sessions.insertSession({ ...store.sessions.session('s1')!, id: 's4', startedAt: 9, currentAt: undefined as never, currents: undefined as never });
    expect(await commands.send({ ...caller('s1'), target: 'c1', text: 'Hi.' })).toEqual({ refused: NOT_CURRENT });
    expect([messages, notes]).toEqual([[], []]);
  });
});

describe('SessionCommands.stop', () => {
  it("stops the turn of the caller's child, by its ID or short ID, even from a replaced parent, ends its result with nothing pushed and notes it", async () => {
    const { store, commands, caller, sent, notes, stopped } = commanding();

    store.sessions.updateSession('c1', { state: 'running' });
    store.sessions.insertSession({ ...store.sessions.session('s1')!, id: 's4', startedAt: 9, currentAt: undefined as never, currents: undefined as never });
    expect(await commands.stop({ ...caller('s1'), target: 'short-c1' })).toEqual({ outcome: 'stopped' });
    expect(sent).toEqual([{ type: 'stop', workItemId: 1, sessionId: 'c1' }]);
    expect(stopped).toEqual(['c1']);
    expect(notes).toEqual([['s1', 'Stopped the Codex session c1.']]);
  });

  it('stops an idle child too, ending its process so nothing of it holds its folder', async () => {
    const { commands, caller, sent, notes, stopped } = commanding();

    expect(await commands.stop({ ...caller('s1'), target: 'c1' })).toEqual({ outcome: 'stopped' });
    expect([sent, stopped, notes]).toEqual([[{ type: 'stop', workItemId: 1, sessionId: 'c1' }], ['c1'], [['s1', 'Stopped the Codex session c1.']]]);
  });

  it("answers already ended for an ended child, and refuses a session that is not the caller's child and a child caller", async () => {
    const { store, commands, caller, sent, notes, stopped } = commanding();

    expect(await commands.stop({ ...caller('s1'), target: 'c2' })).toEqual({ refused: 'c2 is not one of your child sessions; `list` names them.' });
    expect(await commands.stop({ ...caller('c1'), target: 'c1' })).toEqual({ refused: CHILD_COMMANDS });
    store.sessions.updateSession('c1', { state: 'ended' });
    expect(await commands.stop({ ...caller('s1'), target: 'c1' })).toEqual({ outcome: 'already ended' });
    expect([sent, notes, stopped]).toEqual([[], [], []]);
  });
});

describe('session commands and credentials in a message', () => {
  it('redact a credential before it reaches the child, its conversation or the parent\'s note', async () => {
    const { commands, caller, sent, messages, notes } = commanding();
    const secret = `vsc_${'A'.repeat(43)}`;

    await commands.start({ ...caller('s1'), text: `Use ${secret} here.` });
    await commands.send({ ...caller('s1'), target: 'c1', text: `And ${secret}.` });
    expect(JSON.stringify([sent, messages, notes])).not.toContain(secret);
    expect(messages[0]![2]).toBe('[from parent Claude session s1]\nAnd vsc_[redacted].');
  });
});

describe("a child's stage in list", () => {
  it('follows the child session, from its latest state', async () => {
    const { store, commands, caller } = commanding();

    store.conversations.setState({ id: 'st1', sessionId: 'c1', workItemId: 1, replyId: null, at: 5, headline: 'Reviewing the diff' });
    expect((await commands.list(caller('s1'))) as { lines: string[] }).toMatchObject({ lines: expect.arrayContaining(['c1 · Codex · idle · your child session: Reviewing the diff']) });
  });
});

describe('SessionCommands.peerList', () => {
  it("lists the open work items' current sessions of the named project for a paired environment's session, without children or another project's", () => {
    const { store, commands } = commanding();
    const other = store.work.insertTicket({ project: 'q', source: 'adhoc', sourceKey: 'other', ref: '#other', sourceId: null, title: 'Other', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
    const item = store.work.insertWorkItem({ ticketId: other.id, status: 'running', createdAt: 1 } as never);

    store.sessions.insertSession({ ...store.sessions.session('s1')!, id: 's4', workItemId: item.id, shortId: 'short-s4', currentAt: undefined as never, currents: undefined as never });

    expect(commands.peerList('p')).toEqual({
      sessions: [
        { id: 's2', harness: 'Codex', state: 'running', title: 'Review the plan' },
        { id: 's1', harness: 'Claude', state: 'running', title: 'Fix the login bug' },
      ],
    });
    expect(commands.peerList('q')).toEqual({ sessions: [{ id: 's4', harness: 'Claude', state: 'running', title: 'Other' }] });
    expect(commands.peerList('r')).toEqual({ refused: expect.stringMatching(/^This environment does not run project r, and no project here takes messages from it/) });
  });

  it("lists a project's sessions for a project it names that this environment does not run, until it is taken out", () => {
    const { commands, projects } = commanding();

    projects['p'] = { name: 'P', managedBy: null, messagesFrom: ['r'] };
    expect(commands.peerList('r')).toMatchObject({ sessions: [{ id: 's2' }, { id: 's1' }] });
    expect(commands.peerList('q')).toEqual({ sessions: [] });
    projects['p'] = { name: 'P', managedBy: null };
    expect(commands.peerList('r')).toMatchObject({ refused: expect.any(String) });
  });
});

describe('SessionCommands.peerMessage', () => {
  const FROM = { session: 's-9', harness: 'Codex', title: 'Port the importer' };

  it("delivers under a line naming the sender and its machine, as that peer session's message, redacted, and records it in the receiving work item's History", () => {
    const { commands, messages, sent } = commanding();

    expect(commands.peerMessage('env-laptop', 'laptop', { project: 'p', from: FROM, target: 'short-s2', text: `Run it with vsc_${'A'.repeat(43)}.` })).toEqual({ outcome: 'queued', session: 's2', harness: 'Codex', title: 'Review the plan' });

    const label = 'Codex s-9 on laptop';

    expect(messages).toEqual([[{ peer: { environment: 'env-laptop', session: 's-9', label } }, 's2', '[from Codex session s-9 on laptop · Port the importer]\nRun it with vsc_[redacted].']]);
    expect(sent).toEqual([{ type: 'session-messaged', sessionId: 's2', sent: false, other: 'Codex session s-9 on laptop', title: 'Port the importer' }]);
  });

  it("refuses an unknown session, a child, one that is not current, a done work item's, another project's, a starting one and one whose harness is not ready", () => {
    const { store, commands, messages, unready } = commanding();
    const send = (target: string, project = 'p') => commands.peerMessage('env-laptop', 'laptop', { project, from: FROM, target, text: 'Hi.' });

    expect(send('s9')).toEqual({ refused: 'This environment has no session s9 that project p may message.' });
    expect(send('c1')).toEqual({ refused: 'c1 is a child session; only its parent can message it.' });
    expect(send('s3')).toEqual({ refused: expect.stringMatching(/^s3's work item is done/) });
    expect(send('s1', 'q')).toEqual({ refused: 'This environment has no session s1 that project q may message.' });

    store.sessions.insertSession({ ...store.sessions.session('s1')!, id: 's5', shortId: 'short-s5', state: 'starting', currentAt: undefined as never, currents: undefined as never });
    expect(send('s1')).toEqual({ refused: 's1 is not current; its work item\'s current session is s5.' });
    expect(send('s5')).toEqual({ refused: 's5 is still starting; send again once `list` shows it running.' });

    // From another project, a child, a replaced session and a done work item's say nothing of the session.
    for (const target of ['c1', 's1', 's3', 'short-s1']) expect(send(target, 'q')).toEqual({ refused: `This environment has no session ${target} that project q may message.` });

    unready.set('codex', 'Codex is signed out.');
    expect(send('s2')).toEqual({ refused: 'Codex is signed out.' });
    expect(messages).toEqual([]);
  });
});

describe('messages between projects that run on different environments', () => {
  const message = (project: string, session: string) => ({ project, from: { session, harness: 'Codex', title: 'Port the importer' }, target: 's1', text: 'Hi.' });
  const REFUSED = { refused: 'This environment has no session s1 that project r may message.' };

  it('takes one from a project the target\'s project names, and none once it is taken out, though the session answered it under an Allow', async () => {
    const { store, commands, caller, projects } = commanding();

    expect(commands.peerMessage('env-laptop', 'laptop', message('r', 's-50'))).toEqual(REFUSED);
    projects['p'] = { name: 'P', managedBy: null, messagesFrom: ['r'] };
    expect(commands.peerMessage('env-laptop', 'laptop', message('r', 's-50'))).toMatchObject({ session: 's1' });
    // The conversation records a received message, which lets s1 reply; its work item may also message any session there.
    store.conversations.addReplyGrant('s1', 'env-laptop', 's-50', 1);
    store.approvals.grant(1, 'env-laptop', 'message', 1);
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: 'Done.' })).toEqual({ outcome: 'sent' });
    projects['p'] = { name: 'P', managedBy: null };
    expect(commands.peerMessage('env-laptop', 'laptop', message('r', 's-50'))).toEqual(REFUSED);
  });

  it('takes the reply of the session an allowed message reached, and no other session\'s there or elsewhere', async () => {
    const { store, commands, caller, peer } = commanding();

    store.approvals.grant(1, 'env-laptop', 'message', 1);
    peer.answer = { notSent: 'laptop could not be reached' };
    await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: 'Hi.' });
    expect(commands.peerMessage('env-laptop', 'laptop', message('r', 's-50'))).toEqual(REFUSED);

    peer.answer = { outcome: 'sent', session: 's-50', harness: 'Codex', title: 'Port the importer' };
    await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: 'Hi.' });
    expect(commands.peerMessage('env-laptop', 'laptop', message('r', 's-50'))).toMatchObject({ session: 's1' });
    expect(commands.peerMessage('env-laptop', 'laptop', message('r', 's-51'))).toEqual(REFUSED);
    expect(commands.peerMessage('env-desk', 'desk', message('r', 's-50'))).toEqual(REFUSED);
  });
});

describe('SessionCommands on a paired environment', () => {
  /** Session s2 on laptop messaged s1, which may now answer it. */
  const replied = (store: Store) => store.conversations.addReplyGrant('s1', 'env-laptop', 's-50', 1);

  it("lists the caller's project's sessions on the paired environment as <machine>:<id> lines, and refuses a name no pairing or two pairings have", async () => {
    const { commands, caller, peerCalls, peer } = commanding();

    expect(await commands.list({ ...caller('s1'), targetEnvironment: 'laptop' })).toEqual({ lines: ['laptop:s-50 · Codex · idle · Port the importer'] });
    expect(peerCalls).toEqual([['list', 'env-laptop', 'p', PEER_COMMAND_MS, 0]]);
    expect(await commands.list({ ...caller('s1'), targetEnvironment: 'twin' })).toEqual({ refused: expect.stringMatching(/^twin names more than one paired environment/) });
    expect(await commands.list({ ...caller('s1'), targetEnvironment: 'desk' })).toEqual({ refused: 'This environment is not paired with desk. Pair the environments in Settings › Devices.' });

    peer.listed = { error: 'Sessions on desktop may not message sessions on laptop.' };
    expect(await commands.list({ ...caller('s1'), targetEnvironment: 'laptop' })).toEqual({ refused: "laptop's sessions could not be listed: Sessions on desktop may not message sessions on laptop." });
    // The caller check still applies.
    expect(await commands.list({ ...caller('s1'), credential: null, targetEnvironment: 'laptop' })).toEqual({ refused: expect.stringMatching(/^This shell has no Volant Code credential/) });
  });

  it('replies to the session that messaged the caller, redacted, and records it in History and a note naming the session with its machine', async () => {
    const { store, commands, caller, peerCalls, sent, notes } = commanding();

    replied(store);
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: `${LONG} Done; token vsc_${'A'.repeat(43)}.\nBye.` })).toEqual({ outcome: 'sent' });
    expect(peerCalls).toEqual([['message', 'env-laptop', { project: 'p', from: { session: 's1', harness: 'Claude', title: 'Fix the login bug' }, target: 's-50', text: `${LONG} Done; token vsc_[redacted].\nBye.` }, PEER_COMMAND_MS, 0]]);
    expect(sent).toEqual([{ type: 'session-messaged', sessionId: 's1', sent: true, other: 'Codex session s-50 on laptop', title: 'Port the importer' }]);
    expect(notes).toEqual([['s1', `Sent a message to the Codex session s-50 on laptop · Port the importer:\n${LONG} Done; token vsc_[redacted].\nBye.`]]);
  });

  it("holds a first message to a session that has not messaged the caller for the operator's Allow, one per session, and holds one from a session that replaced the one it messaged", async () => {
    const { store, commands, caller, peerCalls, changes } = commanding();

    replied(store);
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-51', text: 'Hi.' })).toEqual({ outcome: 'waiting' });
    expect(store.approvals.forSession('s1')).toMatchObject({ workItemId: 1, environment: 'env-laptop', machine: 'laptop', target: 's-51', text: 'Hi.' });
    expect(changes.count).toBe(1);
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-52', text: 'Hello?' })).toEqual({ refused: "A message to laptop already waits for the operator's Allow." });
    expect(await commands.send({ ...caller('s2'), target: 'laptop:s-50', text: 'Hi.' })).toEqual({ outcome: 'waiting' });

    // A session that replaces s1 does not inherit its grant to reply to s-50.
    store.sessions.insertSession({ ...store.sessions.session('s1')!, id: 's6', shortId: 'short-s6', launchId: 'L-s6', state: 'running', currentAt: undefined as never, currents: undefined as never });
    const credential = store.credentials.issue('s6', 'L-s6', 'L-s6')!;

    store.credentials.promote('s6', 'L-s6');
    expect(await commands.send({ sessionId: 's6', credential, environment: {}, target: 'laptop:s-50', text: 'Hi.' })).toEqual({ outcome: 'waiting' });
    expect(peerCalls).toEqual([]);
  });

  it('refuses a message over the size limit, and says whether a failed message surely did not arrive or may have', async () => {
    const { store, commands, caller, peer, sent } = commanding();

    replied(store);
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: 'x'.repeat(10_001) })).toEqual({ refused: 'The message has 10001 characters; a message to another environment holds at most 10000.' });

    peer.answer = { notSent: 'laptop could not be reached: connect ECONNREFUSED' };
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: 'Hi.' })).toEqual({ refused: 'The message was not sent: laptop could not be reached: connect ECONNREFUSED' });

    peer.answer = { unknown: 'laptop did not answer' };
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: 'Hi.' })).toEqual({ refused: 'laptop did not answer; the message may have arrived.' });
    expect(sent).toEqual([]);
  });

  it('ends its work with the paired environment before the CLI stops waiting, when the command reached the server late', async () => {
    const { store, commands, caller, peerCalls, harnesses } = commanding();

    harnesses.add('slow', { session: () => ({ authorizeReport: () => ({ reread: () => new Promise<void>(() => {}) }) }) } as unknown as HarnessKind);
    store.sessions.updateSession('s1', { harness: 'slow' });
    replied(store);
    // The CLI waits until 4 s from now: the caller check stops 0.5 s before, at 3.5 s, and so does the message.
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: 'Hi.', answerBy: 4_000 })).toEqual({ outcome: 'sent' });
    expect(peerCalls).toEqual([['message', 'env-laptop', expect.anything(), 3_500, 3_500]]);
    expect(await commands.list({ ...caller('s1'), targetEnvironment: 'laptop', answerBy: 12_000 })).toMatchObject({ lines: [expect.stringMatching(/^laptop:s-50/)] });
    // Arriving at 3.5 s, its own 9 s would end at 12.5 s; the CLI's wait ends first, at 11.5 s with the margin. The caller check took its 5 s.
    expect(peerCalls[1]).toEqual(['list', 'env-laptop', 'p', 11_500, 8_500]);
  });

  it('gives the paired environment what is left of one deadline from when the command arrived, after a slow caller check', async () => {
    const { store, commands, caller, peerCalls, harnesses } = commanding();

    // A harness whose caller check asks for a read that never comes waits its whole budget.
    harnesses.add('slow', { session: () => ({ authorizeReport: () => ({ reread: () => new Promise<void>(() => {}) }) }) } as unknown as HarnessKind);
    store.sessions.updateSession('s1', { harness: 'slow' });
    replied(store);
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: 'Hi.' })).toEqual({ outcome: 'sent' });
    // The check waited 5 s; the message had until 9 s after the command arrived.
    expect(peerCalls).toEqual([['message', 'env-laptop', expect.anything(), PEER_COMMAND_MS, 5_000]]);
  });
});

describe("a message held for the operator's Allow", () => {
  /** s1 holds a first message to laptop:s-51 for the operator's Allow; its ID. */
  const holding = async (fixture: ReturnType<typeof commanding>, text = 'Run the Linux build.\nThen report.') => {
    expect(await fixture.commands.send({ ...fixture.caller('s1'), target: 'laptop:s-51', text })).toEqual({ outcome: 'waiting' });

    return fixture.store.approvals.forSession('s1')!.id;
  };

  it('shows as a server request in the session it waits in, with its first line and the whole message when it has more', async () => {
    const fixture = commanding();
    const id = await holding(fixture);
    const s1 = fixture.store.sessions.session('s1')!;

    expect(fixture.commands.serverRequests(s1)).toEqual([{ kind: 'message-approval', id, machine: 'laptop', target: 's-51', summary: 'Run the Linux build.', detail: 'Run the Linux build.\nThen report.', since: 0 }]);
    expect(fixture.commands.serverRequests(fixture.store.sessions.session('s2')!)).toEqual([]);
    // It is in the store, so a restarted server shows it and takes its answer.
    expect(fixture.make().serverRequests(s1)).toHaveLength(1);
  });

  it('on Allow, lets the work item message laptop, sends the message once and tells the session the outcome as Volant Code', async () => {
    const fixture = commanding();
    const { store, commands, caller, peerCalls, messages, sent, background } = fixture;
    const id = await holding(fixture);

    expect(commands.answerApproval('s1', id, 'allow')).toEqual({ answered: true });
    // Taken out and granted before anything is sent.
    expect(store.approvals.forSession('s1')).toBeNull();
    expect(store.approvals.granted(1, 'env-laptop', 'message')).toBe(true);
    await Promise.all(background);
    expect(peerCalls).toEqual([['message', 'env-laptop', { project: 'p', from: { session: 's1', harness: 'Claude', title: 'Fix the login bug' }, target: 's-51', text: 'Run the Linux build.\nThen report.' }, PEER_COMMAND_MS, 0]]);
    expect(sent).toEqual([{ type: 'session-messaged', sessionId: 's1', sent: true, other: 'Codex session s-50 on laptop', title: 'Port the importer' }]);
    expect(messages).toEqual([[{ server: true }, 's1', '[from Volant Code]\nYour message to laptop:s-51 was sent.']]);

    // Later messages from the work item to laptop go at once, from a later session of it too.
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-52', text: 'And this.' })).toEqual({ outcome: 'sent' });
    expect(peerCalls).toHaveLength(2);
  });

  it('on Deny, tells the session, grants nothing and holds the next first message again', async () => {
    const fixture = commanding();
    const { store, commands, caller, peerCalls, messages } = fixture;
    const id = await holding(fixture);

    expect(commands.answerApproval('s1', id, 'deny')).toEqual({ answered: true });
    expect(messages).toEqual([[{ server: true }, 's1', '[from Volant Code]\nThe operator did not allow your message to laptop:s-51.']]);
    expect(store.approvals.granted(1, 'env-laptop', 'message')).toBe(false);
    expect(peerCalls).toEqual([]);
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-51', text: 'Please?' })).toEqual({ outcome: 'waiting' });
  });

  it('takes one answer: a second Allow or a Deny after an Allow is refused, and the message goes once', async () => {
    const fixture = commanding();
    const { commands, peerCalls, messages, background } = fixture;
    const id = await holding(fixture);

    expect(commands.answerApproval('s1', id, 'allow')).toEqual({ answered: true });
    expect(commands.answerApproval('s1', id, 'allow')).toEqual({ refused: 'This message was already answered.' });
    expect(commands.answerApproval('s1', id, 'deny')).toEqual({ refused: 'This message was already answered.' });
    await Promise.all(background);
    expect(peerCalls).toHaveLength(1);
    expect(messages).toHaveLength(1);
  });

  it('tells the session when the allowed message was not delivered, and notes it when the session cannot be told', async () => {
    const fixture = commanding();
    const { commands, peer, messages, notes, background } = fixture;
    const id = await holding(fixture);

    peer.answer = { notSent: 'laptop could not be reached: connect ECONNREFUSED' };
    commands.answerApproval('s1', id, 'allow');
    await Promise.all(background);
    expect(messages).toEqual([[{ server: true }, 's1', '[from Volant Code]\nThe operator allowed your message to laptop:s-51, but it was not sent: laptop could not be reached: connect ECONNREFUSED']]);

    const refusing = commanding();
    const held = await holding(refusing);
    const told = refusing.make({ message: () => ({ refused: 'This session has ended.' }) });

    expect(told.answerApproval('s1', held, 'deny')).toEqual({ answered: true });
    expect(refusing.notes).toEqual([['s1', 'The operator did not allow your message to laptop:s-51. Volant Code could not tell the session: This session has ended.']]);
    expect(notes).toEqual([]);
  });

  it('tells the session an allowed message may have arrived when laptop did not answer after it went out', async () => {
    const fixture = commanding();
    const { commands, peer, messages, background } = fixture;
    const id = await holding(fixture);

    peer.answer = { unknown: 'laptop did not answer' };
    commands.answerApproval('s1', id, 'allow');
    await Promise.all(background);
    expect(messages).toEqual([[{ server: true }, 's1', '[from Volant Code]\nThe operator allowed your message to laptop:s-51; laptop did not answer, so it may have arrived.']]);
  });

  it('answers a session the idle release ended, whose message from Volant Code resumes it', async () => {
    const fixture = commanding();
    const id = await holding(fixture);

    fixture.store.sessions.updateSession('s1', { state: 'ended' });
    expect(fixture.commands.serverRequests(fixture.store.sessions.session('s1')!)).toHaveLength(1);
    expect(fixture.commands.answerApproval('s1', id, 'deny')).toEqual({ answered: true });
    expect(fixture.messages).toEqual([[{ server: true }, 's1', '[from Volant Code]\nThe operator did not allow your message to laptop:s-51.']]);
  });

  it('drops a held message whose session a newer one replaced, or whose work item is done, with a note, on an answer or a sweep', async () => {
    const fixture = commanding();
    const { store, commands, notes, peerCalls } = fixture;
    const id = await holding(fixture);

    store.sessions.insertSession({ ...store.sessions.session('s1')!, id: 's6', shortId: 'short-s6', launchId: 'L-s6', state: 'running', currentAt: undefined as never, currents: undefined as never });
    expect(commands.serverRequests(store.sessions.session('s1')!)).toEqual([]);
    expect(commands.answerApproval('s1', id, 'allow')).toEqual({ refused: "The session that made the request is no longer the current session of a work item. The message was dropped." });
    expect(store.approvals.granted(1, 'env-laptop', 'message')).toBe(false);
    expect(notes).toEqual([['s1', "The message to laptop:s-51 waiting for approval was dropped: The session that made the request is no longer the current session of a work item."]]);

    const done = commanding();
    await holding(done);
    done.store.work.updateWorkItem(1, { status: 'done' });
    done.commands.sweep();
    expect(done.store.approvals.forSession('s1')).toBeNull();
    expect(done.notes).toEqual([['s1', 'The message to laptop:s-51 waiting for approval was dropped: The work item of the session that made the request is done.']]);
    // A second sweep finds nothing.
    done.commands.sweep();
    expect(done.notes).toHaveLength(1);
    expect(peerCalls).toEqual([]);
  });
});
describe('the message-approval-answer route', () => {
  /** A page that shows session s1 of work item 1, as the router's scope check sees it. */
  const pageScopes = { isPage: (key: string) => key.startsWith('page-'), scope: (key: string) => ({ kind: 'page', key, folder: null, title: '', scopeGen: 1, workItemId: 1, cwd: null, sessionId: 's1' }) as unknown as PageScope };

  it('answers a repeated opId with the first answer, and another operation\'s answer as already answered, sending once', async () => {
    const fixture = commanding();
    const { store, commands, caller, peerCalls, background } = fixture;

    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-51', text: 'Hi.' })).toEqual({ outcome: 'waiting' });

    const id = store.approvals.forSession('s1')!.id;
    const ports = { operations: store.operations, actor: (key: string) => (key.startsWith('page-') ? 'phone' : null), now: () => 1 };
    const routed = scopedBy({ answerApproval: commands.answerApproval.bind(commands) }, pageScopes);
    const body = (opId: string, decision: string) => ({ pageKey: 'page-1', scopeGen: 1, opId, sessionId: 's1', approvalId: id, decision });

    expect(await messageApprovalVia(routed, ports, body('op-1', 'allow'))).toEqual({ status: 200, body: { answered: true } });
    expect(await messageApprovalVia(routed, ports, body('op-1', 'allow'))).toEqual({ status: 200, body: { answered: true } });
    expect(await messageApprovalVia(routed, ports, body('op-2', 'deny'))).toEqual({ status: 409, body: { error: 'This message was already answered.' } });
    expect((await messageApprovalVia(routed, ports, body('op-3', 'maybe'))).status).toBe(400);
    await Promise.all(background);
    expect(peerCalls).toHaveLength(1);
  });
});

describe('SessionCommands.newItem on a paired environment', () => {
  const NEW = { targetEnvironment: 'laptop', text: 'Run the Linux build.\nvsc_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', title: 'Linux vsc_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', harness: 'codex', model: 'gpt-5.5', folder: 'D:\\git\\app' };
  const REQUEST = {
    project: 'p',
    from: { session: 's1', harness: 'Claude', title: 'Fix the login bug' },
    harness: 'codex',
    title: 'Linux vsc_[redacted]',
    model: 'gpt-5.5',
    folder: 'D:\\git\\app',
    text: 'Run the Linux build.\nvsc_[redacted]',
  };

  it("holds a work item's first request for the operator's Allow, redacted, with its options on the card, and refuses a second", async () => {
    const { store, commands, caller, peerCalls, changes } = commanding();

    expect(await commands.newItem({ ...caller('s1'), ...NEW })).toEqual({ outcome: 'waiting' });
    expect(peerCalls).toEqual([]);
    expect(changes.count).toBe(1);

    const held = store.approvals.forSession('s1')!;

    expect(held).toMatchObject({ kind: 'new', target: null, machine: 'laptop', environment: 'env-laptop', text: REQUEST.text, options: { harness: 'codex', title: REQUEST.title, model: 'gpt-5.5', folder: 'D:\\git\\app' } });
    expect(commands.serverRequests(store.sessions.session('s1')!)).toEqual([
      { kind: 'new-approval', id: held.id, machine: 'laptop', options: 'Codex · gpt-5.5, in D:\\git\\app, titled "Linux vsc_[redacted]"', summary: 'Run the Linux build.', detail: REQUEST.text, since: 0 },
    ]);
    expect(await commands.newItem({ ...caller('s1'), ...NEW })).toEqual({ refused: "A new work item to laptop already waits for the operator's Allow." });
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: 'Hi.' })).toEqual({ refused: "A new work item to laptop already waits for the operator's Allow." });
  });

  it('on Allow, grants new work items there and no messages, asks once, records the made session, lets the two message each other and tells the outcome', async () => {
    const { store, commands, caller, peerCalls, sent, notes, messages, background, peer } = commanding();

    await commands.newItem({ ...caller('s1'), ...NEW });
    const id = store.approvals.forSession('s1')!.id;

    expect(commands.answerApproval('s1', id, 'allow')).toEqual({ answered: true });
    expect(commands.answerApproval('s1', id, 'allow')).toEqual({ refused: 'This message was already answered.' });
    expect([store.approvals.granted(1, 'env-laptop', 'new'), store.approvals.granted(1, 'env-laptop', 'message')]).toEqual([true, false]);
    await Promise.all(background);
    expect(peerCalls).toEqual([['new', 'env-laptop', REQUEST, PEER_COMMAND_MS, 0]]);
    expect(sent).toEqual([{ type: 'session-messaged', sessionId: 's1', sent: true, other: 'Codex session s-60 on laptop', title: 'Run the Linux build' }]);
    expect(notes).toEqual([['s1', `Started a Codex session s-60 on laptop in a new work item · Run the Linux build:\n${REQUEST.text}`]]);
    expect(messages).toEqual([[{ server: true }, 's1', '[from Volant Code]\nYour work item on laptop started; its session is laptop:s-60.']]);
    expect(store.conversations.mayReply('s1', 'env-laptop', 's-60')).toBe(true);

    peer.answer = { outcome: 'sent', session: 's-60', harness: 'Codex', title: 'Run the Linux build' };
    // The made session takes messages without a card; another session there still needs one.
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-60', text: 'Status?' })).toEqual({ outcome: 'sent' });
    expect(await commands.send({ ...caller('s1'), target: 'laptop:s-50', text: 'Hi.' })).toEqual({ outcome: 'waiting' });
    expect(store.approvals.forSession('s1')).toMatchObject({ kind: 'message', target: 's-50' });

    // A later request from the work item goes at once and prints the made session.
    store.approvals.consume(store.approvals.forSession('s1')!.id, 's1');
    expect(await commands.newItem({ ...caller('s1'), ...NEW })).toEqual({ id: 'laptop:s-60' });
    expect(peerCalls.filter((one) => one[0] === 'new')).toHaveLength(2);
  });

  it('keeps the held request through a restart, whose server shows it and sends it once on Allow', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'volant-new-held-'));
    const path = join(dir, 'volant.db');

    migrated.write(path);

    const before = Store.open(path);
    const { commands, make, caller, peerCalls, messages, background } = commanding(before);

    expect(await commands.newItem({ ...caller('s1'), ...NEW })).toEqual({ outcome: 'waiting' });
    stores.splice(stores.indexOf(before), 1);
    before.close();

    const after = Store.open(path);

    stores.push(after);

    const restarted = make({
      sessions: after.sessions,
      work: after.work,
      credentials: after.credentials,
      approvals: after.approvals,
      transaction: (fn) => after.transaction(fn),
      mayReply: (sessionId, environment, peerSession) => after.conversations.mayReply(sessionId, environment, peerSession),
      addReplyGrant: (sessionId, environment, peerSession) => after.conversations.addReplyGrant(sessionId, environment, peerSession, 0),
      stage: (sessionId) => after.conversations.latestState(sessionId)?.headline ?? null,
      message: (from, to, text) => (messages.push([from, to, text]), { queued: false, id: `m-${messages.length}` }),
    });
    const [held] = restarted.serverRequests(after.sessions.session('s1')!);

    expect(held).toMatchObject({ kind: 'new-approval', machine: 'laptop', summary: 'Run the Linux build.' });
    expect(restarted.answerApproval('s1', held!.id, 'allow')).toEqual({ answered: true });
    expect(restarted.answerApproval('s1', held!.id, 'allow')).toEqual({ refused: 'This message was already answered.' });
    await Promise.all(background);
    expect(peerCalls).toEqual([['new', 'env-laptop', REQUEST, PEER_COMMAND_MS, 0]]);
    expect([after.approvals.granted(1, 'env-laptop', 'new'), after.approvals.granted(1, 'env-laptop', 'message')]).toEqual([true, false]);
    expect(after.conversations.mayReply('s1', 'env-laptop', 's-60')).toBe(true);
    expect(messages).toEqual([[{ server: true }, 's1', '[from Volant Code]\nYour work item on laptop started; its session is laptop:s-60.']]);
    after.close();
    stores.splice(stores.indexOf(after), 1);
    rmSync(dir, { recursive: true, force: true });
  });

  it('on Deny, tells the session and grants nothing; a message grant does not let it make work items', async () => {
    const { store, commands, caller, peerCalls, messages } = commanding();

    store.approvals.grant(1, 'env-laptop', 'message', 0);
    expect(await commands.newItem({ ...caller('s1'), ...NEW })).toEqual({ outcome: 'waiting' });
    expect(commands.answerApproval('s1', store.approvals.forSession('s1')!.id, 'deny')).toEqual({ answered: true });
    expect(messages).toEqual([[{ server: true }, 's1', '[from Volant Code]\nThe operator did not allow your new work item on laptop.']]);
    expect(store.approvals.granted(1, 'env-laptop', 'new')).toBe(false);
    expect(peerCalls).toEqual([]);
  });

  it('says whether a granted request made a blocked work item, surely made nothing, or may have made one', async () => {
    const { store, commands, caller, peer, notes, sent } = commanding();

    store.approvals.grant(1, 'env-laptop', 'new', 0);
    peer.made = { outcome: 'blocked', title: 'Run the Linux build', reason: 'No model is set for Codex.' };
    expect(await commands.newItem({ ...caller('s1'), ...NEW })).toEqual({ refused: 'Made the work item "Run the Linux build" on laptop, but its session did not start: No model is set for Codex.' });
    expect(notes).toEqual([['s1', 'Made the work item "Run the Linux build" on laptop, but its session did not start: No model is set for Codex.']]);
    expect(store.conversations.mayReply('s1', 'env-laptop', 's-60')).toBe(false);

    peer.made = { notSent: 'Sessions on desk may not start work items on laptop.' };
    expect(await commands.newItem({ ...caller('s1'), ...NEW })).toEqual({ refused: 'The work item was not made: Sessions on desk may not start work items on laptop.' });

    peer.made = { unknown: 'laptop did not answer' };
    expect(await commands.newItem({ ...caller('s1'), ...NEW })).toEqual({ refused: "laptop did not answer; the work item may have been made, so check laptop's work items on the page before you run it again." });
    expect(await commands.newItem({ ...caller('s1'), ...NEW, text: 'x'.repeat(10_001) })).toEqual({ refused: 'The message has 10001 characters; a message to another environment holds at most 10000.' });
    expect(sent).toEqual([]);
  });

  it('refuses a child caller, an unknown environment, and ends its work before the CLI stops waiting', async () => {
    const { store, commands, caller, peerCalls } = commanding();

    expect(await commands.newItem({ ...caller('c1'), ...NEW })).toEqual({ refused: CHILD_COMMANDS });
    expect(await commands.newItem({ ...caller('s1'), ...NEW, targetEnvironment: 'desk' })).toEqual({ refused: 'This environment is not paired with desk. Pair the environments in Settings › Devices.' });

    store.approvals.grant(1, 'env-laptop', 'new', 0);
    expect(await commands.newItem({ ...caller('s1'), ...NEW, answerBy: 4_000 })).toEqual({ id: 'laptop:s-60' });
    expect(peerCalls).toEqual([['new', 'env-laptop', REQUEST, 3_500, 0]]);
  });

  it('drops a held request whose session is no longer current, naming the new work item', () => {
    const { store, commands, notes } = commanding();

    store.approvals.hold({ sessionId: 's1', workItemId: 1, environment: 'env-laptop', machine: 'laptop', kind: 'new', target: null, options: { harness: 'codex' }, text: 'Go.', at: 0 });
    store.work.updateWorkItem(1, { status: 'done' });
    commands.sweep();
    expect(notes).toEqual([['s1', 'The new work item on laptop waiting for approval was dropped: The work item of the session that made the request is done.']]);
    expect(store.approvals.all()).toEqual([]);
  });
});
