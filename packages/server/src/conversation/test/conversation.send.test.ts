import { appendFileSync, closeSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backgroundDetail } from '@volant/domain/list/group';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { Store } from '../../db/store.js';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { Session as StoredSession } from '@volant/domain/model';
import type { ConversationAdapter, ConversationChanged, ConversationPorts, DeliveryOutcome, SendGuard } from '@volant/domain/contract/conversation';
import { BACKGROUND_DETAIL, PERMISSION_PROMPT, projectSlug } from '@volant/claude';
import { HolderError } from '@volant/holder';
import { ConversationService, sessionView, typedText } from '../conversation.js';
import type { ConversationServiceDeps } from '../conversation.js';
import type { PageEvents } from '../../page/pageEvents.js';
import type { InputOutcome } from '@volant/claude';
import { readModel, pageList } from '../../read-model/readModel.js';
import { windowOf } from '../../access/workspaces.js';
import { canonicalFolder } from '../../new-session/folders.js';
import { PageScopes } from '../../access/pageScopes.js';
import type { PageScope, SessionScope } from '../../access/pageScopes.js';
import type { Snapshot, WorkItemView } from '../../read-model/snapshot.js';
import { questionIndex } from '../questions.js';
import { questionCardOpen } from '../../flow/flowRunner.js';
import type { PageHeader } from '../../read-model/readModel.js';
import { SessionCommands } from '../../sessions/sessionCommands.js';
import type { SessionCommandsDeps } from '../../sessions/sessionCommands.js';
import { NOW, item, session, snapshot } from '../../test/viewFixtures.js';
import { openPageFile } from '../../files/localFiles.js';
import { useTempDir, dir, stored, pageOn, FakeHeld, settled, setupSend, select } from './conversationFixtures.js';
import { busyWith } from '../../test/helpers.js';
import { ServerRestart } from '../../lifecycle/restart.js';
import { decodePageEvent, SETTINGS } from '@volant/shared/routes/pageEvents';
import { sendVia } from './sessionRouteCalls.js';
import { threadRecord } from '@volant/codex';

useTempDir();

