import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { sendLegacyPrompt } from './legacyPrompt.js';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { conversationRules, markerState, projectSlug, readMarkers, isHeld } from '@volant/claude';
import type { RosterEntry, Exec, ExecResult } from '@volant/claude';
import { AppServer, AppServerRunner, CODEX_INSTRUCTIONS, CodexConversationAdapter, CodexTerminals, threadRecord } from '@volant/codex';
import type { Json } from '@volant/codex';
import { BACKOFF_MS, CLI_MARGIN_MS } from '@volant/domain/transitions/limit';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { MESSAGES } from '../flow/flow.js';
import { Store } from '../db/store.js';
import { parsePlaybook } from '@volant/domain/settings/playbook';
import { QUESTION_CARD, markOf } from '@volant/domain/list/group';
import { sessionViewOf } from '@volant/domain/harnesses/harness';
import { NotWritten } from '@volant/domain/harnesses/sessionWrites';
import type { ContextResult, PolledTicket, PollResult, Source } from '@volant/domain/contract/source';
import type { Playbook } from '@volant/domain/settings/playbook';
import type { Session, Ticket } from '@volant/domain/model';
import type { SessionRunner, StartAction, StopAction, StopFailure } from '@volant/domain/contract/harness';
import type { Settings } from '@volant/domain/settings/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../settings/config.js';
import { PageScopes } from '../access/pageScopes.js';
import { PageEvents } from '../page/pageEvents.js';
import { WAKE_MS } from '../lifecycle/minuteTimer.js';
import { questionCardOpen } from '../flow/flowRunner.js';
import { repoKeysOf } from '../read-model/snapshot.js';
import { SESSION_RELAUNCHED } from '../sessions/heldSessions.js';
import { RECHECK_MS } from '../sessions/reportService.js';
import { triageText } from '../triage/triageRunner.js';
import { BUILT_IN_HARNESSES } from './harnesses.js';
import type { ServiceParts, Services } from '../root.js';
import { doneSince } from '../read-model/rows.js';
import { readModel } from '../read-model/readModel.js';
import { questionIndex } from '../conversation/questions.js';
import { useServicesHome, T0, home, playbook, writeMarker, PLAYBOOKS, config, ok, fail, issue, deferred, FakeCodex, setup, resume, resumedElsewhere, fakeRunner, readMarkersOf } from './servicesFixtures.js';
import { ServerRestart } from '../lifecycle/restart.js';
import { LINK_KINDS } from './linkKinds.js';

/** A Codex thread's artifact folder, in the test's own home. */
const codexArtifacts = (_cwd: string, workItemId: number) => join(home, '.volant', 'artifacts', `w${workItemId}`);
import { ChildResults } from '../conversation/childResults.js';
import { RESULT_SETTLE_MS } from '@volant/domain/conversation/childResults';
import { WORK_ACTIONS } from './workActions.js';
import { claudeService } from './claudeService.js';

useServicesHome();

describe('focus', () => {
  const ISSUE = 'https://github.com/o/r/issues/7';
  const COMMENT = `${ISSUE}#issuecomment-1`;
  const LATER = `${ISSUE}#issuecomment-2`;
  const focused = (focus: string) => ok(JSON.stringify({ subtype: 'success', structured_output: { playbook: 'dev:develop', focus } }));
  const waiting = (): Config => ({
    ...config(),
    playbooks: new Map([playbook('triage:github', { description: 'Triage', kind: 'triage', template: 'Classify.' }), playbook('dev:develop', { description: 'Build it', focus: 'ticket', template: 'Build {{ticket.sourceKey}}.' })]),
  });

  it("offers the source's anchor ids, focuses the ticket after a failed triage, and stores the chosen comment's URL from Retry's triage", async () => {
    const { store, cli, source, services, activity } = setup(waiting());
    source.result = { tickets: [{ ...issue('7'), url: ISSUE }] };
    source.context = async () => {
      return {
        context: 'Issue 7 [ticket]\n### alice, 2026-10-01 [c1]\nPlease fix.\n### bob, 2026-10-02 [c2]\nStill broken.',
        anchors: [
          { id: 'ticket', url: ISSUE, page: 'ticket' },
          { id: 'c1', url: COMMENT, page: 'ticket' },
          { id: 'c2', url: LATER, page: 'ticket' },
        ],
      };
    };
    cli.classifyResult = fail('API Error: 529');

    await services.sources.poll('github');
    await activity.settled();

    const schema = JSON.parse(cli.calls.find((call) => call[1] === '-p')![5]!);
    expect(schema.properties.focus).toEqual({ type: 'string', enum: ['ticket', 'c1', 'c2'] });
    expect(services.snapshot().workItems[0]).toMatchObject({ status: 'failed', focus: ISSUE });

    cli.classifyResult = focused('c1');
    services.flow.send({ type: 'retry', workItemId: 1 });
    await activity.settled();
    expect(store.work.triage(2)?.focus).toBe(COMMENT);
    expect(services.snapshot().workItems[0]).toMatchObject({ status: 'unstarted', focus: COMMENT });
  });

  it("lists the playbook choices of an unstarted work item, and keeps its focus when Start chooses another", async () => {
    const cfg = waiting();
    cfg.playbooks.set('dev:other', { ...cfg.playbooks.get('dev:develop')!, name: 'dev:other' });
    const { cli, source, services, activity } = setup(cfg);
    source.result = { tickets: [{ ...issue('7'), url: ISSUE }] };
    source.context = async () => ({ context: 'Issue 7 [ticket]\n### alice, 2026-10-01 [c1]\nPlease fix.', anchors: [{ id: 'ticket', url: ISSUE, page: 'ticket' }, { id: 'c1', url: COMMENT, page: 'ticket' }] });
    cli.classifyResult = focused('c1');

    await services.sources.poll('github');
    await activity.settled();
    expect(services.snapshot().workItems[0]).toMatchObject({ status: 'unstarted', playbook: 'dev:develop', playbookChoices: ['dev:develop', 'dev:other'] });

    expect(services.flow.send({ type: 'start', workItemId: 1, playbook: 'dev:other' }).refused).toBeNull();
    expect(services.snapshot().workItems[0]).toMatchObject({ playbook: 'dev:other', playbookChoices: [], focus: COMMENT });
  });

  it('focuses the ticket when the source tags no anchors', async () => {
    const { store, cli, source, services, activity } = setup(waiting());
    source.result = { tickets: [{ ...issue('7'), url: ISSUE }] };
    cli.classifyResult = focused('c1');

    await services.sources.poll('github');
    await activity.settled();

    expect(JSON.parse(cli.calls.find((call) => call[1] === '-p')![5]!).properties).not.toHaveProperty('focus');
    expect(store.work.triage(1)?.focus).toBeNull();
    expect(services.snapshot().workItems[0]?.focus).toBe(ISSUE);
  });
});

