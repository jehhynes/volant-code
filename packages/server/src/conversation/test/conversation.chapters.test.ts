import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionViewOf } from '@volant/domain/harnesses/harness';
import { backgroundDetail } from '@volant/domain/list/group';
import { threadRecord } from '@volant/codex';
import type { ConversationAdapter, RecordCall } from '@volant/domain/contract/conversation';
import type { TurnView } from '@volant/shared/routes/conversationRoutes';
import { Activity } from '../../activity.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { PageScopes } from '../../access/pageScopes.js';
import { item, session, snapshot } from '../../test/viewFixtures.js';
import { declaredAnswers, historyVia, toolCallsVia } from './sessionRouteCalls.js';
import { migrated } from '../../test/migrated.js';
import { claudeService } from '../../test/claudeService.js';
import { pageEventsOf } from './conversationFixtures.js';
import { LIVE_CALLS_MS, TURN_CHAPTERS_MS } from '../conversation.js';

type Frame = Record<string, unknown>;
const closes: Array<() => void> = [];

afterEach(() => {
  closes.splice(0).forEach((close) => close());
  vi.useRealTimers();
});

/**
 * A service over two work items, each with one session of a harness whose adapter is a stub reading the first session's calls from `record`
 * (`read` reads it, by default as it is; null for a harness that reads none), and a page open on each.
 */