describe('ConversationService send', { timeout: 20_000 }, () => {

  it("logs one harness's failing reads once and its recovery, whatever another harness's reads do", async () => {
    let failing = true;
    const adapter = { poll: async () => { if (failing) throw new Error('The connection to Codex closed.'); }, readEnded: () => undefined, close: () => undefined } as unknown as ConversationAdapter;
    const { service, logs } = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });
    const read = (): string[] => logs.filter((line) => line.startsWith('sessions: '));

    await service.poll();
    await service.poll();
    expect(read()).toEqual(['sessions: could not read conversations: The connection to Codex closed.']);
    failing = false;
    await service.poll();
    expect(read()).toEqual(['sessions: could not read conversations: The connection to Codex closed.', 'sessions: conversations readable again']);
    service.stop();
  });

  it("makes an earlier session the work item's session before a reply in it is sent, then resumes it as any ended session; a refused pick sends nothing", async () => {
    const calls: string[] = [];
    let refuse: string | null = null;
    const pick = (workItemId: number, sessionId: string): string | null => {
      calls.push(`pick ${workItemId} ${sessionId}`);

      if (refuse === null) {
        // As the flow's pick-session writes it.
        context.store.sessions.updateSession(sessionId, { currentAt: NOW + 1 });
      }

      return refuse;
    };
    const resume = async (sessionId: string): Promise<string | null> => {
      calls.push(`resume ${sessionId} current ${context.store.sessions.sessionsFor(2).at(-1)!.id}`);

      return 'Not resumed in this test.';
    };
    const context = setupSend(new FakeHeld(), { pick, resume });
    const { service, store, scopes, open } = context;
    const current = store.sessions.session('s2')!;

    store.sessions.insertSession({ ...current, id: 'e1', nativeSessionId: 'n-e1', shortId: 'n-e1', state: 'ended', launchId: null, startedAt: current.startedAt - 1_000, currentAt: current.startedAt - 1_000 });
    const { key } = open(2);

    expect(scopes.select(key, 2, 'e1')).toBe(true);
    const gen = scopes.scope(key)!.scopeGen;

    refuse = 'You cannot reply in an earlier session during triage or worktree setup, or while the work item is queued.';
    expect(await sendVia(service, { pageKey: key, scopeGen: gen, opId: 'r-1', sessionId: 'e1', launch: null, text: 'Go on here' })).toEqual({ status: 409, body: { error: refuse } });
    expect(store.conversations.messageByOpId('e1', 'r-1')).toBeNull();

    refuse = null;
    const sent = await sendVia(service, { pageKey: key, scopeGen: gen, opId: 'r-2', sessionId: 'e1', launch: null, text: 'Go on here' });

    expect(sent).toMatchObject({ status: 200, body: { message: { sessionId: 'e1', text: 'Go on here' } } });
    await settled(() => expect(calls).toEqual(['pick 2 e1', 'pick 2 e1', 'resume e1 current e1']));
    // The page's scope follows the pick with the next snapshot (PageScopes.update).
    expect(scopes.scope(key)).toMatchObject({ sessionId: 'e1', earlier: true });
  });

  it('holds a reply until a stop or release in the session\'s lane ends, then resumes the session it ended', async () => {
    const calls: string[] = [];
    let ended!: () => void;
    const ending = new Promise<void>((resolve) => (ended = resolve));
    const context = setupSend(new FakeHeld(), {
      pick: () => null,
      ending: (sessionId) => (sessionId === 'e1' ? ending : null),
      resume: async (sessionId) => {
        calls.push(`resume ${sessionId}`);
        return 'Not resumed in this test.';
      },
    });
    const { service, store, scopes, open } = context;
    const current = store.sessions.session('s2')!;

    store.sessions.insertSession({ ...current, id: 'e1', nativeSessionId: 'n-e1', shortId: 'n-e1', state: 'idle', releasing: true, launchId: null, startedAt: current.startedAt - 1_000, currentAt: current.startedAt - 1_000 });
    const { key } = open(2);

    scopes.select(key, 2, 'e1');
    expect(await sendVia(service, { pageKey: key, scopeGen: scopes.scope(key)!.scopeGen, opId: 'r-1', sessionId: 'e1', launch: null, text: 'Go on here' })).toMatchObject({ status: 200 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toEqual([]);

    // The release ended the session, so the reply resumes it.
    store.sessions.updateSession('e1', { state: 'ended', released: true, releasing: false });
    ended();
    await settled(() => expect(calls).toEqual(['resume e1']));
  });

  it('shows a child session as a child, with the cards the operator answers in it', () => {
    const { service, store, scopes, open, pageEvents } = setupSend();
    const current = store.sessions.session('s2')!;

    store.sessions.insertSession({ ...current, id: 'c1', kind: 'child', parentId: 's2', startedAt: current.startedAt + 1_000, currentAt: undefined as never, currents: undefined as never });
    const { key } = open(2);

    scopes.select(key, 2, 'c1');
    const shown = (pageEvents.hello(key) as unknown as { sessions: Array<{ id: string; earlier?: string; permissions?: unknown[]; parent?: { id: string } }> }).sessions[0]!;

    expect(shown).toMatchObject({ id: 'c1', earlier: 'child', parent: { id: 's2' } });
    // Its row in the header's menu carries its latest stage, as the current session's does.
    store.conversations.setState({ id: 'st1', sessionId: 'c1', workItemId: 2, replyId: null, at: NOW, headline: 'Reviewing the diff' });
    expect(service.entry(2)!.sessions).toEqual([expect.objectContaining({ sessionId: 'c1', parentId: 's2', stage: 'Reviewing the diff' })]);
    expect(service.entry(2)).not.toHaveProperty('stage');
    store.conversations.setState({ id: 'st2', sessionId: 's2', workItemId: 2, replyId: null, at: NOW, headline: 'Waiting for the review' });
    expect(service.entry(2)).toMatchObject({ sessionId: 's2', stage: 'Waiting for the review' });
    expect(shown).not.toHaveProperty('permissions', []);
  });

  it('tells the page what a reply in an earlier session does: resume it, resume it beside the current one in a turn, take it while it runs, or nothing', () => {
    const { store, scopes, open, pageEvents } = setupSend();
    const current = store.sessions.session('s2')!;

    store.sessions.insertSession({ ...current, id: 'e1', nativeSessionId: 'n-e1', shortId: 'n-e1', state: 'ended', launchId: null, startedAt: current.startedAt - 1_000, currentAt: current.startedAt - 1_000 });
    const { key } = open(2);
    const shown = () => (pageEvents.hello(key) as { sessions: Array<{ id: string; conversation: string; reason: string | null; earlier?: string }> }).sessions[0]!;

    scopes.select(key, 2, 'e1');
    store.sessions.updateSession('s2', { state: 'idle' });
    expect(shown()).toMatchObject({ id: 'e1', conversation: 'full', earlier: 'resumes' });
    store.sessions.updateSession('s2', { state: 'running' });
    expect(shown()).toMatchObject({ conversation: 'full', earlier: 'beside' });
    // In another folder, it does not share the current session's files.
    store.sessions.updateSession('e1', { cwd: 'D:/elsewhere' });
    expect(shown()).toMatchObject({ earlier: 'resumes' });
    store.sessions.updateSession('e1', { state: 'running', cwd: current.cwd });
    expect(shown()).toMatchObject({ conversation: 'full', earlier: 'running' });
    // A session Volant Code cannot reach stays read-only, with why.
    store.sessions.updateSession('e1', { state: 'ended', harnessRecord: null });
    expect(shown()).toMatchObject({ conversation: 'none', earlier: 'read-only', reason: 'Volant Code did not hold this session in its terminal host, so the session cannot be reached.', interactions: [] });
    // The current session shown says nothing of a reply.
    scopes.select(key, 2);
    expect(shown()).not.toHaveProperty('earlier');
  });

  it("types a message into the window's session, answers at once with it open, and shows it sent once the transcript has it, in its own window only", async () => {
    const { service, held, open, body, view, store } = setupSend();
    const mine = open(2);
    const theirs = open(3);
    const answer = await sendVia(service, body(mine.key));

    expect(answer).toMatchObject({ status: 200, body: { message: { type: 'message', id: 'm-1', origin: 'typed', text: 'Fix the build', delivery: 'open', error: null } } });
    expect((answer.body as { message: object }).message).not.toHaveProperty('opId');
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));

    expect(held.writes).toEqual(['\u001b[200~Fix the build\u001b[201~', '\r']);
    expect(held.reservations).toEqual([{ sessionId: 's2', launch: 'launch-1' }]);
    expect(held.released).toBe(1);
    expect(mine.frames.filter((frame) => frame.type === 'message')).toMatchObject([{ message: { id: 'm-1', delivery: 'open' } }, { message: { id: 'm-1', delivery: 'sent' } }]);
    expect(theirs.frames.filter((frame) => frame.type === 'message')).toEqual([]);

    // The transcript's entry confirms the message in place, with no second copy.
    await service.poll();
    expect(store.conversations.conversation('s2', null, 10).items).toMatchObject([{ id: 'm-1', delivery: 'sent', transcriptUuid: 'typed-2' }]);

    // A retried command returns the first message and types nothing again; the stored message keeps when it was pasted, which the view never gets.
    expect(await sendVia(service, body(mine.key, { text: 'other words' }))).toMatchObject({ status: 200, body: { message: { id: 'm-1', text: 'Fix the build' } } });
    expect(held.writes).toHaveLength(2);
    expect(store.conversations.message('m-1')?.pastedAt).toEqual(expect.any(Number));
    expect(JSON.stringify(mine.frames)).not.toContain('pastedAt');
  });

  it('runs a typed message as an operation a server restart waits for until its outcome, and sends none the paused server refuses', async () => {
    const { service, open, body, store, held, activity } = setupSend();
    const mine = open(2);

    await sendVia(service, body(mine.key));
    expect(busyWith(activity)).toEqual(['a message is being sent']);
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    expect(busyWith(activity)).toEqual([]);

    // A message sent while paused waits in its session's queue, which the restart does not wait for, and goes once the pause ends.
    const paused = activity.pause();

    expect(await sendVia(service, body(mine.key, { opId: 'op-2', text: 'Later' }))).toMatchObject({ status: 200, body: { message: { id: 'm-2', delivery: 'open' } } });
    await new Promise((done) => setTimeout(done, 20));
    expect(busyWith(activity)).toEqual([]);
    expect(held.writes).toEqual(['\u001b[200~Fix the build\u001b[201~', '\r']);
    paused.resume();

    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes).toEqual(['\u001b[200~Fix the build\u001b[201~', '\r', '\u001b[200~Later\u001b[201~', '\r']);
  });

  it("takes back a sent message its agent dropped before reading it (G-D): it leaves the conversation and its text goes back to the composer", async () => {
    const { service, open, body, store } = setupSend();
    const mine = open(2);

    await sendVia(service, body(mine.key));
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    service.undelivered('m-1', 'Claude dropped this message before reading it.');

    expect(store.conversations.message('m-1')).toBeNull();
    expect(mine.frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-1', delivery: 'not-sent', error: 'Claude dropped this message before reading it.' }, giveBack: true });
    // One the store no longer has changes nothing.
    service.undelivered('m-1', 'again');
  });
  describe('a Stop with messages waiting', () => {
    /** A Codex session whose adapter holds what the test says and whose interrupt waits for the test, with a request open while `asks`. */
    const stopping = () => {
      const state = { asks: true, received: [] as string[], settle: (_why: string | null): void => {}, late: null as (() => void) | null };
      const adapter = {
        poll: async () => undefined,
        readEnded: () => undefined,
        send: (_session: StoredSession, message: ConversationMessage, _text: string, done: (outcome: DeliveryOutcome) => void, guard: SendGuard) => {
          const go = (): void => {
            const hold = guard.blocked?.() ?? null;

            if (hold !== null) return done({ delivery: 'held', hold });
            state.received.push(message.id);
            done({ delivery: 'sent' });
          };

          if (message.text === 'Slow') state.late = go;
          else go();
        },
        interrupt: () =>
          new Promise<string | null>((resolve) => {
            state.settle = (why) => {
              state.asks = false;
              resolve(why);
            };
          }),
        permissions: { ready: () => true, open: () => [], blocker: () => (state.asks ? { requestId: 'c:1' } : null), answer: async () => {} },
        commands: () => [],
        cannotSend: () => null,
        close: () => undefined,
      } as unknown as ConversationAdapter;
      const unsent: string[] = [];
      const sent = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]), promptUnsent: (event) => void unsent.push(event.messageId) });

      sent.store.sessions.updateSession('s2', { harness: 'codex', harnessRecord: threadRecord(null), state: 'running' });

      const page = sent.open(2);
      const scope = { key: page.key, sessionId: 's2', workItemId: 2, recheck: () => null } as unknown as SessionScope;
      const back = () => page.frames.filter((frame) => frame['giveBack'] === true).map((frame) => (frame['message'] as { text: string }).text);

      return { ...sent, state, page, unsent, back, stop: () => sent.service.interrupt(scope), message: (opId: string, text: string) => sendVia(sent.service, sent.body(page.key, { opId, text })) };
    };
    const extra = { sessionId: 's2', workItemId: 2, at: 1, origin: 'typed' as const, transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open' as const, error: null, pastedAt: null, launch: 'launch-1', answers: [] };

    it("returns the operator's in order, while later ones, another session's and an approved prompt go on after it", async () => {
      const t = stopping();

      await t.message('op-1', 'First');
      await t.message('op-2', 'Second');
      t.store.conversations.addMessage({ ...extra, id: 'm-helper', text: 'Done.', opId: 'x', fromSession: 's3' });
      t.store.conversations.addMessage({ ...extra, id: 'm-approve', text: '/ship', opId: 'approve-1' });
      t.service.dispatch('m-helper');
      t.service.dispatch('m-approve');

      const stopped = t.stop();

      expect(await t.stop()).toBe('The session is already being stopped.');
      await t.message('op-3', 'Later');
      t.state.asks = false;
      t.service.sessionsChanged();
      expect(t.state.received).toEqual([]);
      t.state.settle(null);
      expect(await stopped).toBeNull();
      expect(t.back()).toEqual(['First', 'Second']);
      await settled(() => expect(t.state.received).toHaveLength(3));
      expect(t.state.received.sort()).toEqual(['m-3', 'm-approve', 'm-helper']);
      t.service.stop();
    });

    it('returns it once to the window that sent it, which shows another session by then', async () => {
      const t = stopping();

      await t.message('op-1', 'First');

      const stopped = t.stop();

      select(t.scopes, t.service, t.page.key, { workItemId: 1 });
      t.state.settle(null);
      await stopped;
      select(t.scopes, t.service, t.page.key, { workItemId: 2 });
      expect(t.back()).toEqual(['First']);
      t.service.stop();
    });

    it('leaves them waiting, to go once nothing holds them, when it fails', async () => {
      const t = stopping();

      await t.message('op-1', 'First');

      const stopped = t.stop();

      t.state.settle('No turn is running.');
      expect(await stopped).toBe('No turn is running.');
      expect(t.back()).toEqual([]);
      await settled(() => expect(t.state.received).toEqual(['m-1']));
      t.service.stop();
    });

    it('returns one its harness had begun to send and gives back unwritten only after the Stop', async () => {
      const t = stopping();

      t.state.asks = false;
      await t.message('op-1', 'Slow');
      await settled(() => expect(t.state.late).not.toBeNull());

      const stopped = t.stop();

      t.state.settle(null);
      await stopped;
      t.state.late!();
      expect([t.back(), t.state.received]).toEqual([['Slow'], []]);
      t.service.stop();
    });

    it('never gives an approved prompt its agent dropped back to a composer, since Approve offers it again', async () => {
      const t = stopping();

      t.state.asks = false;
      t.store.conversations.addMessage({ ...extra, id: 'm-approve', text: '/ship', opId: 'approve-1' });
      t.service.dispatch('m-approve');
      await settled(() => expect(t.state.received).toEqual(['m-approve']));
      t.service.undelivered('m-approve', 'Claude was stopped before it read this message.');
      expect([t.back(), t.unsent]).toEqual([[], ['m-approve']]);
      t.service.stop();
    });
  });

  it("ends a running send when the service stops, so the server's stop does not wait for it", async () => {
    const held = new FakeHeld();
    // The typing never gets the input box, so the send runs until the stop.
    held.reserve = () => new Promise(() => {});
    const { service, questions, open, body, activity } = setupSend(held);
    const mine = open(2);

    await sendVia(service, body(mine.key));
    await new Promise((done) => setTimeout(done, 20));
    expect(busyWith(activity)).toEqual(['a message is being sent']);
    // As the server stops them.
    questions.stop();
    await service.stop();
    await activity.settled();
    expect(busyWith(activity)).toEqual([]);
  });

  it('waits for a running conversation read when it stops, and reads nothing after', async () => {
    let reads = 0;
    let release = () => {};
    const adapter = { poll: () => (reads++, new Promise<void>((done) => (release = done))), readEnded: () => undefined, close: () => undefined } as unknown as ConversationAdapter;
    const { service } = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });
    const read = service.poll();
    let stopped = false;
    const stop = service.stop().then(() => {
      stopped = true;
    });

    await new Promise((done) => setTimeout(done, 20));
    expect(stopped).toBe(false);
    release();
    await Promise.all([read, stop]);
    expect(stopped).toBe(true);

    await service.poll();
    expect(reads).toBe(1);
  });

  it('runs a conversation read as an operation a server restart waits for, then restarts once it ends', async () => {
    let release = () => {};
    const adapter = { poll: () => new Promise<void>((done) => (release = done)), readEnded: () => undefined, close: () => undefined } as unknown as ConversationAdapter;
    const { service, activity } = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });
    const lines: string[] = [];
    const calls: string[] = [];
    const restart = new ServerRestart({
      build: 'b1',
      installed: () => 'b2',
      pause: () => activity.pause(),
      successor: async () => (calls.push('successor'), { pid: 42, cancel: () => calls.push('cancel'), exited: new Promise<void>(() => {}) }),
      handOver: async () => void calls.push('handOver'),
      log: (line) => lines.push(line),
    });
    const read = service.poll();

    expect(busyWith(activity)).toEqual(['conversations are being read']);
    await restart.check();
    expect(calls).toEqual([]);
    expect(lines).toEqual(['server: will restart on build b2 after this ends: conversations are being read']);

    release();
    await read;
    await restart.check();

    expect(calls).toEqual(['successor', 'handOver']);
    expect(lines.at(-1)).toBe('server: restarting from build b1 onto build b2 (it is installed)');
  });

  it('reads no conversation at a poll while the server is paused, and reads again once it resumes', async () => {
    let reads = 0;
    const adapter = { poll: async () => void reads++, readEnded: () => undefined, close: () => undefined } as unknown as ConversationAdapter;
    const { service, activity } = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });
    const paused = activity.pause();

    await expect(service.poll()).resolves.toBeUndefined();
    expect(reads).toBe(0);

    paused.resume();
    await service.poll();
    expect(reads).toBe(1);
    service.stop();
  });

  it("types the server's continue text after a usage limit through the same guarded input, with no window, and refuses a session it cannot type into", async () => {
    const { service, held, store } = setupSend();

    expect(service.continueAfterLimit('s2', 'Continue.')).toBeNull();
    await settled(() => expect(store.conversations.conversation('s2', null, 10).items.at(-1)).toMatchObject({ origin: 'typed', text: 'Continue.', delivery: 'sent' }));
    expect(held.writes).toEqual(['\u001b[200~Continue.\u001b[201~', '\r']);
    expect(held.reservations).toEqual([{ sessionId: 's2', launch: 'launch-1' }]);

    // The continue text never resumes an ended session, though a message does.
    store.sessions.updateSession('s2', { state: 'ended' });
    expect(service.continueAfterLimit('s2', 'Continue.')).toBe('Session ended.');
    expect(service.continueAfterLimit('nope', 'Continue.')).toBe('Session ended.');
    expect(held.writes).toHaveLength(2);
  });

  it('types a message and a slash command without tags', async () => {
    const settings = { focusMode: true, messageTimes: false };
    const { service, held, open, body, store } = setupSend();
    const mine = open(2);

    expect(mine.frames[0]).not.toHaveProperty('voice');
    expect(await sendVia(service, body(mine.key, { text: '/x why' }))).toMatchObject({ status: 200, body: { message: { id: 'm-1', text: '/x why', origin: 'typed' } } });
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    // A typed message's leading slash is escaped, as it is not a command; nothing is put before it.
    expect(held.writes[0]).toBe('\u001b[200~\\/x why\u001b[201~');
    await service.poll();
    expect(store.conversations.conversation('s2', null, 10).items).toMatchObject([{ id: 'm-1', text: '/x why', transcriptUuid: 'typed-2' }]);

    expect(await sendVia(service, body(mine.key, { opId: 'op-2', text: '/compact', command: true }))).toMatchObject({ status: 200, body: { message: { origin: 'typed' } } });
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes[2]).toBe('\u001b[200~/compact\u001b[201~');
  });

  it('logs one timing line per typed message with its input steps', async () => {
    const { service, open, body, logs } = setupSend();
    const mine = open(2);

    expect(await sendVia(service, body(mine.key, { text: 'Typed', opId: 'op-typed' }))).toMatchObject({ status: 200 });
    // A message sent quickly gets only a short debug line besides its steps (operator decision 2026-11-25).
    await vi.waitFor(() => expect(logs.filter((line) => line.startsWith('session s2: message '))).toEqual([
      expect.stringMatching(/^session s2: message sent in \d+\.\d s$/),
      expect.stringMatching(/^session s2: message m-\d+ sent, steps: queue \d+ ms, guards/),
    ]));
  });

  it('types a dictated draft with the voice tag but leaves a command untagged', async () => {
    const { service, held, open, body, store } = setupSend();
    const mine = open(2);

    expect(await sendVia(service, body(mine.key, { text: 'Fix the build, please', dictated: true }))).toMatchObject({ status: 200, body: { message: { id: 'm-1', origin: 'voice' } } });
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    expect(held.writes[0]).toBe('\u001b[200~[voice] Fix the build, please\u001b[201~');

    // A slash command chosen after dictating goes untagged.
    expect(await sendVia(service, body(mine.key, { opId: 'op-2', text: '/compact', command: true, dictated: true }))).toMatchObject({ status: 200, body: { message: { origin: 'typed' } } });
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes).toContain('\u001b[200~/compact\u001b[201~');

    // dictated is true or false, or left out.
    expect((await sendVia(service, body(mine.key, { opId: 'op-3', text: 'x', dictated: 'yes' }))).status).toBe(400);
    expect(await sendVia(service, body(mine.key, { opId: 'op-4', text: 'Typed', dictated: false }))).toMatchObject({ status: 200, body: { message: { origin: 'typed' } } });
    await settled(() => expect(store.conversations.message('m-3')?.delivery).toBe('sent'));
  });

  it("escapes a dictated message's words only where its harness types them into a terminal, never in what a structured peer receives", async () => {
    const spoken = '/compact\tthe plan';
    const terminal = setupSend();
    const mine = terminal.open(2);

    await sendVia(terminal.service, terminal.body(mine.key, { text: spoken, dictated: true }));
    // The terminal's input box would take a leading `/` as a command and a tab as completion.
    await settled(() => expect(terminal.held.writes[0]).toBe('\u001b[200~[voice] \\/compact the plan\u001b[201~'));
    terminal.service.stop();

    const received: string[] = [];
    const adapter = {
      poll: async () => undefined,
      readEnded: () => undefined,
      send: (_session: StoredSession, _message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void) => {
        received.push(text);
        done({ delivery: 'sent' });
      },
      commands: () => [],
      cannotSend: () => null,
      close: () => undefined,
    } as unknown as ConversationAdapter;
    const structured = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });

    structured.store.sessions.updateSession('s2', { harness: 'codex', harnessRecord: threadRecord(null) });
    const theirs = structured.open(2);

    await sendVia(structured.service, structured.body(theirs.key, { text: spoken, dictated: true }));
    await settled(() => expect(received).toEqual(['[voice] /compact\tthe plan']));
    structured.service.stop();
  });

  it('sends the primary response to windows when a reply is added', async () => {
    const { service, pageEvents, open } = setupSend();
    const mine = open(2);
    const theirs = open(3);

    writeFileSync(join(dir, 'projects', projectSlug('D:/w12'), 'n2.jsonl'), `${JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.\n[details]\nMore.' }] } })}\n`);
    await service.poll();
    expect(mine.frames.filter((frame) => frame.type === 'reply').at(-1)).toMatchObject({ reply: { primaryResponse: 'Done.' } });
    // An event goes to the one window named.
    pageEvents.notify(mine.key, SETTINGS, { settings: { focusMode: true } });
    expect(mine.frames.at(-1)).toMatchObject({ type: 'settings' });
    expect(theirs.frames.some((frame) => frame.type === 'settings') || theirs.frames.some((frame) => JSON.stringify(frame).includes('Done.'))).toBe(false);
  });

  it("emits each event in the form the page stream's declarations decode", async () => {
    const { service, pageEvents, store, body, scopes, view } = setupSend();
    const key = pageOn(scopes, view.view, 2);
    const frames: Array<{ name: string; data: string }> = [];

    pageEvents.open(key, (frame) => frames.push({ name: /^event: (.*)$/m.exec(frame)![1]!, data: /^data: (.*)$/m.exec(frame)![1]! }));
    await sendVia(service, body(key));
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    writeFileSync(join(dir, 'projects', projectSlug('D:/w12'), 'n2.jsonl'), `${JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } })}\n`);
    await service.poll();
    pageEvents.notify(key, SETTINGS, { settings: { focusMode: true } });

    const decoded = frames.map((frame) => decodePageEvent(frame.name, frame.data));

    expect(decoded.filter((one) => one === null || 'error' in one)).toEqual([]);
    expect(frames.map((frame) => frame.name)).toEqual(expect.arrayContaining(['hello', 'message', 'reply', 'settings']));
  });

  it('refuses a malformed command, another window, a forged session, a stale scope, an empty or long text, and a session that cannot take it', async () => {
    const { service, held, open, body, view, store } = setupSend();
    const { key } = open(2);
    const other = open(3).key;
    const refused = (patch: Record<string, unknown>, window = key) => sendVia(service, body(window, patch));

    expect(await sendVia(service, { pageKey: key, scopeGen: 1, sessionId: 's2', text: 'x' })).toEqual({ status: 400, body: { error: 'Expected {pageKey, scopeGen, opId, sessionId, launch, text | answers: [{card, slug, letters, other}], command?, dictated?, choice?, endsBackgroundWork?}.', code: 'invalid-input' } });
    expect(await refused({}, 'forged')).toEqual({ status: 403, body: { error: "Nothing was done: this page's connection to the server ended. Try again once the page reconnects, or reload the page.", code: 'page-closed' } });
    expect(await refused({ sessionId: 's3', launch: 'launch-3' })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await refused({}, other)).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await refused({ scopeGen: 0 })).toEqual({ status: 409, body: { error: "Nothing was done: you switched to another session. Try again.", code: 'scope-changed' } });
    expect(await refused({ text: '  \n ' })).toEqual({ status: 400, body: { error: 'The message is empty.', code: 'invalid-input' } });
    expect(await refused({ text: 'x'.repeat(10_001) })).toEqual({ status: 400, body: { error: 'The message is longer than 10,000 characters.', code: 'invalid-input' } });
    expect(await refused({ launch: 'launch-0' })).toEqual({ status: 409, body: { error: 'The session restarted while you typed. Send the message again.' } });
    held.cannotType_ = 'The terminal host is from an older build and cannot type. To switch to this build, run server.js holder stop --all.';
    expect(await refused({})).toEqual({ status: 409, body: { error: held.cannotType_ } });
    held.cannotType_ = null;

    expect(store.conversations.conversation('s2', null, 10).items).toEqual([]);
    expect(held.writes).toEqual([]);
  });

  describe('to an ended held session', () => {
    /** A held process whose screen stays blank for `blank` more reads, as a resumed process is before it draws its input box. */
    class Resumed extends FakeHeld {
      blank = 0;
      /** How many blank reads were left at each write. */
      readonly blankAtWrite: number[] = [];

      override async screen(session: string) {
        if (this.blank > 0) {
          this.blank--;
          return { data: '\r\n', cols: 40, rows: 5, rev: this.rev, keyAt: null };
        }

        return super.screen(session);
      }

      override async write(session: string, data: string) {
        this.blankAtWrite.push(this.blank);
        return super.write(session, data);
      }
    }

    /** A send setup whose `resume` holds s2 again under launch-2 once `go` is called, its new process blank for `blank` screen reads. */
    function resumable(refusal: string | null = null, blank = 3) {
      const held = new Resumed();
      const resumes: string[] = [];
      let go!: () => void;
      const gate = new Promise<void>((resolve) => (go = resolve));
      let resumed = false;
      const setup = setupSend(held, {
        resume: async (sessionId) => {
          resumes.push(sessionId);
          await gate;

          if (refusal !== null) {
            return refusal;
          }

          // A later resume, as HeldResume's lane runs it, finds the session live and spawns nothing.
          if (!resumed) {
            resumed = true;
            held.blank = blank;
            setup.store.sessions.updateSession(sessionId, { state: 'idle', endedAt: null, released: false, launchId: 'launch-2' });
          }

          return null;
        },
      });

      setup.store.sessions.updateSession('s2', { state: 'ended', endedAt: NOW, released: true });

      return { ...setup, held, resumes, go };
    }

    it('takes a message, resumes the session, waits for its input box, and types the message once under the new launch', async () => {
      const { service, held, open, body, store, resumes, go, logs } = resumable();
      const mine = open(2);

      expect(mine.frames[0]).toMatchObject({ type: 'hello', sessions: [{ id: 's2', state: 'ended', conversation: 'full', reason: null }] });
      expect(await sendVia(service, body(mine.key))).toMatchObject({ status: 200, body: { message: { id: 'm-1', text: 'Fix the build' } } });
      expect(resumes).toEqual(['s2']);
      go();
      await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
      expect(held.writes).toEqual(['\u001b[200~Fix the build\u001b[201~', '\r']);
      // Nothing was written until the input box showed.
      expect(held.blankAtWrite).toEqual([0, 0]);
      expect(logs).toContain('session s2: your message waits: Claude Code has not shown its input box yet');
      expect(held.reservations.map((one) => one.launch)).toEqual(['launch-2']);
      // A server that restarts while the message is typed settles it in the launch it was typed into.
      expect(store.conversations.message('m-1')?.launch).toBe('launch-2');
    });

    it("tells a session the idle release ended the operator's answer to its held message, resuming it as any session message does", async () => {
      const { service, held, store, resumes, go } = resumable();
      const commands = new SessionCommands({
        sessions: store.sessions,
        work: store.work,
        approvals: store.approvals,
        transaction: (fn: () => unknown) => store.transaction(fn),
        message: (from, to, text) => service.sessionMessage(from, to, text),
        note: () => {},
        changed: () => {},
        background: () => {},
        now: () => NOW,
      } as Partial<SessionCommandsDeps> as SessionCommandsDeps);
      const approval = store.approvals.hold({ sessionId: 's2', workItemId: 2, environment: 'env-laptop', machine: 'laptop', kind: 'message', target: 's-51', options: null, text: 'Run it.', at: NOW })!;

      expect(commands.answerApproval('s2', approval.id, 'deny')).toEqual({ answered: true });
      expect(resumes).toEqual(['s2']);
      go();
      await settled(() => expect(held.writes).toContain('\u001b[200~[from Volant Code]\nThe operator did not allow your message to laptop:s-51.\u001b[201~'));
    });

    it('types a second message sent while the resume runs once, after the first', async () => {
      const { service, held, open, body, store, resumes, go } = resumable();
      const mine = open(2);

      expect(await sendVia(service, body(mine.key, { text: 'First' }))).toMatchObject({ status: 200 });
      expect(await sendVia(service, body(mine.key, { opId: 'op-2', text: 'Second' }))).toMatchObject({ status: 200 });
      go();
      await settled(() => expect([store.conversations.message('m-1')?.delivery, store.conversations.message('m-2')?.delivery]).toEqual(['sent', 'sent']));
      expect(resumes).toEqual(['s2', 's2']);

      const pasted = held.writes.filter((data) => data !== '\r').join('');

      expect(pasted.split('First')).toHaveLength(2);
      expect(pasted.split('Second')).toHaveLength(2);
      expect(pasted.indexOf('First')).toBeLessThan(pasted.indexOf('Second'));
      expect(held.blankAtWrite.every((left) => left === 0)).toBe(true);
    });

    it('gives the message back with why when the resume is refused, typing nothing', async () => {
      const { service, held, open, body, store, go } = resumable('Session n2 still has 1 process from its previous run (pid 42). Stop the process or wait for the process to end.');
      const mine = open(2);

      expect(await sendVia(service, body(mine.key))).toMatchObject({ status: 200 });
      go();
      await settled(() => expect(mine.frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-1', delivery: 'not-sent', error: 'Session n2 still has 1 process from its previous run (pid 42). Stop the process or wait for the process to end.' } }));
      expect(store.conversations.message('m-1')).toBeNull();
      expect(held.writes).toEqual([]);
    });

    it('gives the message back when the resumed session never shows its input box, typing nothing', async () => {
      const { service, held, open, body, go } = resumable(null, Infinity);
      const mine = open(2);

      expect(await sendVia(service, body(mine.key))).toMatchObject({ status: 200 });
      go();
      await settled(() => expect(mine.frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-1', delivery: 'not-sent', error: expect.stringMatching(/did not show its input box/) } }));
      expect(held.writes).toEqual([]);
    });
  });

  it('types a slash command chosen from the list as it is, refuses one that is not a single /name line, and escapes a message that starts with a slash', async () => {
    const { service, held, open, body, view, store } = setupSend();
    const { key } = open(2);

    expect(await sendVia(service, body(key, { opId: 'op-c0', text: '/compact\nnow', command: true }))).toEqual({ status: 400, body: { error: 'A slash command is one line that starts with "/" and the command\'s name.' } });
    expect(await sendVia(service, body(key, { opId: 'op-c1', text: 'compact now', command: true }))).toEqual({ status: 400, body: { error: 'A slash command is one line that starts with "/" and the command\'s name.' } });
    expect(await sendVia(service, body(key, { opId: 'op-c2', text: '/compact', command: 'yes' }))).toEqual({ status: 400, body: { error: 'Expected {pageKey, scopeGen, opId, sessionId, launch, text | answers: [{card, slug, letters, other}], command?, dictated?, choice?, endsBackgroundWork?}.', code: 'invalid-input' } });
    expect(held.writes).toEqual([]);

    expect(await sendVia(service, body(key, { opId: 'op-c3', text: '/compact keep the plan', command: true }))).toMatchObject({ status: 200, body: { message: { id: 'm-1', text: '/compact keep the plan' } } });
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    expect(await sendVia(service, body(key, { opId: 'op-c4', text: '/compact keep the plan', command: false }))).toMatchObject({ status: 200 });
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));

    expect(held.writes).toEqual(['\u001b[200~/compact keep the plan\u001b[201~', '\r', '\u001b[200~\\/compact keep the plan\u001b[201~', '\r']);
  });

  it('types nothing when the session ends while the message waits on a menu, and says why', async () => {
    const { service, held, open, body, view, store, logs, activity } = setupSend();
    const { key, frames } = open(2);

    held.menu = true;
    await sendVia(service, body(key));
    await settled(() => expect(logs).toContain('session s2: your message waits: a menu is open in the terminal'));
    // The page sees why it waits.
    await settled(() => expect(frames.at(-1)).toMatchObject({ type: 'message', message: { id: 'm-1', delivery: 'open', hold: { on: 'session', reason: 'a menu is open in the terminal' } } }));
    expect(busyWith(activity)).toEqual([]);
    store.sessions.updateSession('s2', { state: 'ended' });
    service.sessionsChanged();
    await settled(() => expect(store.conversations.message('m-1')).toBeNull());

    // It leaves the conversation; its last event tells the window why, with its text, so the composer can take it back.
    expect(frames.at(-1)).toMatchObject({ type: 'message', message: { id: 'm-1', text: 'Fix the build', delivery: 'not-sent', error: 'Session ended.' } });
    expect(store.conversations.conversation('s2', null, 10).items).toEqual([]);
    // The same command again is refused with why, and types nothing.
    store.sessions.updateSession('s2', { state: 'idle' });
    expect(await sendVia(service, body(key))).toEqual({ status: 409, body: { error: 'Session ended.' } });
    expect(held.writes).toEqual([]);
    expect(held.reservations).toEqual([]);
    expect(logs).toContain('session s2: message m-1 not-sent: Session ended.');
  });

  it('types nothing into a session a newer one replaced, or one the reservation refuses', async () => {
    const { service, held, open, body, view, store, logs, scopes } = setupSend();
    const { key, frames } = open(2);

    held.refuse = 'Session ended. Open it in the terminal to resume it.';
    await sendVia(service, body(key));
    await settled(() => expect(store.conversations.message('m-1')).toBeNull());
    held.refuse = null;

    held.menu = true;
    await sendVia(service, body(key, { opId: 'op-2' }));
    store.sessions.insertSession({ ...(store.sessions.session('s2') as StoredSession), id: 's2b', nativeSessionId: 'n2b', startedAt: NOW + 1 });
    // The window has moved on to the newer session, yet it still hears that its message was not sent.
    vi.spyOn(scopes, 'showing').mockReturnValue([]);
    held.menu = false;
    await settled(() => expect(store.conversations.message('m-2')).toBeNull());
    expect(frames.at(-1)).toMatchObject({ type: 'message', message: { id: 'm-2', delivery: 'not-sent', text: 'Fix the build' } });
    expect(logs).toContain('session s2: message m-2 not-sent: The message was not sent: another session became the work item\'s session.');
    expect(held.writes).toEqual([]);
  });

  it("replays an opId only within the window's current session and scope generation", async () => {
    const { service, open, body, view, store } = setupSend();
    const { key } = open(2);

    // A message an earlier session of the work item got with this opId.
    store.conversations.addMessage({ id: 'm-earlier', sessionId: 's1', workItemId: 2, at: NOW, origin: 'typed', text: 'old', transcriptUuid: null, provisional: false, withdrawn: false, delivery: 'sent', error: null, opId: 'op-1', pastedAt: NOW });
    expect(await sendVia(service, body(key, { scopeGen: 0 }))).toEqual({ status: 409, body: { error: "Nothing was done: you switched to another session. Try again.", code: 'scope-changed' } });
    expect(await sendVia(service, body(key))).toMatchObject({ status: 200, body: { message: { id: 'm-1', text: 'Fix the build' } } });
    // The same command again answers the current session's message, not the earlier session's, and adds none.
    expect(await sendVia(service, body(key))).toMatchObject({ status: 200, body: { message: { id: 'm-1' } } });
    expect(store.conversations.conversation('s2', null, 10).items).toHaveLength(1);
  });

  it('fails a message whose screen read or write the holder client gave up on at its deadline, releasing its reservation', async () => {
    const held = new FakeHeld();
    const { service, open, body, view, store, logs } = setupSend(held);
    const { key } = open(2);
    const write = held.write.bind(held);

    // The paste's answer did not come and no Enter followed it, so nothing submitted the message: it is not sent.
    held.write = () => Promise.reject(new HolderError('The terminal host did not answer the request (write) within 5 seconds. The terminal host may still have done what was asked.'));
    await sendVia(service, body(key));
    await settled(() => expect(store.conversations.message('m-1')).toBeNull());
    expect(logs).toContain('session s2: message m-1 not-sent: The terminal host did not answer the request (write) within 5 seconds. The terminal host may still have done what was asked.');
    expect(held.released).toBe(1);

    // A screen read that was not answered: nothing was typed.
    held.write = write;
    held.screen = () => Promise.reject(new HolderError('The terminal host did not answer the request (snapshot) within 5 seconds. The terminal host may still have done what was asked.'));
    await sendVia(service, body(key, { opId: 'op-2' }));
    await settled(() => expect(store.conversations.message('m-2')).toBeNull());
    expect(logs).toContain('session s2: message m-2 not-sent: The terminal host did not answer the request (snapshot) within 5 seconds. The terminal host may still have done what was asked.');
  });

  it('keeps a queue that holds a message after its session leaves the live list, so a second message waits behind the first', async () => {
    const { service, held, open, body, view, store } = setupSend();
    const { key } = open(2);

    held.menu = true;
    await sendVia(service, body(key));
    // The session is still starting, which the transcript poll leaves out.
    store.sessions.updateSession('s2', { state: 'starting' });
    await service.poll();
    await sendVia(service, body(key, { opId: 'op-2', text: 'Second' }));
    store.sessions.updateSession('s2', { state: 'running' });
    held.menu = false;
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    // The second joined the first in the queue it was kept in, so both went as one paste.
    expect(held.writes).toEqual(['\u001b[200~Fix the build\n\nSecond\u001b[201~', '\r']);
    expect(store.conversations.message('m-1')?.delivery).toBe('sent');
  });

  it("types messages for the same launch that queue behind one another as one, keeps the continue text apart, and confirms each by the joined line", async () => {
    const { service, held, open, body, store, logs } = setupSend();
    const { key } = open(2);

    held.menu = true;
    await sendVia(service, body(key));
    expect(service.continueAfterLimit('s2', 'Continue.')).toBeNull();
    await sendVia(service, body(key, { opId: 'op-2', text: 'Second' }));
    await sendVia(service, body(key, { opId: 'op-3', text: '/third' }));
    held.menu = false;
    const items = () => store.conversations.conversation('s2', null, 10).items as Array<{ id: string; text: string; delivery: string; transcriptUuid: string | null }>;

    await settled(() => expect(items().map((item) => [item.text, item.delivery])).toEqual([['Fix the build', 'sent'], ['Continue.', 'sent'], ['Second', 'sent'], ['/third', 'sent']]));
    expect(held.writes.filter((write) => write !== '\r')).toEqual(['\u001b[200~Fix the build\u001b[201~', '\u001b[200~Continue.\u001b[201~', '\u001b[200~Second\n\n\\/third\u001b[201~']);
    expect(logs).toContain('session s2: a new message joins the message waiting to be typed, to go as one');

    const [second, third] = items().slice(2).map((item) => store.conversations.message(item.id)!);

    expect(second!.pastedAt).toBe(third!.pastedAt);

    // The joined line confirms both messages in place, with no terminal copy.
    await service.poll();
    expect(items().map((item) => [item.text, item.transcriptUuid])).toEqual([
      ['Fix the build', 'typed-2'],
      ['Continue.', 'typed-5'],
      ['Second', 'typed-8'],
      ['/third', 'typed-8'],
    ]);
  });

  it('settles a dictated message a stopped server left open by the text it typed, tags included', async () => {
    const { store, make, held, scopes, view } = setupSend();

    store.conversations.addMessage({ id: 'm-spoken', sessionId: 's2', workItemId: 2, at: NOW, origin: 'voice', text: 'half typed', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'op-s', pastedAt: NOW, launch: 'launch-1' });
    held.box = '[voice] half typed';

    const { service, pageEvents } = make();

    pageEvents.open(pageOn(scopes, view.view, 2), () => undefined);
    await settled(() => expect(store.conversations.message('m-spoken')).toBeNull());
    service.stop();
    // The box held exactly what was typed, so it was cleared.
    expect(held.writes).toEqual(['\u0015']);
    expect(held.box).toBe('');
  });

  it('settles a slash command or a dictated message with a leading slash a stopped server left in the box by the text the box holds', async () => {
    for (const [origin, text, box] of [['typed', '/compact', '/compact'], ['voice', '/compact the plan', '[voice] \\/compact the plan']] as const) {
      const { store, make, held, scopes, view } = setupSend();

      store.conversations.addMessage({ id: 'm-left', sessionId: 's2', workItemId: 2, at: NOW, origin, text, transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'op-l', pastedAt: NOW, launch: 'launch-1' });
      held.box = box;

      const { service, pageEvents } = make();

      pageEvents.open(pageOn(scopes, view.view, 2), () => undefined);
      await settled(() => expect(store.conversations.message('m-left')).toBeNull());
      service.stop();
      // Not submitted: the box held exactly what was typed, so it was cleared and the message was not sent.
      expect(held.writes, origin).toEqual(['\u0015']);
      expect(held.box, origin).toBe('');
    }
  });

  it('settles messages a stopped server left open once a window shows their session: never typed again, cleared only in their launch, and given back to its composer', async () => {
    const { store, make, held, logs, scopes, view, activity } = setupSend();
    const typed = { sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed' as const, transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open' as const, error: null };
    const stream = ({ pageEvents }: { pageEvents: PageEvents }) => {
      const frames: Array<{ type: string; [field: string]: unknown }> = [];

      pageEvents.open(pageOn(scopes, view.view, 2), (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));

      return frames;
    };
    const given = (frames: Array<{ type: string; [field: string]: unknown }>) =>
      frames.filter((frame) => frame.type === 'message').map((frame) => ({ ...(frame['message'] as { id: string; delivery: string; error: string }), giveBack: frame['giveBack'] }));

    store.conversations.addMessage({ ...typed, id: 'm-untyped', text: 'never pasted', opId: 'op-a', pastedAt: null, launch: 'launch-1' });
    store.conversations.addMessage({ ...typed, id: 'm-held', text: 'half typed', opId: 'op-b', pastedAt: NOW, launch: 'launch-1' });
    held.box = 'half typed';

    const made = make();
    const { service } = made;

    // Nothing is settled before a window that can take the text back connects.
    service.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.conversations.message('m-held')?.delivery).toBe('open');

    // Messages a stopped server left wait for a window, not for this server, so they do not hold off a server restart.
    expect(busyWith(activity)).toEqual([]);

    const frames = stream(made);

    // Settling them can clear the input box, so a restart waits for it.
    expect(busyWith(activity)).toEqual(['a message is being sent']);
    await settled(() => expect(store.conversations.message('m-held')).toBeNull());
    expect(busyWith(activity)).toEqual([]);
    service.stop();
    expect(store.conversations.message('m-untyped')).toBeNull();
    expect(held.writes).toEqual(['\u0015']);
    expect(held.box).toBe('');
    expect(held.reservations.at(-1)).toEqual({ sessionId: 's2', launch: 'launch-1' });
    expect(given(frames)).toMatchObject([
      { id: 'm-untyped', delivery: 'not-sent', error: 'The server restarted before typing the message. Send the message again.', giveBack: true },
      { id: 'm-held', delivery: 'not-sent', error: 'Claude Code did not take the message, so Volant Code cleared the message from the input box. Send the message again.', giveBack: true },
    ]);
    expect(logs).toContain('session s2: message m-held was being sent when the previous server stopped; checking the transcript and the screen for the message');

    // One typed into an earlier launch of the session, or by a server that kept no launch, is never cleared.
    held.box = 'other launch';
    store.conversations.addMessage({ ...typed, id: 'm-resumed', text: 'other launch', opId: 'op-c', pastedAt: NOW, launch: 'launch-0' });
    store.conversations.addMessage({ ...typed, id: 'm-old', text: 'other launch', opId: 'op-d', pastedAt: NOW });

    const next = make();
    const later = stream(next);

    await settled(() => expect([store.conversations.message('m-resumed'), store.conversations.message('m-old')]).toEqual([null, null]));
    next.service.stop();
    expect(held.box).toBe('other launch');
    expect(held.writes).toEqual(['\u0015']);
    expect(given(later).map((one) => [one.id, one.error]).sort()).toEqual([
      ['m-old', 'The server restarted while typing the message and could not read the input box. Check the terminal before you send the message again.'],
      ['m-resumed', 'The session restarted while you typed. Send the message again.'],
    ]);

    // A window that closed while its message was settled gets it back when a window shows the session again.
    held.box = 'closed early';
    store.conversations.addMessage({ ...typed, id: 'm-closed', text: 'closed early', opId: 'op-f', pastedAt: NOW, launch: 'launch-1' });

    const fourth = make();
    const shortFrames: Array<{ type: string; [field: string]: unknown }> = [];
    const short = fourth.pageEvents.open(pageOn(scopes, view.view, 2), (frame) => shortFrames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));

    short!.close();
    await settled(() => expect(store.conversations.message('m-closed')).toBeNull());
    expect(held.box).toBe('');
    expect(given(shortFrames)).toEqual([]);
    expect(given(stream(fourth)).map((one) => [one.id, one.delivery, one.giveBack])).toEqual([['m-closed', 'not-sent', true]]);
    fourth.service.stop();

    // One the box no longer holds was sent.
    held.box = '';
    store.conversations.addMessage({ ...typed, id: 'm-gone', text: 'went through', opId: 'op-e', pastedAt: NOW, launch: 'launch-1' });

    const third = make();

    stream(third);
    await settled(() => expect(store.conversations.message('m-gone')?.delivery).toBe('sent'));
    third.service.stop();
  });

  it('settles messages a stopped server left pasted together as the one text they were typed as', async () => {
    const { store, make, held, logs, scopes, view, activity } = setupSend();
    const typed = { sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed' as const, transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open' as const, error: null, pastedAt: NOW, launch: 'launch-1' };

    store.conversations.addMessage({ ...typed, id: 'm-first', text: 'first half', opId: 'op-a' });
    store.conversations.addMessage({ ...typed, id: 'm-second', text: 'second half', opId: 'op-b' });
    // The box wraps the joined text, so it holds exactly what was typed.
    held.box = 'first half second half';

    const { service, pageEvents } = make();

    pageEvents.open(pageOn(scopes, view.view, 2), () => undefined);
    await settled(() => expect([store.conversations.message('m-first'), store.conversations.message('m-second')]).toEqual([null, null]));
    service.stop();
    expect(held.writes).toEqual(['\u0015']);
    expect(held.box).toBe('');
    expect(logs).toContain('session s2: messages m-first, m-second were being sent when the previous server stopped; checking the transcript and the screen for the messages');
    expect(logs.filter((line) => line.includes('not-sent: Claude Code did not take the message, so Volant Code cleared the message'))).toHaveLength(2);
  });

  it("settles another harness's messages a stopped server left open one by one, whatever their paste time", async () => {
    const resolved: string[][] = [];
    const adapter = {
      poll: async () => undefined,
      readEnded: () => undefined,
      send: () => undefined,
      resolve: (message: ConversationMessage, text: string, done: (outcome: InputOutcome) => void) => {
        resolved.push([message.id, text]);
        done(message.id === 'm-first' ? { delivery: 'sent' } : { delivery: 'not-sent', error: 'Not in its history.' });
      },
      commands: () => [],
      cannotSend: () => null,
      close: () => undefined,
    } as unknown as ConversationAdapter;
    const { store, make, scopes, view } = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });
    const typed = { sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed' as const, transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open' as const, error: null, pastedAt: NOW, launch: 'launch-1' };

    store.sessions.updateSession('s2', { harness: 'codex', harnessRecord: threadRecord(null) });
    store.conversations.addMessage({ ...typed, id: 'm-first', text: 'first', opId: 'op-a' });
    store.conversations.addMessage({ ...typed, id: 'm-second', text: 'second', opId: 'op-b' });

    const { service, pageEvents } = make();

    pageEvents.open(pageOn(scopes, view.view, 2), () => undefined);
    await settled(() => expect(store.conversations.message('m-second')).toBeNull());
    service.stop();
    expect(resolved).toEqual([['m-first', 'first'], ['m-second', 'second']]);
    expect(store.conversations.message('m-first')?.delivery).toBe('sent');
  });

  it("settles a message's delivery from its harness's evidence once, whether the agent's acceptance comes before or after the send's outcome", async () => {
    const outcomes: Array<(outcome: DeliveryOutcome) => void> = [];
    let delivery: ConversationPorts['delivery'] = () => {
      throw new Error('no delivery port yet');
    };
    const adapter = {
      poll: async () => undefined,
      readEnded: () => undefined,
      send: (_session: StoredSession, _message: ConversationMessage, _text: string, done: (outcome: DeliveryOutcome) => void) => void outcomes.push(done),
      commands: () => [],
      cannotSend: () => null,
      close: () => undefined,
    } as unknown as ConversationAdapter;
    const { service, store, open, body } = setupSend(new FakeHeld(), { adapters: (_changed, _sink, _log, port) => ((delivery = port), new Map([['codex', adapter]])) });

    store.sessions.updateSession('s2', { harness: 'codex', harnessRecord: threadRecord(null) });
    const mine = open(2);
    const shown = (id: string) => mine.frames.filter((frame) => frame.type === 'message' && (frame.message as { id: string }).id === id).map((frame) => (frame.message as { delivery: string }).delivery);
    const sent = async (opId: string, text: string): Promise<string> => {
      await sendVia(service, body(mine.key, { opId, text }));
      await settled(() => expect(outcomes).toHaveLength(opId === 'op-a' ? 1 : 2));
      return store.conversations.messageByOpId('s2', opId)!.id;
    };

    // Acceptance first: sent at once, and the send's outcome after it changes nothing.
    const first = await sent('op-a', 'First');
    const before = shown(first).length;

    delivery('s2', [first], { kind: 'accepted' });
    expect(store.conversations.message(first)).toMatchObject({ delivery: 'sent', error: null });
    expect(shown(first).slice(before)).toEqual(['sent']);
    outcomes[0]!({ delivery: 'uncertain', error: 'The agent did not confirm the message.' });
    expect(store.conversations.message(first)).toMatchObject({ delivery: 'sent', error: null });
    expect(shown(first).slice(before)).toEqual(['sent']);
    // A report naming another session, or saying again what is stored, changes nothing.
    delivery('s1', [first], { kind: 'unconfirmed', error: 'Not seen.' });
    delivery('s2', [first], { kind: 'accepted' });
    expect(shown(first).slice(before)).toEqual(['sent']);

    // The send's outcome first: uncertain, which the agent's acceptance then settles as sent.
    const second = await sent('op-b', 'Second');
    const earlier = shown(second).length;

    outcomes[1]!({ delivery: 'uncertain', error: 'The agent did not confirm the message.' });
    expect(store.conversations.message(second)).toMatchObject({ delivery: 'uncertain' });
    delivery('s2', [second], { kind: 'accepted' });
    expect(store.conversations.message(second)).toMatchObject({ delivery: 'sent', error: null });
    expect(shown(second).slice(earlier)).toEqual(['uncertain', 'sent']);

    // Their transcript line, which both share, confirms them together in order; the same report again moves and tells nothing.
    const line = { kind: 'transcript', at: NOW + 9, transcriptUuid: 'turn-1' } as const;
    const ord = (id: string) => store.conversations.conversation('s2', null, 10).items.find((one) => one.id === id)!.ord;

    delivery('s2', [first, second], line);
    expect([store.conversations.message(first), store.conversations.message(second)]).toMatchObject([{ transcriptUuid: 'turn-1', provisional: false }, { transcriptUuid: 'turn-1', provisional: false }]);
    expect(ord(first)).toBeLessThan(ord(second));
    const frames = mine.frames.length;
    const order = [ord(first), ord(second)];

    delivery('s2', [first], line);
    expect([ord(first), ord(second)]).toEqual(order);
    expect(mine.frames).toHaveLength(frames);
    service.stop();
  });

  it("keeps the transcript's confirmation of a message a stopped server left open when its harness's recovery then finds no proof", async () => {
    let delivery: ConversationPorts['delivery'] = () => {
      throw new Error('no delivery port yet');
    };
    const adapter = {
      poll: async () => undefined,
      readEnded: () => undefined,
      send: () => undefined,
      resolve: (message: ConversationMessage, _text: string, done: (outcome: DeliveryOutcome) => void) => {
        // Its history shows the message while the recovery runs, which still ends without proof of its own.
        delivery(message.sessionId, [message.id], { kind: 'transcript', at: NOW + 5, transcriptUuid: 'turn-1' });
        done({ delivery: 'uncertain', error: 'Not in its history.' });
      },
      commands: () => [],
      cannotSend: () => null,
      close: () => undefined,
    } as unknown as ConversationAdapter;
    const { store, make, scopes, view } = setupSend(new FakeHeld(), { adapters: (_changed, _sink, _log, port) => ((delivery = port), new Map([['codex', adapter]])) });

    store.sessions.updateSession('s2', { harness: 'codex', harnessRecord: threadRecord(null) });
    store.conversations.addMessage({ id: 'm-left', sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed', text: 'left', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'op-left', pastedAt: NOW, launch: 'launch-1' });

    const { service, pageEvents } = make();

    pageEvents.open(pageOn(scopes, view.view, 2), () => undefined);
    await settled(() => expect(store.conversations.message('m-left')).toMatchObject({ delivery: 'sent', error: null, transcriptUuid: 'turn-1', provisional: false, at: NOW + 5 }));
    service.stop();
  });

  it('says why a session takes no message from the page, as send refuses it, and nothing for one that takes one', async () => {
    const { service, store, open, body } = setupSend();
    const mine = open(2);

    expect(service.refusesMessages(store.sessions.session('s2')!)).toBeNull();
    // A session its harness does not hold takes no message.
    store.sessions.updateSession('s2', { harnessRecord: null });
    const why = service.refusesMessages(store.sessions.session('s2')!);

    expect(why).not.toBeNull();
    expect(await sendVia(service, body(mine.key))).toEqual({ status: 409, body: { error: why } });
  });
});