describe('activity since the earlier work item', () => {
  const NOTE = 'Earlier work: a dev:question work item for this ticket handled the activity up to 2026-10-03 12:00 UTC, so that activity is background.';

  /** Marks issue 7's first work item done at T0, then reassigns it an hour later, so work item 2 triages to the auto-starting dev:develop. */
  async function reassigned(activityAt: number | null | undefined) {
    let now = T0;
    const cfg = { ...config(), playbooks: new Map([...PLAYBOOKS, playbook('dev:question', { description: 'Answer it', template: 'Answer {{ticket.sourceKey}}.' })]) };
    const env = setup(cfg, () => now);
    env.source.result = { tickets: [issue('7')] };
    env.source.context = async () => ({ context: 'Issue 7 text', ...(activityAt === undefined ? {} : { activityAt }) });
    env.cli.classifyResult = ok(JSON.stringify({ subtype: 'success', structured_output: { playbook: 'dev:question' } }));

    await env.services.sources.poll('github');
    await env.activity.settled();
    env.services.flow.send({ type: 'mark-done', workItemId: 1 });
    env.source.result = { tickets: [] };
    await env.services.sources.poll('github');

    now = T0 + 60 * 60_000;
    env.cli.classifyResult = ok(JSON.stringify({ subtype: 'success', structured_output: { playbook: 'dev:develop' } }));
    env.source.result = { tickets: [issue('7')] };
    await env.services.sources.poll('github');
    await env.activity.settled();

    return env;
  }

  it('tells triage that nothing is newer and leaves an auto-starting playbook unstarted when no activity is newer, or there is none', async () => {
    for (const activityAt of [T0 - 60_000, T0, null]) {
      const { store } = await reassigned(activityAt);

      expect(store.work.triage(2)?.context).toBe(`Current time: 2026-10-03 13:00 UTC\n\n${NOTE} Nothing from anyone else in the activity below is newer, so nothing new asks for an action.\n\nIssue 7 text`);
      expect({ activityAt, ...store.work.workItem(2) }).toMatchObject({ activityAt, status: 'unstarted', playbook: 'dev:develop' });
      expect(store.ticketHistory(1)?.events.find((event) => event.type === 'triage-succeeded' && event.workItemId === 2)?.fact).toMatchObject({ type: 'triaged', playbook: 'dev:develop', stale: true });
    }
  });

  it('starts the playbook, naming the earlier work item without saying nothing is newer, when activity is newer or the source reports none', async () => {
    for (const activityAt of [T0 + 1, undefined]) {
      const { store } = await reassigned(activityAt);

      expect(store.work.triage(2)?.context).toBe(`Current time: 2026-10-03 13:00 UTC\n\n${NOTE}\n\nIssue 7 text`);
      expect({ activityAt, status: store.work.workItem(2)?.status }).toEqual({ activityAt, status: 'running' });
      expect(store.ticketHistory(1)?.events.find((event) => event.type === 'triage-succeeded' && event.workItemId === 2)?.fact).toMatchObject({ type: 'triaged', stale: false });
    }
  });
});