function setup(read: ((record: RecordCall[]) => Promise<RecordCall[] | null>) | null = async (record) => record) {
  const store = migrated.open();
  let keys = 0;
  let id = 0;
  const now = 1_000;
  const first = item(1, { sessions: [session({ harness: 'codex', harnessRecord: threadRecord(null), nativeSessionId: 'thread-1', shortId: 'thread-1', launchId: 'launch-1', state: 'running' })] });
  const second = item(2, { sessions: [session({ id: 's2', workItemId: 2, harness: 'codex', harnessRecord: threadRecord(null), nativeSessionId: 'thread-2', shortId: 'thread-2', launchId: 'launch-2', cwd: 'D:/other' })] });

  for (const one of [first, second]) {
    store.work.insertTicket(one.ticket as never);
    store.work.insertWorkItem({ ticketId: one.ticketId, playbook: null, status: 'running', createdAt: 1_000 } as never);
    store.sessions.insertSession(one.sessions[0]!);
  }

  const scopes = new PageScopes({ store: { workItem: (one) => store.work.workItem(one), ticket: (one) => store.work.ticket(one), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => `key-${++keys}` });

  scopes.update(snapshot([first, second]));

  const key = scopes.openPage();
  const other = scopes.openPage();

  scopes.select(key, 1);
  scopes.select(other, 2);

  const record: RecordCall[] = [];
  const reads = vi.fn(async () => read!([...record]));
  const unexpected = () => {
    throw new Error('Unexpected call');
  };
  const adapter: ConversationAdapter = { poll: async () => {}, readEnded: () => {}, record: unexpected, gone: () => false, send: unexpected, resolve: unexpected, commands: () => [], cannotSend: () => null, close: () => {}, ...(read === null ? {} : { toolCalls: reads }) };
  const pageEvents = pageEventsOf(scopes, () => now);
  const service = declaredAnswers(
    claudeService({
      harnessView: (one) => sessionViewOf(BUILT_IN_HARNESSES, one),
      activity: new Activity(),
      store,
      pageScopes: scopes,
      pageEvents,
      projectsDir: '/unused',
      claudeConfig: '/unused',
      screen: unexpected,
      input: { reserve: unexpected, write: unexpected, cannotType: () => 'holder unavailable' },
      now: () => now,
      newId: () => String(++id),
      log: () => {},
      adapters: () => new Map([['codex', adapter]]),
    }),
  );
  const frames: Frame[] = [];
  const others: Frame[] = [];
  const parse = (frame: string): Frame => JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as Frame;

  closes.push(() => {
    void service.stop();
    store.close();
  });

  const message = (one: string, at: number) =>
    store.conversations.addMessage({ id: one, sessionId: 's1', workItemId: 1, at, origin: 'terminal', text: one, transcriptUuid: `n-${one}`, provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
  const reply = (one: string, at: number, kind: 'reply' | 'aside' = 'reply') => store.conversations.addReply({ id: one, sessionId: 's1', workItemId: 1, at, kind, answers: null, opening: `${one} text`, source: 'transcript', withdrawn: false, transcriptUuid: `n-${one}` });
  /** Calls `from` to `from + count - 1` after the entry `after` in the record, or a stage report's own call. */
  const calls = (after: string, from: number, count: number) => {
    for (let index = 0; index < count; index++) record.push({ after: `n-${after}`, at: 2_000 + from + index, label: `Shell: n-${after} ${from + index}` });
  };
  const stageCall = (after: string) => record.push({ after: `n-${after}`, at: 2_000, label: '', stage: true });
  const stage = (one: string, at: number) => store.conversations.setState({ id: one, sessionId: 's1', workItemId: 1, replyId: null, at, headline: `${one} headline` });
  const open = () => {
    pageEvents.open(key, (frame) => frames.push(parse(frame)));
    pageEvents.open(other, (frame) => others.push(parse(frame)));
  };
  /** Ends the session's turn and waits until a page's read counted it. */
  const counted = async () => {
    store.sessions.updateSession('s1', { state: 'idle' });
    open();
    await vi.waitFor(() => expect(store.conversations.turnCalls('s1').size).toBeGreaterThan(0));
    frames.length = 0;
    reads.mockClear();
  };
  const body = (chapterId: string, before: number | null = null) => ({ pageKey: key, scopeGen: scopes.scope(key)!.scopeGen, opId: 'op', sessionId: 's1', chapterId, before });
  const turns = (of: Frame[] = frames) => of.filter((frame) => frame['type'] === 'turn-chapters').map((frame) => frame['turns'] as TurnView[]);

  return { store, service, scopes, key, other, record, message, reply, calls, stageCall, stage, open, counted, frames, others, body, turns, reads };
}

describe("a session's turn chapters", () => {
  it("counts a finished turn once, from one read of its record when a page next reads it, and carries its chapters in hello and an older page", async () => {
    const p = setup();

    p.message('m1', 1_000);
    p.calls('m1', 1, 2);
    p.reply('u1', 1_100, 'aside');
    p.calls('u1', 10, 3);
    p.reply('r1', 1_200);
    p.store.sessions.updateSession('s1', { state: 'idle' });
    // The server was down when the turn ended: its first hello has no counts yet, and its read counts them.
    p.open();
    expect(p.frames[0]!['chapters']).toMatchObject([{ id: 'm1', chapters: [{ id: 'chapter:u1', count: 0 }] }]);
    await vi.waitFor(() => expect(p.store.conversations.turnCalls('s1').has('m1')).toBe(true));

    p.frames.length = 0;
    p.open();
    expect(p.frames[0]!['chapters']).toEqual([
      {
        id: 'm1',
        messageId: 'm1',
        chapters: [
          { id: 'chapter:m1:start', marker: { kind: 'start' }, count: 2, from: 1_000, to: 1_100 },
          { id: 'chapter:u1', marker: { kind: 'update', replyId: 'u1' }, count: 3, from: 1_100, to: 1_200 },
        ],
        totals: { updates: 1, calls: 5, from: 1_000, to: 1_200 },
        finished: true,
        finalReplyId: 'r1',
        live: 0,
      },
    ]);
    // The other page's session has no items, so no turns.
    expect(p.others[0]!['chapters']).toEqual([]);
    expect(p.reads).toHaveBeenCalledTimes(1);

    // A page of only the final reply still carries its turn, whose message is on the page before it.
    const older = await historyVia(p.service, { pageKey: p.key, scopeGen: p.scopes.scope(p.key)!.scopeGen, opId: 'h', sessionId: 's1', before: 'r1', limit: 1 });

    expect(older).toMatchObject({ status: 200, body: { items: [{ id: 'u1' }], chapters: [{ id: 'm1', totals: { calls: 5 } }] } });
    expect(p.reads).toHaveBeenCalledTimes(1);
  });

  it("splits a turn's calls at each stage report's own call in the record, and keeps those of the next turn out", async () => {
    const p = setup();

    p.message('m1', 1_000);
    p.reply('u1', 1_100, 'aside');
    p.calls('u1', 1, 2);
    p.stageCall('u1');
    p.stage('st1', 1_150);
    p.calls('u1', 3, 4);
    p.reply('r1', 1_200);
    p.message('m2', 1_300);
    p.calls('m2', 7, 1);
    await p.counted();
    p.open();
    expect((p.frames[0]!['chapters'] as TurnView[]).map((turn) => turn.chapters.map((one) => [one.id, one.count]))).toEqual([
      [
        ['chapter:u1', 2],
        ['chapter:st1', 4],
      ],
      [['chapter:m2:start', 1]],
    ]);
  });

  it('stores no counts for a record that is gone and reads it no more, and reads again after a read that failed', async () => {
    const gone = setup(async () => null);

    gone.message('m1', 1_000);
    gone.reply('r1', 1_100);
    await gone.counted();
    expect(gone.store.conversations.turnCalls('s1')).toEqual(new Map([['m1', []]]));
    gone.open();
    expect(gone.reads).not.toHaveBeenCalled();

    let fail = true;
    const busy = setup(async (record) => {
      if (fail) throw new Error('the file is busy');
      return record;
    });

    busy.message('m1', 1_000);
    busy.calls('m1', 1, 2);
    busy.reply('r1', 1_100);
    busy.store.sessions.updateSession('s1', { state: 'idle' });
    busy.open();
    await vi.waitFor(() => expect(busy.reads).toHaveBeenCalledTimes(1));
    // The failed read settles before the next.
    await new Promise((done) => setImmediate(done));
    expect(busy.store.conversations.turnCalls('s1').size).toBe(0);
    fail = false;
    await busy.counted();
    expect(busy.store.conversations.turnCalls('s1').get('m1')).toEqual([{ id: 'chapter:m1:start', count: 2, lastAt: 2_002 }]);
  });

  it('finishes a turn whose session runs only background work without counting it, and keeps one waiting on the operator running', async () => {
    const p = setup();

    p.message('m1', 1_000);
    p.calls('m1', 1, 2);
    p.reply('r1', 1_100);
    p.store.sessions.updateSession('s1', { state: 'running', stateDetail: backgroundDetail({ agents: 1, shells: 0, other: 0 }) });
    p.open();
    expect(p.frames[0]!['chapters']).toMatchObject([{ id: 'm1', finished: true, finalReplyId: 'r1' }]);
    // The agent may go on with the turn once its background work ends, so the turn is counted only once the session is idle.
    await new Promise((done) => setImmediate(done));
    expect(p.reads).not.toHaveBeenCalled();

    p.frames.length = 0;
    p.store.sessions.updateSession('s1', { state: 'waiting', stateDetail: null });
    p.reply('u1', 1_200, 'aside');
    p.open();
    expect(p.frames[0]!['chapters']).toMatchObject([{ id: 'm1', finished: false, live: 1, finalReplyId: null }]);
  });

  it('keeps a turn waiting on a permission running past a message held until the harness receives it, which then starts the next turn', () => {
    const p = setup();

    p.message('m1', 1_000);
    p.reply('u1', 1_100, 'aside');
    p.store.sessions.updateSession('s1', { state: 'waiting' });
    // Stored as a message sent during the wait is: open and provisional, after the transcript's entries.
    p.store.conversations.addMessage({ id: 'm2', sessionId: 's1', workItemId: 1, at: 1_200, origin: 'typed', text: 'Also check the tests', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'op-m2', pastedAt: null });
    p.open();
    expect(p.frames[0]!['chapters']).toEqual([expect.objectContaining({ id: 'm1', finished: false, finalReplyId: null, totals: expect.objectContaining({ updates: 1 }) })]);

    // Received after the wait, it ends the turn and starts its own.
    p.frames.length = 0;
    p.store.conversations.updateMessage('m2', { transcriptUuid: 'n-m2', provisional: false, delivery: 'sent' });
    p.store.sessions.updateSession('s1', { state: 'running' });
    p.open();
    expect(p.frames[0]!['chapters']).toMatchObject([
      { id: 'm1', finished: true, finalReplyId: 'u1' },
      { id: 'm2', finished: false, finalReplyId: null },
    ]);
  });

  it('keeps a turn running past a message sent during it that no transcript line confirmed', () => {
    const p = setup();

    p.message('m1', 1_000);
    p.reply('u1', 1_100, 'aside');
    // Typed during the turn and counted as sent, but no transcript line showed it in time.
    p.store.conversations.addMessage({ id: 'm2', sessionId: 's1', workItemId: 1, at: 1_200, origin: 'typed', text: 'Also check the tests', transcriptUuid: null, provisional: false, withdrawn: false, delivery: 'unconfirmed', error: 'No transcript line showed it.', opId: 'op-m2', pastedAt: 1_200 });
    p.open();
    expect(p.frames[0]!['chapters']).toEqual([expect.objectContaining({ id: 'm1', finished: false, finalReplyId: null })]);
  });

  it('sends one turn-chapters event per session for a burst of changes, and counts a turn for good once it ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const p = setup();

    p.message('m1', 1_000);
    p.reply('u1', 1_100, 'aside');
    p.open();
    vi.advanceTimersByTime(TURN_CHAPTERS_MS);
    p.frames.length = 0;

    p.calls('u1', 1, 40);
    p.stageCall('u1');
    p.stage('st1', 1_200);
    p.service.sessionsChanged();
    p.calls('u1', 41, 2);
    p.reply('u2', 1_300, 'aside');
    vi.advanceTimersByTime(TURN_CHAPTERS_MS - 1);
    expect(p.turns()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(p.turns().map((turns) => turns.map((turn) => turn.chapters.map((one) => [one.id, one.count])))).toEqual([
      [
        [
          ['chapter:u1', 0],
          ['chapter:st1', 0],
          ['chapter:u2', 0],
        ],
      ],
    ]);
    // The other page shows another session.
    expect(p.turns(p.others)).toEqual([]);
    p.reads.mockClear();
    p.store.sessions.updateSession('s1', { state: 'idle' });
    p.service.sessionsChanged();
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    expect(p.turns().at(-1)!.map((turn) => [turn.finished, turn.finalReplyId, turn.chapters.map((one) => [one.id, one.count])])).toEqual([
      [
        true,
        'u2',
        [
          ['chapter:u1', 40],
          ['chapter:st1', 2],
        ],
      ],
    ]);
    expect(p.reads).toHaveBeenCalledTimes(1);

    const sent = p.turns().length;

    p.service.sessionsChanged();
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    expect([p.turns().length, p.reads.mock.calls.length]).toEqual([sent, 1]);
  });

  it("counts a running turn's calls as they come, at most once a second, only when they changed and a page shows the session", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const p = setup();
    const counts = () => p.turns().at(-1)?.at(-1)?.chapters.map((one) => [one.id, one.count]);

    /** How often the session was read; the other page shows another one. */
    const reads = () => (p.reads.mock.calls as unknown[][]).filter(([one]) => (one as { id: string }).id === 's1').length;

    p.message('m1', 1_000);
    p.calls('m1', 1, 1);
    p.service.sessionsChanged('s1');
    await vi.advanceTimersByTimeAsync(LIVE_CALLS_MS);
    expect(reads()).toBe(0);

    // A page opened mid-turn gets the calls made so far.
    p.open();
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    expect(counts()).toEqual([['chapter:m1:start', 1]]);
    expect(p.turns().at(-1)).toMatchObject([{ finished: false, live: 1 }]);
    p.reply('u1', 1_100, 'aside');
    p.calls('u1', 10, 2);
    p.service.sessionsChanged('s1');
    p.service.sessionsChanged('s1');
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    expect(reads()).toBe(1);
    await vi.advanceTimersByTimeAsync(LIVE_CALLS_MS);
    expect(reads()).toBe(2);
    expect(counts()).toEqual([['chapter:m1:start', 1], ['chapter:u1', 2]]);
    expect((await toolCallsVia(p.service, p.body('chapter:u1'))).body).toEqual({ calls: ['Shell: n-u1 10', 'Shell: n-u1 11'], more: 0 });

    // Another session's calls, or a change that names none, read nothing.
    p.reads.mockClear();
    p.service.sessionsChanged('s2');
    p.service.sessionsChanged();
    await vi.advanceTimersByTimeAsync(5 * LIVE_CALLS_MS);
    expect(reads()).toBe(0);

    // A failed read keeps the counts, and the next change reads again.
    p.reads.mockRejectedValueOnce(new Error('busy'));
    p.calls('u1', 12, 1);
    p.service.sessionsChanged('s1');
    await vi.advanceTimersByTimeAsync(2 * LIVE_CALLS_MS);
    expect(counts()).toEqual([['chapter:m1:start', 1], ['chapter:u1', 2]]);
    p.service.sessionsChanged('s1');
    await vi.advanceTimersByTimeAsync(2 * LIVE_CALLS_MS);
    expect(counts()).toEqual([['chapter:m1:start', 1], ['chapter:u1', 3]]);
  });

  it('keeps no calls of a session whose turn ended while no page showed it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const p = setup();

    p.message('m1', 1_000);
    p.calls('m1', 1, 2);
    p.open();
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    expect(p.turns().at(-1)).toMatchObject([{ chapters: [{ id: 'chapter:m1:start', count: 2 }] }]);

    // Shown again, the turn has only what is stored until it is counted.
    p.scopes.select(p.key, 2);
    p.store.sessions.updateSession('s1', { state: 'idle' });
    p.service.sessionsChanged();
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    p.scopes.select(p.key, 1);
    p.frames.length = 0;
    p.open();
    expect(p.frames[0]!['chapters']).toMatchObject([{ id: 'm1', chapters: [] }]);
  });

  it('keeps the calls of a turn that ended until its last read, moved with an update that became its final reply', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const p = setup();

    p.message('m1', 1_000);
    p.calls('m1', 1, 1);
    p.reply('u1', 1_100, 'aside');
    p.calls('u1', 10, 2);
    p.open();
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    // The operator joined the turn, so its first message's last update ends that message's turn; the record is slow to read.
    p.reads.mockImplementation(() => new Promise(() => {}));
    p.message('m2', 1_200);
    p.reply('r1', 1_300);
    p.store.sessions.updateSession('s1', { state: 'idle' });
    p.service.sessionsChanged();
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    expect(p.turns().at(-1)!.find((turn) => turn.id === 'm1')).toMatchObject({ finished: true, finalReplyId: 'u1', chapters: [{ id: 'chapter:m1:start', count: 3 }] });
    expect(p.store.conversations.turnCalls('s1').size).toBe(0);
  });

  it('corrects the counts of earlier turns as it counts one, where the record still holds their calls', async () => {
    const p = setup();

    p.message('m0', 800);
    p.reply('r0', 900);
    p.message('m1', 1_000);
    p.reply('r1', 1_100);
    p.message('m2', 1_200);
    p.reply('r2', 1_300);
    p.calls('m1', 1, 4);
    p.store.conversations.setTurnCalls('s1', 'm0', [{ id: 'chapter:m0:start', count: 5, lastAt: 850 }]);
    p.store.conversations.setTurnCalls('s1', 'm1', [{ id: 'chapter:m1:start', count: 3, lastAt: 1_050 }]);
    p.store.sessions.updateSession('s1', { state: 'idle' });
    p.open();
    await vi.waitFor(() => expect(p.store.conversations.turnCalls('s1').size).toBe(3));
    expect([...p.store.conversations.turnCalls('s1')].map(([id, own]) => [id, own[0]?.count])).toEqual(expect.arrayContaining([['m0', 5], ['m1', 4], ['m2', undefined]]));
  });

  it.each([['paused for background work', false], ['that finished as the record was read', true]] as const)('counts none but the turns it set out to count: not one %s', async (_, finishes) => {
    let answer = () => {};
    // Each read has the calls recorded as it began.
    const p = setup((record) => new Promise((done) => (answer = () => done(record))));
    const kept = () => [...p.store.conversations.turnCalls('s1')].map(([id, own]) => [id, own[0]?.count]);

    p.message('m1', 1_000);
    p.calls('m1', 1, 2);
    p.reply('r1', 1_100);
    p.message('m2', 1_200);
    p.calls('m2', 3, 1);
    p.reply('r2', 1_300);
    p.store.sessions.updateSession('s1', { state: 'running', stateDetail: backgroundDetail({ agents: 1, shells: 0, other: 0 }) });
    p.open();
    await vi.waitFor(() => expect(p.reads).toHaveBeenCalledTimes(1));
    // The read has m2's first call only.
    p.calls('m2', 4, 2);
    if (finishes) p.store.sessions.updateSession('s1', { state: 'idle', stateDetail: null });
    answer();
    await vi.waitFor(() => expect(p.store.conversations.turnCalls('s1').size).toBeGreaterThan(0));
    expect(kept()).toEqual([['m1', 2]]);

    p.store.sessions.updateSession('s1', { state: 'idle', stateDetail: null });
    p.open();
    await vi.waitFor(() => expect(p.reads).toHaveBeenCalledTimes(2));
    answer();
    await vi.waitFor(() => expect(kept()).toEqual([['m1', 2], ['m2', 3]]));
  });

  it('sends a page a turn that finished after its hello, also when an older page read it first', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const p = setup();

    p.message('m1', 1_000);
    p.reply('u1', 1_100, 'aside');
    p.open();
    p.frames.length = 0;
    p.reply('r1', 1_200);
    p.store.sessions.updateSession('s1', { state: 'idle' });
    // The page keeps the running turn it holds over an older page's copy, so only the event brings the finished one.
    await historyVia(p.service, { pageKey: p.key, scopeGen: p.scopes.scope(p.key)!.scopeGen, opId: 'h', sessionId: 's1', before: 'r1', limit: 1 });
    p.service.sessionsChanged();
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    await vi.advanceTimersByTimeAsync(TURN_CHAPTERS_MS);
    expect(p.turns().at(-1)).toMatchObject([{ id: 'm1', finished: true, finalReplyId: 'r1' }]);
  });
});