describe('Codex app-server resume', () => {
  async function stopped(cfg = config({ harness: 'codex' })) {
    // A Codex client the test answers, which no request leaves.
    const appServer = new AppServer({ launch: () => ({ file: 'unused', args: [], program: 'unused' }), codexHome: '/test', env: {}, log: () => {}, connect: async () => Promise.reject(new Error('no daemon in tests')) });
    // The runner checks the connection before it judges a join; the tests answer `request` themselves.
    vi.spyOn(appServer, 'ready').mockResolvedValue({ send: () => {}, ping: async () => true, close: () => {} });
    const h = setup(cfg, () => T0, { appServer });
    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: 'D:/repo' });
    await h.activity.settled();
    const started = h.store.sessions.session('s1')!;
    expect(started).toMatchObject({ harnessRecord: threadRecord(null) });
    h.services.flow.send({ type: 'stop-succeeded', sessionId: 's1', reason: 'operator' });
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended' });
    return { ...h, started, appServer };
  }

  it('offers a Codex session no question report, since it asks in a card as a Claude session does', async () => {
    const h = setup(config({ harness: 'codex' }));
    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: 'D:/repo' });
    await h.activity.settled();

    expect(h.store.sessions.session('s1')!.reports).toContain('stage');
    expect(h.store.sessions.session('s1')!.reports).not.toContain('question');
    h.services.stop(); h.store.close();
  });

  it("starts a Codex thread with Codex's contract and conversation rules as its developer instructions", async () => {
    const appServer = new AppServer({ launch: () => ({ file: 'unused', args: [], program: 'unused' }), codexHome: '/test', env: {}, log: () => {}, connect: async () => Promise.reject(new Error('no daemon in tests')) });
    const starts: Json[] = [];
    vi.spyOn(appServer, 'request').mockImplementation(async (method, params = {}) => {
      if (method === 'thread/start') {
        starts.push(params);
        return { thread: { id: 'thread-1' } };
      }
      return {};
    });
    const h = setup(config({ harness: 'codex' }), () => T0, { appServer, codexAppServer: undefined });
    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: home });
    await h.activity.settled();

    expect(h.store.sessions.session('s1')).toMatchObject({ nativeSessionId: 'thread-1' });
    expect(starts).toHaveLength(1);
    expect(starts[0]!['developerInstructions']).toMatch(/^Report to Volant Code with these commands:\n[\s\S]*\n\n## Conversation view\n/);
    expect(starts[0]!['developerInstructions']).toContain(`\`ready for review\`.\n${CODEX_INSTRUCTIONS.view}\n`);
    h.services.stop(); h.store.close();
  });

  it("gives a Codex child no question card rules at its start or in the contract its reinjection reads, and its parent the card rules", async () => {
    const appServer = new AppServer({ launch: () => ({ file: 'unused', args: [], program: 'unused' }), codexHome: '/test', env: {}, log: () => {}, connect: async () => Promise.reject(new Error('no daemon in tests')) });
    const starts: Json[] = [];
    vi.spyOn(appServer, 'request').mockImplementation(async (method, params = {}) => {
      if (method === 'thread/start') {
        starts.push(params);
        return { thread: { id: `thread-${starts.length}` } };
      }
      return {};
    });
    const h = setup(config({ harness: 'codex' }), () => T0, { appServer, codexAppServer: undefined });
    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: home });
    await h.activity.settled();
    expect(h.services.flow.send({ type: 'child-start', sessionId: 's1', prompt: '[from parent Codex session s1]\nCheck it.', harness: 'codex', label: 'Codex' }).refused).toBeNull();
    await h.activity.settled();

    const [parent, child] = starts.map((one) => String(one['developerInstructions']));
    const ask = 'When you need a decision, end your turn with the question in your reply, not with your harness\'s question tool; your reply goes to the session that started you';

    expect(parent).toContain('Ask with a card only for a real decision');
    expect(child).toContain(ask);
    for (const text of [child!, h.services.reports.sessionContract(h.store.sessions.session('s2')!)]) {
      for (const marker of ['{#', '[withdraw', '[answers]', 'a card']) expect(text).not.toContain(marker);
    }
    h.services.stop(); h.store.close();
  });

  it("gives Codex's conversation adapter the Codex session of a thread when a later Claude session has the same native ID", async () => {
    const appServer = new AppServer({ launch: () => ({ file: 'unused', args: [], program: 'unused' }), codexHome: '/test', env: {}, log: () => {}, connect: async () => Promise.reject(new Error('no daemon in tests')) });
    const listen = vi.spyOn(appServer, 'listen');
    const h = setup(config({ harness: 'codex' }), () => T0, { appServer });
    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: 'D:/repo' });
    await h.activity.settled();
    const thread = h.store.sessions.session('s1')!;
    sendLegacyPrompt(h.store, h.services.flow, { prompt: 'Other', repoRoot: 'D:/repo' }, T0);
    const other = h.store.work.workItemsForTicket(h.store.work.tickets('adhoc').at(-1)!.id)[0]!;
    h.store.sessions.insertSession({ ...thread, id: 'claude-1', workItemId: other.id, harness: 'claude', harnessRecord: null, startedAt: T0 + 1 });
    const noted: string[] = [];
    const unexpected = () => { throw new Error('Unexpected call'); };

    h.services.harnesses.get('codex')!.conversation({ store: h.store, changed: () => {}, sink: (session) => ({ message: unexpected, reply: unexpected, note: () => void noted.push(session.id) }), sessionLog: unexpected, screen: unexpected, input: { reserve: unexpected, write: unexpected, cannotType: unexpected }, now: () => T0, newId: () => 'id', harnessTitle: unexpected, viewChanged: () => {}, permissionEnded: unexpected, delivery: unexpected, undelivered: unexpected, modelSwitched: unexpected, log: () => {} });
    for (const [listener] of listen.mock.calls) listener({ method: 'warning', params: { threadId: thread.nativeSessionId!, message: 'Disk is slow' } });

    expect(h.store.sessions.sessionByNativeId(thread.nativeSessionId!)!.id).toBe('claude-1');
    expect(noted).toEqual([thread.id]);
    h.services.stop(); h.store.close();
  });

  it('resumes an ended thread once with the start options, and holds it again under a new launch', async () => {
    const h = await stopped(config({ harness: 'codex', harnesses: { codex: { permissionMode: 'acceptEdits', model: 'gpt-test' } } }));
    const resumes: Json[] = [];
    vi.spyOn(h.appServer, 'request').mockImplementation(async (method, params = {}) => {
      if (method === 'thread/resume') resumes.push(params);
      return {};
    });
    expect(await Promise.all([resume(h, 's1'), resume(h, 's1')])).toEqual([null, null]);
    // The thread resumes in its folder with Accept edits' sandbox and approvals, and with no model, so it keeps the one it ran with, not the configured one.
    expect(resumes).toEqual([expect.objectContaining({ threadId: h.started.nativeSessionId, excludeTurns: true, cwd: 'D:/repo', approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write' })]);
    expect(resumes[0]).not.toHaveProperty('model');
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', released: false, endedAt: null });
    expect(h.store.sessions.session('s1')!.launchId).not.toBe(h.started.launchId);
    expect(h.logs).toContain('session s1 resumed in the Codex daemon');
    // A live session is not resumed again.
    expect(await resume(h, 's1')).toBeNull();
    expect(resumes).toHaveLength(1);
    h.services.stop(); h.store.close();
  });

  it('resumes an ended child thread for a message, though a newer session of its work item is current, giving it a child\'s instructions', async () => {
    const h = await stopped();
    const resumes: Json[] = [];
    const injected: string[] = [];
    vi.spyOn(h.appServer, 'request').mockImplementation(async (method, params = {}) => {
      if (method === 'thread/resume') resumes.push(params);
      if (method === 'thread/inject_items') injected.push(JSON.stringify(params));
      return {};
    });
    const { currentAt: _currentAt, currents: _currents, ...row } = h.started;

    // s1 is the child of the current session p1.
    h.store.sessions.insertSession({ ...row, id: 'p1', nativeSessionId: 'thread-p1', startedAt: T0 + 1, state: 'idle', endedAt: null });
    h.store.sessions.updateSession('s1', { kind: 'child', parentId: 'p1' });
    expect(h.store.sessions.sessionsFor(h.started.workItemId).at(-1)?.id).toBe('p1');
    expect(await resume(h, 's1')).toBeNull();
    expect(resumes).toEqual([expect.objectContaining({ threadId: h.started.nativeSessionId })]);
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', endedAt: null });
    // Its thread had no instructions recorded, so the resume gives it the current ones: a child's, with no card rules.
    expect(injected).toHaveLength(1);
    expect(injected[0]).toContain('When you need a decision, end your turn with the question in your reply');
    for (const marker of ['{#', '[withdraw', '[answers]', 'a card']) expect(injected[0]).not.toContain(marker);
    h.services.stop(); h.store.close();
  });

  it('leaves the session ended with why when Codex refuses, and follows a resume another Codex client made', async () => {
    const h = await stopped();
    const configure = vi.spyOn(AppServerRunner.prototype, 'configure').mockRejectedValueOnce(new Error('thread not found'));
    expect(await resume(h, 's1')).toContain('thread not found');
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended' });
    configure.mockResolvedValue();
    resumedElsewhere(h, 'unknown-thread');
    resumedElsewhere(h, h.started.nativeSessionId!);
    await h.activity.settled();
    expect(configure).toHaveBeenCalledTimes(2);
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle' });
    h.services.stop(); h.store.close();
  });
});

describe('Codex sessions a roster read could not observe', () => {
  it('neither ends a session the read names unobserved nor changes the state it took on during the read', async () => {
    let unknown = false;
    let during = (): void => undefined;
    const codexAppServer: SessionRunner = {
      start: async (action) => ({ shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` }),
      observe: async (sessions) => {
        if (!unknown) return { sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) };
        during();
        return { sessions: [], unobserved: sessions.map((session) => session.id) };
      },
      markers: () => new Map(),
      stop: async () => null,
      reconcile: async () => [],
      installHooks: async () => null,
    };
    const h = setup(config({ harness: 'codex' }), () => T0, { codexAppServer });
    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: 'D:/repo' });
    await h.activity.settled();
    await h.services.roster.read();
    expect(h.store.sessions.session('s1')).toMatchObject({ harnessRecord: threadRecord(null), state: 'idle' });

    unknown = true;
    during = () => h.store.sessions.updateSession('s1', { state: 'running', stateDetail: null });
    await h.services.roster.read();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'running', endedAt: null });
    h.services.stop(); h.store.close();
  });
});

describe('Codex sessions with a release pending', () => {
  it('keeps a session the roster read finds mid-release when the release is canceled, and ends it when a release completes', async () => {
    let status = 'idle';
    let gate: Promise<void> | null = null;
    let store: Store | null = null;
    const answer = async (method: string): Promise<unknown> => {
      if (method === 'thread/start') return { thread: { id: 's1-thread' } };
      if (method === 'thread/turns/list') return { data: [] };
      if (method === 'thread/read' && gate !== null) await gate;
      return { thread: { id: 's1-thread', status: { type: status } } };
    };
    const appServer = new AppServer({ launch: () => ({ file: 'unused', args: [], program: 'unused' }), codexHome: '/test', env: {}, log: () => {}, timeoutMs: 1_000, connect: async (receive) => ({
      close: () => {},
      ping: async () => true,
      send(message) {
        if (message['id'] === undefined || message['method'] === undefined) return;
        const method = String(message['method']);
        void (method === 'initialize' ? Promise.resolve({}) : answer(method)).then((result) => receive({ id: message['id'], result: result as Json }));
      },
    }) });
    const codexAppServer = new AppServerRunner({ appServer, session: (id) => store!.sessions.session(id), sessions: () => store!.sessions.startedSessions(), canRevive: () => true, created: () => {}, instructions: () => 'contract', artifactsDir: codexArtifacts, state: () => {}, now: () => T0 });
    const h = setup(config({ harness: 'codex' }), () => T0, { codexAppServer });
    store = h.store;
    vi.spyOn(CodexTerminals.prototype, 'end').mockResolvedValue();
    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: join(home, 'repo') });
    await h.activity.settled();
    h.services.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    expect(h.store.sessions.session('s1')).toMatchObject({ harnessRecord: threadRecord(null), nativeSessionId: 's1-thread', state: 'idle' });

    // The release waits on its thread read while the roster read runs; the thread then started a turn, so the release is canceled.
    const held = deferred();
    gate = held.promise;
    status = 'active';
    h.services.flow.send({ type: 'idle-release', sessionId: 's1' });
    await vi.waitFor(() => expect(h.store.sessions.session('s1')).toMatchObject({ releasing: true }), { interval: 1 });
    await h.services.roster.read();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', endedAt: null });
    gate = null; held.resolve();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', releasing: false, released: false, endedAt: null });

    status = 'idle';
    h.services.flow.send({ type: 'idle-release', sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended', releasing: false, released: true });
    h.services.stop(); h.store.close(); appServer.close();
  });
});

describe('a Codex thread at its usage limit', () => {
  it('keeps the work item running through the systemError Codex sets before the turn fails, and continues the thread at the due attempt', async () => {
    let now = T0;
    let store: Store | null = null;
    let services: Services | null = null;
    let deliver = (_message: Json): void => undefined;
    const unexpected: string[] = [];
    const turns: Json[] = [];
    // The thread's status stays systemError after the refused turn, as Codex 0.178.0's does (docs/research/codex.md M204).
    const answers: Record<string, (params: Json) => Json> = {
      initialize: () => ({}),
      'thread/start': () => ({ thread: { id: 's1-thread' } }),
      'thread/name/set': () => ({}),
      'turn/start': (params) => (turns.push(params), { turn: { id: `t${turns.length}`, status: 'inProgress' } }),
      'thread/read': () => ({ thread: { id: 's1-thread', status: { type: 'systemError' } } }),
      'thread/resume': () => ({ thread: { id: 's1-thread', status: { type: 'systemError' } } }),
      'thread/turns/list': () => ({ data: [] }),
    };
    const appServer = new AppServer({ launch: () => ({ file: 'unused', args: [], program: 'unused' }), codexHome: '/test', env: {}, log: () => {}, timeoutMs: 1_000, connect: async (receive) => {
      deliver = receive;
      return {
        close: () => {},
        ping: async () => true,
        send(message) {
          if (message['id'] === undefined || message['method'] === undefined) return;
          const method = String(message['method']);
          const answer = answers[method];
          if (answer === undefined) unexpected.push(method);
          void Promise.resolve().then(() => receive(answer === undefined ? { id: message['id'], error: { code: -32601, message: `unexpected ${method}` } } : { id: message['id'], result: answer(message['params'] as Json) }));
        },
      };
    } });
    const codexAppServer = new AppServerRunner({ appServer, session: (id) => store!.sessions.session(id), sessions: () => store!.sessions.startedSessions(), sessionByNative: (id) => store!.sessions.sessionByNativeId(id), canRevive: () => true, created: () => {}, instructions: () => 'contract', artifactsDir: codexArtifacts, state: (sessionId, state, detail, limit) => { services!.flow.send({ type: 'state-observed', sessionId, state, detail, ...(limit === undefined ? {} : { limit }) }); }, now: () => now });
    const h = setup(config({ harness: 'codex' }), () => now, { codexAppServer });
    store = h.store;
    services = h.services;
    const pageScopes = new PageScopes({ store: { workItem: (id) => h.store.work.workItem(id), ticket: (id) => h.store.work.ticket(id), sessionsFor: (workItemId) => h.store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => h.store.work.worktreesFor(ticketId), worktreePick: (workItemId) => h.store.pageState.worktreeView(workItemId).pick }, newKey: () => 'k' });
    const service = claudeService({ harnessView: (session) => sessionViewOf(BUILT_IN_HARNESSES, session),
      activity: h.activity,
      store: h.store,
      pageScopes,
      pageEvents: new PageEvents({ isPage: (key) => pageScopes.isPage(key), now: () => now }),
      projectsDir: join(home, 'projects'),
      claudeConfig: join(home, '.claude.json'),
      screen: async () => null,
      input: { reserve: async () => ({ current: () => true, release: () => {} }), write: async () => ({ rev: 0 }), cannotType: () => null },
      now: () => now,
      newId: () => `n${Math.random()}`,
      log: () => {},
      adapters: (_changed, sink) => new Map([['codex', new CodexConversationAdapter({ appServer, runner: codexAppServer, store: h.store, sessionByNativeId: (id) => h.store.sessions.sessionByNativeId(id, 'codex'), sink, now: () => now, log: () => {}, viewChanged: () => service.sessionsChanged() })]]),
    });
    h.services.flow.setConversationReader({ read: (ids) => service.readNow(ids), catchUp: (id) => service.catchUp(id), continueAfterLimit: (id, text, guard) => service.continueAfterLimit(id, text, guard) });
    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: join(home, 'repo') });
    await h.activity.settled();
    const item = h.store.sessions.session('s1')!.workItemId;
    h.store.work.updateWorkItem(item, { playbook: 'dev:develop' });

    const usage = { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' };
    const params = { threadId: 's1-thread' };
    deliver({ method: 'thread/status/changed', params: { ...params, status: { type: 'active', activeFlags: [] } } });
    deliver({ method: 'turn/started', params: { ...params, turn: { id: 't1', status: 'inProgress' } } });
    deliver({ method: 'thread/status/changed', params: { ...params, status: { type: 'systemError' } } });
    deliver({ method: 'error', params: { ...params, turnId: 't1', willRetry: false, error: usage } });
    deliver({ method: 'turn/completed', params: { ...params, turn: { id: 't1', status: 'failed', error: usage } } });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'failed', stateDetail: 'rate_limit', rateLimit: { kind: 'usage', attempts: 0 } });
    expect(h.store.work.workItem(item)).toMatchObject({ status: 'running', error: null });

    now = h.store.sessions.session('s1')!.rateLimit!.nextAt;
    await h.services.limits.run();
    await vi.waitFor(() => expect(turns.at(-1)).toMatchObject({ threadId: 's1-thread', input: [{ type: 'text', text: expect.stringContaining('Your usage limit has reset.') }] }));
    expect(h.store.sessions.session('s1')?.rateLimit).toMatchObject({ attempts: 1 });
    expect(unexpected).toEqual([]);
    h.services.stop(); await service.stop(); h.store.close(); appServer.close();
  });
});

describe('Codex turn ends during a failed restart onto a new build', () => {
  /**
   * A started Codex app-server session s1 in its first turn, whose conversation the server has not read yet; `during` ends the turn while the server is
   * paused for a restart whose handover then fails, and `turns` is the thread's history as Codex then answers it.
   */
  async function turnEndDuringFailedHandover(turns: Json[], during: (deliver: (message: Json) => void) => void) {
    let status = 'active';
    let store: Store | null = null;
    let services: Services | null = null;
    let deliver = (_message: Json): void => undefined;
    const unexpected: string[] = [];
    // The requests a start, a roster read and a conversation read make, answered as Codex answers them; any other request is refused and recorded.
    const answers: Record<string, () => Json> = {
      initialize: () => ({}),
      'thread/start': () => ({ thread: { id: 's1-thread' } }),
      'thread/name/set': () => ({}),
      'turn/start': () => ({ turn: { id: 't1', status: 'inProgress' } }),
      'thread/read': () => ({ thread: { id: 's1-thread', status: { type: status } } }),
      'thread/turns/list': () => ({ data: turns }),
    };
    const appServer = new AppServer({ launch: () => ({ file: 'unused', args: [], program: 'unused' }), codexHome: '/test', env: {}, log: () => {}, timeoutMs: 1_000, connect: async (receive) => {
      deliver = receive;
      return {
        close: () => {},
        ping: async () => true,
        send(message) {
          if (message['id'] === undefined || message['method'] === undefined) return;
          const method = String(message['method']);
          const answer = answers[method];
          if (answer === undefined) unexpected.push(method);
          void Promise.resolve().then(() => receive(answer === undefined ? { id: message['id'], error: { code: -32601, message: `unexpected ${method}` } } : { id: message['id'], result: answer() }));
        },
      };
    } });
    // The services's own Codex runner sends each thread state as a marker, as this one does.
    const codexAppServer = new AppServerRunner({ appServer, session: (id) => store!.sessions.session(id), sessions: () => store!.sessions.startedSessions(), sessionByNative: (id) => store!.sessions.sessionByNativeId(id), canRevive: () => true, created: () => {}, instructions: () => 'contract', artifactsDir: codexArtifacts, state: (sessionId, state, detail) => { services!.flow.send({ type: 'state-observed', sessionId, state, detail }); }, now: () => T0 });
    const h = setup(config({ harness: 'codex' }), () => T0, { codexAppServer });
    store = h.store;
    services = h.services;
    const pageScopes = new PageScopes({ store: { workItem: (id) => h.store.work.workItem(id), ticket: (id) => h.store.work.ticket(id), sessionsFor: (workItemId) => h.store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => h.store.work.worktreesFor(ticketId), worktreePick: (workItemId) => h.store.pageState.worktreeView(workItemId).pick }, newKey: () => 'k' });
    const service = claudeService({ harnessView: (session) => sessionViewOf(BUILT_IN_HARNESSES, session),
      activity: h.activity,
      store: h.store,
      pageScopes,
      pageEvents: new PageEvents({ isPage: (key) => pageScopes.isPage(key), now: () => T0 }),
      projectsDir: join(home, 'projects'),
      claudeConfig: join(home, '.claude.json'),
      screen: async () => null,
      input: { reserve: async () => ({ refused: 'unused' }), write: async () => ({ rev: 0 }), cannotType: () => null },
      now: () => T0,
      newId: () => 'n',
      log: () => {},
      adapters: (_changed, sink) => new Map([['codex', new CodexConversationAdapter({ appServer, runner: codexAppServer, store: h.store, sessionByNativeId: (id) => h.store.sessions.sessionByNativeId(id, 'codex'), sink, now: () => T0, log: () => {}, viewChanged: () => service.sessionsChanged() })]]),
    });
    h.services.flow.setConversationReader({ read: (ids) => service.readNow(ids), catchUp: (id) => service.catchUp(id) });
    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: join(home, 'repo') });
    await h.activity.settled();
    deliver({ method: 'turn/started', params: { threadId: 's1-thread', turn: { id: 't1', status: 'inProgress' } } });
    const item = h.store.sessions.session('s1')!.workItemId;
    // A playbook's work item, whose turn end settles it or waits on a question card, which a session work item's does not.
    h.store.work.updateWorkItem(item, { playbook: 'dev:develop' });
    expect(h.store.sessions.session('s1')).toMatchObject({ harnessRecord: threadRecord(null), state: 'running' });
    expect(h.store.work.workItem(item)?.status).toBe('running');

    const logs: string[] = [];
    const restart = new ServerRestart({
      build: 'b1',
      installed: () => 'b2',
      pause: () => h.activity.pause(),
      successor: async () => ({ pid: 42, cancel: () => undefined, exited: Promise.resolve() }),
      // The turn ends while the server is paused for the handover, which then fails before this server let go of anything.
      handOver: async () => {
        status = 'idle';
        during(deliver);
        deliver({ method: 'turn/completed', params: { threadId: 's1-thread', turn: { id: 't1', status: 'completed' } } });
        return { error: 'the handover file could not be written' };
      },
      log: (line) => logs.push(line),
    });
    await restart.check();
    await h.activity.settled();
    expect(logs).toContain('server: restart failed: the handover file could not be written; this server keeps running');
    // The paused server dropped the turn end.
    expect(h.store.sessions.session('s1')?.state).toBe('running');

    return { ...h, item, unexpected, close: async () => { h.services.stop(); await service.stop(); h.store.close(); appServer.close(); } };
  }

  const prompt = { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'Do it' }] };

  it('settles a turn end the paused server dropped at the next roster read once the handover fails, so the work item leaves running', async () => {
    const h = await turnEndDuringFailedHandover([{ id: 't1', status: 'completed', items: [prompt, { type: 'agentMessage', id: 'r1', text: 'Done.' }] }], () => {});

    // The roster read the server runs every ROSTER_MS reads the thread's state again.
    await h.services.roster.read();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')?.state).toBe('idle');
    expect(h.store.work.workItem(h.item)?.status).not.toBe('running');
    expect(h.unexpected).toEqual([]);
    await h.close();
  });

  it('shows the question card of a turn end the roster read settles after a failed handover, reading the held-back last reply first', async () => {
    const question = { type: 'agentMessage', id: 'r1', text: 'Before I go on:\n\n1. Which port? {#port}\n   - A) 8765\n   - B) 8799' };
    // The last reply arrives live while the server has not read the thread's history yet, so it is held back until that read.
    const h = await turnEndDuringFailedHandover([{ id: 't1', status: 'completed', items: [prompt, question] }], (deliver) => deliver({ method: 'item/completed', params: { threadId: 's1-thread', turnId: 't1', item: question } }));

    await h.services.roster.read();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    expect(h.store.conversations.latestReplies('s1', 10).map((reply) => reply.opening)).toEqual([question.text]);
    // The work item waits on the operator's answer: it stays running, its row is Blocked on you with the Answer a question mark, and the card's question is open.
    const waiting = () => {
      expect(h.store.work.workItem(h.item)?.status).toBe('running');
      const blocked = readModel(h.services.snapshot(), T0, 'W', LINK_KINDS, WORK_ACTIONS).groups.find((group) => group.key === 'blocked');
      expect(blocked?.rows.find((row) => row.workItemId === h.item)).toMatchObject({ mark: { kind: 'question', title: 'Answer a question' }, stripe: 'warning' });
      expect(questionCardOpen(h.store, 's1')).toBe(true);
    };
    waiting();

    // A later roster read finds the turn already settled and changes nothing.
    await h.services.roster.read();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    waiting();
    expect(h.unexpected).toEqual([]);
    await h.close();
  });
});

describe("Codex terminals in the holder", () => {
  async function codexSession(stop: SessionRunner['stop'] = async () => null) {
    const codexAppServer: SessionRunner = {
      start: async (action) => ({ shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` }),
      observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) }),
      markers: () => new Map(),
      stop,
      reconcile: async () => [],
      installHooks: async () => null,
    };
    const h = setup(config({ harness: 'codex' }), () => T0, { codexAppServer });

    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: 'D:/repo' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ harnessRecord: threadRecord(null), nativeSessionId: 's1-thread' });

    const ends = vi.spyOn(CodexTerminals.prototype, 'end').mockResolvedValue();

    // The launch the session's stop runs under, which its terminal's end is for.
    return { ...h, ends, launch: h.store.sessions.session('s1')!.launchId };
  }

  it("ends the session's terminal after a Stop, and not after a Stop that failed", async () => {
    let failure: { error: string } | null = { error: 'Codex has not identified its running turn; try Stop session again.' };
    const h = await codexSession(async () => failure);

    h.store.sessions.updateSession('s1', { state: 'running' });
    h.services.flow.send({ type: 'stop', workItemId: h.store.sessions.session('s1')!.workItemId, sessionId: 's1' });
    await h.activity.settled();
    expect(h.ends).not.toHaveBeenCalled();

    failure = null;
    h.services.flow.send({ type: 'stop', workItemId: h.store.sessions.session('s1')!.workItemId, sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended' });
    expect(h.ends).toHaveBeenCalledWith('s1', h.launch);
    h.services.stop(); h.store.close();
  });

  it('ends it with an idle release, and keeps it when the thread started a turn and the release was canceled', async () => {
    let cancel = true;
    const h = await codexSession(async () => (cancel ? { error: 'The Codex thread started a new turn; release was canceled.', canceled: true } : null));

    h.services.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    h.services.flow.send({ type: 'idle-release', sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ releasing: false, released: false });
    expect(h.ends).not.toHaveBeenCalled();

    cancel = false;
    h.services.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    h.services.flow.send({ type: 'idle-release', sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended', released: true });
    expect(h.ends).toHaveBeenCalledWith('s1', h.launch);
    h.services.stop(); h.store.close();
  });

  it('ends it when its work item is deleted, even when the thread could not be left', async () => {
    const h = await codexSession(async () => ({ error: 'Codex operator failed: closed' }));

    h.services.flow.send({ type: 'delete', workItemId: h.store.sessions.session('s1')!.workItemId });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toBeNull();
    // A deleted session has no later launch to spare.
    expect(h.ends).toHaveBeenCalledWith('s1', undefined);
    h.services.stop(); h.store.close();
  });

  it("reserves a Codex session's input for its current launch", async () => {
    const h = await codexSession();
    const reservation = await h.services.held.reserve('s1', h.store.sessions.session('s1')!.launchId ?? null, 'send');

    expect('release' in reservation).toBe(true);
    h.services.stop(); h.store.close();
  });
});

describe("Codex's Console terminal, a terminal of its own beside its thread", () => {
  const INSTALLED = 'cccccccccccccccc';

  // The tests above replace the Codex terminals' end; these run the real one.
  beforeEach(() => vi.restoreAllMocks());

  /** A Codex session s1 in a turn of its thread, which has a turn, so its Console terminal can join it; the thread's stops are counted. */
  async function inTurn() {
    const stops: string[] = [];
    const codexAppServer: SessionRunner = {
      start: async (action) => ({ shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` }),
      observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'running' as const, detail: null })) }),
      markers: () => new Map(),
      stop: async (target) => (stops.push(target.sessionId), null),
      reconcile: async () => [],
      installHooks: async () => null,
    };
    const appServer = new AppServer({ launch: () => ({ file: 'unused', args: [], program: 'unused' }), codexHome: '/test', env: {}, log: () => {}, timeoutMs: 1_000, connect: async (receive) => ({
      close: () => {},
      ping: async () => true,
      send(message) {
        if (message['id'] === undefined || message['method'] === undefined) return;
        const result = message['method'] === 'thread/turns/list' ? { data: [{ id: 'turn-1' }] } : {};
        queueMicrotask(() => receive({ id: message['id'], result: result as Json }));
      },
    }) });
    const h = setup(config({ harness: 'codex' }), () => T0, { codexAppServer, appServer });

    h.services.flow.send({ type: 'new-session', prompt: 'Do it', repoRoot: 'D:/repo' });
    await h.activity.settled();
    h.services.flow.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });

    const item = h.store.sessions.session('s1')!.workItemId;
    const terminal = () => h.services.harnesses.get('codex')!.session(h.store.sessions.session('s1')!).terminal!();

    expect(h.store.work.workItem(item)).toMatchObject({ status: 'running' });
    return { ...h, stops, item, terminal, appServer };
  }

  it('starts under its own ID, owned by the session, and its exit neither ends the thread nor blocks the work item', async () => {
    const h = await inTurn();
    const terminal = h.terminal();

    await (terminal.kind === 'client' ? terminal.open() : Promise.reject(new Error('Not a client terminal')));
    expect(h.holder.spawns.map((one) => [one.session, one.owner])).toEqual([[terminal.id, { session: 's1', workItemId: h.item, key: `adhoc ${h.item}`, nativeSessionId: 's1-thread', role: 'console', launch: h.store.sessions.session('s1')!.launchId }]]);
    expect(terminal.id).not.toBe('s1');

    // The operator ends Codex's terminal app, as with Ctrl+C at its prompt; the server reads its sessions and the holder's terminals again.
    h.holder.exit(terminal.id, 0);
    await h.services.roster.read();
    h.services.minute.wake();
    await h.activity.settled();

    expect(h.stops).toEqual([]);
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'running', released: false, releasing: false });
    expect(h.store.work.workItem(h.item)).toMatchObject({ status: 'running', error: null });
    expect(h.services.held.sessions()).toMatchObject([{ terminal: terminal.id, session: 's1', role: 'console', state: 'running', orphan: false }]);

    // The console starts it again.
    await (terminal.kind === 'client' ? terminal.open() : undefined);
    expect(h.holder.spawns.map((one) => one.session)).toEqual([terminal.id, terminal.id]);
    h.services.stop(); h.store.close(); h.appServer.close();
  });

  it('ends in a holder restart without stopping the thread or blocking the work item, and is not resumed', async () => {
    mkdirSync(join(home, '.volant', 'holder', INSTALLED), { recursive: true });
    writeFileSync(join(home, '.volant', 'holder', INSTALLED, 'holder.js'), '');
    writeFileSync(join(home, '.volant', 'holder', 'current.json'), JSON.stringify({ build: INSTALLED }));

    const h = await inTurn();
    const terminal = h.terminal();

    await (terminal.kind === 'client' ? terminal.open() : undefined);
    await h.services.roster.read();

    // The holder process is replaced as `HolderLink` replaces it; this one keeps answering as the new holder.
    const link = h.services.holder;
    const connection = await link.find(false);

    if (!('holder' in connection)) throw new Error('no holder');
    link.restart = async () => connection;

    expect(h.services.held.restart()).toBeNull();
    await h.activity.settled();

    expect(h.holder.entries.map((one) => [one.session, one.exitedAt === null])).toEqual([[terminal.id, false]]);
    expect(h.stops).toEqual([]);
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'running', released: false, releasing: false });
    expect(h.store.work.workItem(h.item)).toMatchObject({ status: 'running', error: null });
    expect(h.services.held.state()?.restart).toEqual({ state: 'done', at: T0, resumed: 0, failed: [], error: null });
    h.services.stop(); h.store.close(); h.appServer.close();
  });
});

describe('rate limits', () => {
  const RESET = T0 + 2 * 3_600_000;
  const prompt = { type: 'user', message: { role: 'user', content: 'Go.' }, origin: { kind: 'human' } };
  const usage = { type: 'assistant', message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 2:00pm (America/New_York)" }] }, apiError: 'usage_limit_reached', apiErrorParams: { rate_limit_info: { status: 'rejected', resetsAt: RESET / 1000, rateLimitType: 'five_hour' } }, error: 'rate_limit', isApiErrorMessage: true };
  const grace = { type: 'user', message: { role: 'user', content: '[Usage limit reached; a short grace allowance remains …]' }, isMeta: true, usageLimitNote: 'wrap_up' };
  const wait = { type: 'system', subtype: 'informational', content: 'Usage limit reached · continuing automatically at 2:00pm · esc to cancel' };

  function runner(overrides: Partial<SessionRunner> = {}): SessionRunner & { starts: string[] } {
    const starts: string[] = [];

    return {
      start: async (action) => {
        starts.push(action.sessionId);
        return { shortId: `${action.sessionId}-short`, nativeSessionId: `${action.sessionId}-native`, ...(isHeld(action) ? { launchId: `${action.sessionId}-launch` } : {}) };
      },
      observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: session.state === 'starting' ? ('running' as const) : (session.state as 'running'), detail: session.stateDetail })) }),
      markers: () => new Map(),
      stop: async () => null,
      reconcile: async () => [],
      installHooks: async () => null,
      starts,
      ...overrides,
    };
  }

  /** A held session s1 of an ad-hoc work item whose transcript holds `lines`, and a marker reading the test sets. */
  async function heldWith(lines: unknown[], typed_: { keyAt: number | null } = { keyAt: null }) {
    let now = T0;
    let observed: { state: 'running' | 'idle' | 'failed'; detail: string | null } = { state: 'running', detail: null };
    const codeMode = runner({
      markers: (sessions) => new Map(sessions.filter((session) => session.nativeSessionId !== null).map((session) => [session.nativeSessionId!, { at: now, observed }])),
    });
    const context = setup(config({ harnesses: { claude: { codeMode: true } } }), () => now, { codeMode });
    const typed: string[] = [];
    const guards: Array<() => string | null> = [];

    // The holder's last key from an attached terminal, which the server's own typing never sets.
    Object.assign(context.holder, { snapshot: async () => ({ data: '', cols: 80, rows: 24, rev: 1, keyAt: typed_.keyAt }) });
    await context.services.held.read();
    context.services.flow.setConversationReader({ read: () => {}, catchUp: () => null, continueAfterLimit: (sessionId, text, guard) => (typed.push(`${sessionId}: ${text}`), guards.push(guard), null) });
    context.services.flow.send({ type: 'new-session', prompt: 'held', repoRoot: 'D:/git/widgets' });
    await context.activity.settled();

    const session = context.store.sessions.activeSessions()[0]!;
    const dir = join(home, '.claude', 'projects', projectSlug(session.cwd));
    const path = join(dir, `${session.nativeSessionId}.jsonl`);

    mkdirSync(dir, { recursive: true });
    writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');

    return {
      ...context,
      id: session.id,
      codeMode,
      typed,
      guards,
      key: (at: number | null) => (typed_.keyAt = at),
      append: (line: unknown) => writeFileSync(path, readFileSync(path, 'utf8') + JSON.stringify(line) + '\n'),
      observe: (state: typeof observed) => (observed = state),
      at: (time: number) => (now = time),
    };
  }

  it('reads the reset time from the transcript when the marker shows the failed turn, and keeps the work item running', async () => {
    const t = await heldWith([prompt, usage]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.services);
    expect(t.store.sessions.session(t.id)).toMatchObject({ state: 'failed', rateLimit: { kind: 'usage', resetsAt: RESET, exact: true, cli: false } });
    expect(t.store.work.workItem(1)?.status).toBe('running');
    t.services.stop();
  });

  it("finds Claude Code's own wait written after the turn's marker, and stops looking two minutes after the turn end", async () => {
    const t = await heldWith([prompt, grace]);

    t.observe({ state: 'idle', detail: null });
    readMarkersOf(t.services);
    expect(t.store.sessions.session(t.id)?.rateLimit).toMatchObject({ resetsAt: null, cli: false });
    expect(t.store.work.workItem(1)?.status).toBe('running');

    t.append(wait);
    t.at(T0 + 5_000);
    readMarkersOf(t.services);
    expect(t.store.sessions.session(t.id)?.rateLimit).toMatchObject({ cli: true });
    expect(t.store.sessions.session(t.id)?.rateLimit?.resetsAt).not.toBeNull();

    const before = t.store.sessions.session(t.id)?.rateLimit;

    t.append(usage);
    t.at(T0 + 121_000);
    readMarkersOf(t.services);
    expect(t.store.sessions.session(t.id)?.rateLimit).toEqual(before);
    t.services.stop();
  });

  it('types the continue text once the next attempt is due, and backs off after it', async () => {
    const t = await heldWith([prompt, usage, wait]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.services);
    expect(t.store.sessions.session(t.id)?.rateLimit?.nextAt).toBe(RESET + CLI_MARGIN_MS);

    t.at(RESET + CLI_MARGIN_MS - 1);
    await t.services.limits.run();
    expect(t.typed).toEqual([]);

    t.at(RESET + CLI_MARGIN_MS);
    await t.services.limits.run();
    expect(t.typed).toEqual([`${t.id}: Your usage limit has reset. Continue the task you were working on when the limit was reached; do not repeat work that is already complete.`]);
    expect(t.store.sessions.session(t.id)?.rateLimit).toMatchObject({ attempts: 1, attemptedAt: RESET + CLI_MARGIN_MS, nextAt: RESET + CLI_MARGIN_MS + 5 * 60_000 });
    expect(t.logs.filter((line) => line.includes('usage limit'))).toEqual([`session ${t.id} continued after its usage limit, attempt 1`]);

    await t.services.limits.run();
    expect(t.typed).toHaveLength(1);
    t.services.stop();
  });

  it('leaves the session to the operator who typed in its terminal during the wait', async () => {
    const t = await heldWith([prompt, usage], { keyAt: T0 + 60_000 });

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.services);
    t.at(RESET + 3_600_000);
    await t.services.limits.run();
    expect(t.typed).toEqual([]);
    expect(t.store.sessions.session(t.id)?.rateLimit ?? null).toBeNull();
    expect(t.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitSkipped });
    t.services.stop();
  });

  it('releases an idle Codex app-server thread an hour after its turn, but not one waiting on its usage limit', async () => {
    let now = T0;
    const codexAppServer = runner();
    const context = setup(config({ harness: 'codex' }), () => now, { codexAppServer });

    context.services.flow.send({ type: 'new-session', prompt: 'one', repoRoot: 'D:/git/widgets' });
    context.services.flow.send({ type: 'new-session', prompt: 'two', repoRoot: 'D:/git/widgets' });
    await context.activity.settled();
    context.services.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    context.services.flow.send({ type: 'state-observed', sessionId: 's2', state: 'failed', detail: 'rate_limit', limit: { kind: 'usage', window: null, resetsAt: T0 + 7_200_000, exact: true, cli: false, message: null } });

    now = T0 + 3_600_000 - 1;
    context.services.minute.wake();
    await context.activity.settled();
    expect(context.store.sessions.session('s1')?.state).toBe('idle');

    now = T0 + 3_600_000;
    context.services.minute.wake();
    await context.activity.settled();
    expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended', released: true });
    expect(context.store.sessions.session('s2')).toMatchObject({ state: 'failed', released: false, releasing: false });
    context.services.stop();
  });

  it("reads a Codex thread due to continue after its limit only once the roster's read of it has answered, so an older answer never overwrites a newer one", async () => {
    let now = T0;
    let open = 0;
    let most = 0;
    const answers: Array<() => void> = [];
    const codexAppServer = runner({
      observe: async (sessions) => {
        open += 1;
        most = Math.max(most, open);
        await new Promise<void>((answer) => answers.push(answer));
        open -= 1;
        return { sessions: sessions.map((session) => ({ sessionId: session.id, state: 'failed' as const, detail: 'rate_limit' })) };
      },
    });
    const context = setup(config({ harness: 'codex' }), () => now, { codexAppServer });

    context.services.flow.send({ type: 'new-session', prompt: 'one', repoRoot: 'D:/git/widgets' });
    await context.activity.settled();
    context.services.flow.send({ type: 'state-observed', sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: { kind: 'usage', window: null, resetsAt: T0 + 60_000, exact: true, cli: false, message: null } });
    now = T0 + 3_600_000;

    const roster = context.services.roster.read();
    const continued = context.services.limits.run();

    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await new Promise((resolve) => setImmediate(resolve));
    expect(answers).toHaveLength(1);
    answers.shift()!();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers.shift()!();
    await Promise.all([roster, continued]);
    expect(most).toBe(1);
    context.services.stop();
  });

  it("passes a guard that allows the typing after its own attempt was recorded, and refuses it once a turn started while it was queued", async () => {
    const t = await heldWith([prompt, usage, wait]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.services);
    t.at(RESET + CLI_MARGIN_MS);
    await t.services.limits.run();

    const [guard] = t.guards;

    // The attempt itself counted and moved nextAt; its queued typing still goes, as a harness checks the guard only when it types.
    expect(t.store.sessions.session(t.id)?.rateLimit).toMatchObject({ attempts: 1 });
    expect(guard!()).toBeNull();
    t.store.sessions.updateSession(t.id, { state: 'running' });
    expect(guard!()).toBe('The session no longer waits on that usage limit.');
    t.services.stop();
  });

  it('skips an attempt whose work item stopped running, and a key typed after a refused attempt still leaves it to the operator', async () => {
    const t = await heldWith([prompt, usage]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.services);
    t.store.work.updateWorkItem(1, { status: 'blocked' });
    t.at(RESET + 3_600_000);
    await t.services.limits.run();
    expect(t.typed).toEqual([]);

    t.store.work.updateWorkItem(1, { status: 'running' });
    t.services.flow.send({ type: 'limit-attempt', sessionId: t.id, error: 'The session is busy.' });
    t.key(RESET + 3_600_000 + 30_000);
    t.at(RESET + 3_600_000 + BACKOFF_MS[0]!);
    await t.services.limits.run();
    expect(t.typed).toEqual([]);
    expect(t.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitSkipped });
    t.services.stop();
  });

  it('reads the limit when the roster settles the turn end before the marker pass does', async () => {
    const t = await heldWith([prompt, grace]);

    t.codeMode.observe = async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) });
    await t.services.roster.read();
    expect(t.store.sessions.session(t.id)).toMatchObject({ state: 'idle', rateLimit: { kind: 'usage' } });
    expect(t.store.work.workItem(1)?.status).toBe('running');
    t.services.stop();
  });

  it('keeps no limit written after the roster settled a setup turn end that started its task, so the setup session can be released', async () => {
    let observed: { state: 'running' | 'idle'; detail: null } = { state: 'running', detail: null };
    const codeMode = runner({
      observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: session.id === 's1' ? observed.state : 'running', detail: null })) }),
      markers: (sessions) => new Map(sessions.filter((session) => session.id === 's1').map((session) => [session.nativeSessionId!, { at: T0, observed }])),
    });
    const cfg = config({ harnesses: { claude: { codeMode: true } } });
    cfg.settings.sources['github']!.setupPrompt = '/init-worktree {{ticket.sourceKey}}';
    cfg.playbooks = new Map([...PLAYBOOKS, playbook('dev:develop', { description: 'Build it', autoStart: true, requiresWorktree: true, template: 'Build.' })]);
    const t = setup(cfg, () => T0, { codeMode });

    await t.services.held.read();
    t.source.result = { tickets: [issue('8')] };
    await t.services.sources.poll('github');
    await t.activity.settled();

    const setupSession = t.store.sessions.session('s1')!;
    const dir = join(home, '.claude', 'projects', projectSlug(setupSession.cwd));
    const path = join(dir, `${setupSession.nativeSessionId}.jsonl`);

    mkdirSync(dir, { recursive: true });
    writeFileSync(path, JSON.stringify(prompt) + '\n');
    t.services.flow.send({ type: 'report', sessionId: 's1', report: { kind: 'worktree', path: 'D:/git/widgets-wt/8', branch: '8-fix' } });

    observed = { state: 'idle', detail: null };
    await t.services.roster.read();
    await t.activity.settled();
    expect(t.store.sessions.sessionsFor(1).map((session) => session.kind)).toEqual(['setup', 'task']);
    expect(t.store.sessions.session('s1')).toMatchObject({ state: 'idle', releasing: true, rateLimit: null });

    appendFileSync(path, JSON.stringify(usage) + '\n');
    readMarkersOf(t.services);
    expect(t.store.sessions.session('s1')!.rateLimit).toBeNull();
    t.services.stop();
  });

  it('reads once after a server start a turn end older than two minutes that has no limit yet', async () => {
    const t = await heldWith([prompt, grace]);

    t.store.sessions.updateSession(t.id, { state: 'idle', stateAt: T0 - 10 * 60_000, rateLimit: null });
    t.observe({ state: 'idle', detail: null });
    readMarkersOf(t.services);
    expect(t.store.sessions.session(t.id)?.rateLimit).toMatchObject({ kind: 'usage' });
    t.services.stop();
  });

  it('does not continue a session resumed under another launch, or one Volant Code does not hold', async () => {
    const t = await heldWith([prompt, usage]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.services);
    t.store.sessions.updateSession(t.id, { launchId: 'another' });
    t.at(RESET + 3_600_000);
    await t.services.limits.run();
    expect(t.typed).toEqual([]);

    t.store.sessions.updateSession(t.id, { launchId: t.store.sessions.session(t.id)!.rateLimit!.launchId, harnessRecord: null });
    await t.services.limits.run();
    expect(t.typed).toEqual([]);
    t.services.stop();
  });
});

describe('stop through a harness registered at run time', () => {
  const session = (harness: string): Session => ({ id: 's9', workItemId: 1, kind: 'task', harness, cwd: 'D:/git/widgets', state: 'running', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: T0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: 'acme-native', shortId: 'acme-7' });

  /** A harness no shared code knows, whose stop target carries its own data, which only its own stop reads. */
  function acme(h: ReturnType<typeof setup>, stop: (action: StopAction) => StopFailure | null) {
    const stops: StopAction[] = [];

    h.services.harnesses.add('acme', {
      ...h.services.harnesses.get('claude')!,
      label: 'Acme',
      stopTarget: (one) => ({ sessionId: one.id, harness: 'acme', shortId: one.shortId, data: { daemon: 'acme-daemon', job: 7 } }),
      stop: async (action, settle) => {
        stops.push(action);
        await settle(stop(action));
      },
    });

    return stops;
  }

  it("stops a deleted session by the harness's own stop target, which carries the data its stop reads", async () => {
    const h = setup(config(), () => T0, { codeMode: fakeRunner() });
    const stops = acme(h, () => null);

    sendLegacyPrompt(h.store, h.services.flow, { prompt: 'acme work', repoRoot: 'D:/git/widgets' }, T0);
    h.store.sessions.insertSession(session('acme'));
    expect(h.services.flow.send({ type: 'delete', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();

    expect(stops).toEqual([{ type: 'stop-session', sessionId: 's9', harness: 'acme', shortId: 'acme-7', reason: 'operator', data: { daemon: 'acme-daemon', job: 7 } }]);
    expect(h.store.work.workItem(1)).toBeNull();
    h.services.stop();
  });

  it("shows a failed stop on the work item, and a Stop of a session whose harness is not registered as failed", async () => {
    const h = setup(config(), () => T0, { codeMode: fakeRunner() });

    acme(h, () => ({ error: 'The acme daemon did not answer.' }));
    sendLegacyPrompt(h.store, h.services.flow, { prompt: 'acme work', repoRoot: 'D:/git/widgets' }, T0);
    h.store.sessions.insertSession(session('acme'));
    expect(h.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();
    expect(h.store.sessions.session('s9')).toMatchObject({ state: 'running' });
    expect(h.store.work.workItem(1)).toMatchObject({ error: 'Stop failed: The acme daemon did not answer.' });

    h.store.sessions.updateSession('s9', { harness: 'gone' });
    expect(h.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();
    expect(h.store.sessions.session('s9')).toMatchObject({ state: 'running' });
    expect(h.store.work.workItem(1)).toMatchObject({ error: 'Stop failed: gone is not a harness.' });
    h.services.stop();
  });
});

describe('a Codex child whose turn starts while the roster reads it', () => {
  it("ends its parent's result at the turn's end with the reply, not at the roster read's older idle", async () => {
    let clock = T0;
    let status = 'idle';
    let holdRead = false;
    let answerRead = (): void => undefined;
    let store: Store | null = null;
    let services: Services | null = null;
    let deliver = (_message: Json): void => undefined;
    const reads: string[] = [];
    // A thread/read the test holds answers with the status from when it was asked, as Codex's read from before the turn started.
    const answers: Record<string, () => Json | Promise<Json>> = {
      initialize: () => ({}),
      'thread/start': () => ({ thread: { id: 'c1-thread' } }),
      'thread/name/set': () => ({}),
      'turn/start': () => ({ turn: { id: 't1', status: 'inProgress' } }),
      'thread/read': () => {
        const answer = { thread: { id: 'c1-thread', status: { type: status } } };
        reads.push(status);
        if (!holdRead) return answer;
        holdRead = false;
        return new Promise((resolve) => { answerRead = () => resolve(answer); });
      },
      'thread/turns/list': () => ({ data: [] }),
    };
    const appServer = new AppServer({ launch: () => ({ file: 'unused', args: [], program: 'unused' }), codexHome: '/test', env: {}, log: () => {}, timeoutMs: 1_000, connect: async (receive) => {
      deliver = receive;
      return {
        close: () => {},
        ping: async () => true,
        send(message) {
          if (message['id'] === undefined || message['method'] === undefined) return;
          const answer = answers[String(message['method'])];
          void Promise.resolve(answer === undefined ? null : answer()).then((result) => receive(result === null ? { id: message['id'], error: { code: -32601, message: 'unexpected' } } : { id: message['id'], result }));
        },
      };
    } });
    const codexAppServer = new AppServerRunner({ appServer, session: (id) => store!.sessions.session(id), sessions: () => store!.sessions.startedSessions(), sessionByNative: (id) => store!.sessions.sessionByNativeId(id), canRevive: () => true, created: () => {}, instructions: () => 'contract', artifactsDir: codexArtifacts, state: (sessionId, state, detail) => { services!.flow.send({ type: 'state-observed', sessionId, state, detail }); }, now: () => clock });
    const h = setup(config({ harness: 'codex' }), () => clock, { codexAppServer });
    store = h.store;
    services = h.services;
    h.services.flow.setConversationReader({ read: () => {}, catchUp: () => null });
    h.services.flow.send({ type: 'new-session', prompt: 'Review it', repoRoot: join(home, 'repo') });
    await h.activity.settled();
    const child = h.store.sessions.session('s1')!;
    // s1 is the child of the work item's parent session p1, its first turn done; no harness reads p1 here.
    const { currentAt: _currentAt, currents: _currents, ...row } = child;
    h.store.sessions.insertSession({ ...row, id: 'p1', harness: 'unread', nativeSessionId: 'thread-p1', kind: 'task', state: 'running', startedAt: T0 + 1 });
    h.store.sessions.updateSession('s1', { kind: 'child', parentId: 'p1' });
    deliver({ method: 'turn/started', params: { threadId: 'c1-thread', turn: { id: 't1', status: 'inProgress' } } });
    deliver({ method: 'turn/completed', params: { threadId: 'c1-thread', turn: { id: 't1', status: 'completed' } } });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')?.state).toBe('idle');

    const sent: string[] = [];
    const later: Array<() => void> = [];
    const results = new ChildResults({
      results: h.store.results,
      sessions: h.store.sessions,
      work: h.store.work,
      conversations: h.store.conversations,
      harnessLabel: (harness) => (harness === 'codex' ? 'Codex' : 'Claude'),
      restarting: () => null,
      message: (_from, _to, text) => (sent.push(text), { queued: false, id: `m-${sent.length}` }),
      note: () => {},
      folder: join(home, 'results'),
      writeFile: () => {},
      now: () => clock,
      later: (_ms, check) => void later.push(check),
      settle: () => {},
      log: () => {},
    });
    /** The result checks run after the turn end stood `RESULT_SETTLE_MS`, as the server's change listener and timer run them. */
    const stood = () => {
      results.check();
      clock += RESULT_SETTLE_MS;
      for (const check of later.splice(0)) check();
      results.check();
    };

    // The timed roster read asks for the thread's state before the parent's message starts a turn.
    clock += 1_000;
    holdRead = true;
    const read = h.services.roster.read();
    await vi.waitFor(() => expect(reads).toHaveLength(1), { interval: 1 });

    clock += 100;
    h.store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: child.workItemId, at: clock, origin: 'typed', text: '[from parent Codex session p1]\nRound 2', transcriptUuid: null, provisional: false, withdrawn: false, delivery: 'sent', error: null, opId: 'm1', pastedAt: clock, fromSession: 'p1' });
    results.opened('s1', 'p1', 'm1');
    status = 'active';
    // The marker applies at once; the services' activity waits for the held read.
    deliver({ method: 'turn/started', params: { threadId: 'c1-thread', turn: { id: 't2', status: 'inProgress' } } });
    expect(h.store.sessions.session('s1')?.state).toBe('running');

    // The read answers with the idle state from before the turn.
    clock += 100;
    answerRead();
    await read;
    await h.activity.settled();
    expect(h.store.sessions.session('s1')?.state).toBe('running');
    stood();
    expect(sent).toEqual([]);

    clock += 10_000;
    h.store.conversations.addReply({ id: 'r1', sessionId: 's1', workItemId: child.workItemId, at: clock, kind: 'reply', answers: null, opening: 'No findings.', source: 'transcript', withdrawn: false, transcriptUuid: 'r1' });
    status = 'idle';
    deliver({ method: 'turn/completed', params: { threadId: 'c1-thread', turn: { id: 't2', status: 'completed' } } });
    await h.activity.settled();
    stood();
    expect(sent).toEqual(['[from child Codex session s1] finished:\nNo findings.']);
    h.services.stop(); h.store.close(); appServer.close();
  });
});