describe('conversation-tool-calls', () => {
  /** A counted turn whose update heads 250 calls before its final reply. */
  async function long(read?: (record: RecordCall[]) => Promise<RecordCall[] | null>) {
    const p = read === undefined ? setup() : setup(read);

    p.message('m1', 1_000);
    p.reply('u1', 1_100, 'aside');
    p.calls('u1', 1, 250);
    p.reply('r1', 1_200);
    await p.counted();
    return p;
  }

  it("pages a chapter's calls newest first, 20 then 100 at a time, each read from its harness's record", async () => {
    const p = await long();
    const first = await toolCallsVia(p.service, p.body('chapter:u1'));

    expect(first).toEqual({ status: 200, body: { calls: Array.from({ length: 20 }, (_, index) => `Shell: n-u1 ${231 + index}`), more: 230 } });

    const pages = [];

    for (let before = 230; before > 0; ) {
      const page = (await toolCallsVia(p.service, p.body('chapter:u1', before))).body as { calls: string[]; more: number };

      pages.push([page.calls.length, page.calls[0], page.more]);
      before = page.more;
    }

    expect(pages).toEqual([
      [100, 'Shell: n-u1 131', 130],
      [100, 'Shell: n-u1 31', 30],
      [30, 'Shell: n-u1 1', 0],
    ]);
    expect(p.reads).toHaveBeenCalledTimes(4);
  });

  it("lists a stage report's chapter from the calls after its own call", async () => {
    const p = setup();

    p.message('m1', 1_000);
    p.calls('m1', 1, 2);
    p.stageCall('m1');
    p.stage('st1', 1_050);
    p.calls('m1', 3, 1);
    p.reply('r1', 1_100);
    await p.counted();
    expect(await toolCallsVia(p.service, p.body('chapter:m1:start'))).toEqual({ status: 200, body: { calls: ['Shell: n-m1 1', 'Shell: n-m1 2'], more: 0 } });
    expect(await toolCallsVia(p.service, p.body('chapter:st1'))).toEqual({ status: 200, body: { calls: ['Shell: n-m1 3'], more: 0 } });
  });

  it('answers gone for a record that no longer holds the calls, a harness that reads none or a chapter not kept', async () => {
    let gone = false;
    const p = await long(async (record) => (gone ? null : record));

    gone = true;
    expect(await toolCallsVia(p.service, p.body('chapter:u1'))).toEqual({ status: 200, body: { gone: true } });
    expect(await toolCallsVia(p.service, p.body('chapter:nothing'))).toEqual({ status: 200, body: { gone: true } });
    // The record no longer holds the chapter's calls, as after the transcript was replaced.
    gone = false;
    p.record.splice(0);
    expect(await toolCallsVia(p.service, p.body('chapter:u1'))).toEqual({ status: 200, body: { gone: true } });

    const none = setup(null);

    none.message('m1', 1_000);
    none.reply('u1', 1_100, 'aside');
    expect(await toolCallsVia(none.service, none.body('chapter:u1'))).toEqual({ status: 200, body: { gone: true } });
  });

  it('answers 409 for a read that failed, and reads again on the next ask', async () => {
    let fail = false;
    const p = await long(async (record) => {
      if (fail) throw new Error('the daemon is not reachable');
      return record;
    });

    fail = true;
    expect(await toolCallsVia(p.service, p.body('chapter:u1'))).toEqual({ status: 409, body: { error: 'Could not read the tool calls: the daemon is not reachable' } });
    fail = false;
    expect(await toolCallsVia(p.service, p.body('chapter:u1'))).toMatchObject({ status: 200, body: { more: 230 } });
  });

  it("refuses a page outside the session's scope, and a slow read whose page moved before it answered", async () => {
    let finish: () => void = () => {};
    let slow = false;
    const p = await long((record) => (slow ? new Promise((done) => (finish = () => done(record))) : Promise.resolve(record)));

    expect(await toolCallsVia(p.service, { ...p.body('chapter:u1'), pageKey: p.other })).toMatchObject({ status: 403 });

    slow = true;
    const answer = toolCallsVia(p.service, p.body('chapter:u1'));

    await vi.waitFor(() => expect(p.reads).toHaveBeenCalledTimes(1));
    p.scopes.select(p.key, 2);
    finish();
    expect((await answer).status).toBe(403);
  });
});
