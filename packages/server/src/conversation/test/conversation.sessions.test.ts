import { backgroundDetail } from '@volant/domain/list/group';
import { describe, expect, it } from 'vitest';
import { NOW } from '../../test/viewFixtures.js';
import { FakeHeld, useTempDir, setupSend, settled, pageOn } from './conversationFixtures.js';
import { ChildResults } from '../childResults.js';
import { answerVia, permissionAnswerVia, scopedBy, sendVia } from './sessionRouteCalls.js';
import { PermissionAnswers } from '../permissions.js';
import type { ConversationAdapter } from '@volant/domain/contract/conversation';
import type { PermissionRequest } from '@volant/domain/contract/permission';
import type { NativeRequest, SessionView } from '@volant/shared/routes/sessionRoutes';
import { settleDelivery } from '../conversationLog.js';
import type { MessageSender } from '@volant/domain/conversation/conversation';
import { promptUnsentText } from '@volant/domain/transitions/approval';
import { Rig } from '../../flow/test/flowRig.js';

useTempDir();

const ASK = 'One decision:\n\n1. **Port.** Which port? {#port-choice}\n   - A) 8765 (recommended)\n   - B) 8799';
const FROM = '[from Claude session s3 · Other work]\nPlease review the diff.';

describe('a message from another session', { timeout: 20_000 }, () => {
  it('goes as the operator\'s does, its text starting with the line naming its sender, keeps its sender and answers no question', async () => {
    const { service, store, held } = setupSend();

    expect(service.sessionMessage('s3', 's2', FROM)).toEqual({ queued: true, id: 'm-2' });
    // Its operation ID takes the first ID, and its message the next.
    await settled(() => expect(store.conversations.message('m-2')).toMatchObject({ fromSession: 's3', text: FROM, delivery: 'sent', answers: [] }));
    expect(held.writes[0]).toBe(`\u001b[200~${FROM}\u001b[201~`);
    expect(service.sessionMessage('s3', 's9', FROM)).toEqual({ refused: 'Unknown session s9.' });
  });

  it('is not queued for a session that runs background work alone, which takes it at once', () => {
    const { service, store } = setupSend();

    store.sessions.updateSession('s2', { state: 'running', stateDetail: backgroundDetail({ agents: 0, shells: 1, other: 0 }) });
    expect(service.sessionMessage('s3', 's2', FROM)).toMatchObject({ queued: false });
  });

  it("arrives while a question stays open for the operator to answer", async () => {
    const { service, store, open, body } = setupSend();
    const { key } = open(2);

    store.conversations.addReply({ id: 'q1', sessionId: 's2', workItemId: 2, at: NOW, kind: 'reply', answers: null, opening: ASK, source: 'transcript', withdrawn: false, transcriptUuid: 'q1' });
    service.sessionMessage('s3', 's2', FROM);
    await settled(() => expect(store.conversations.message('m-2')).toMatchObject({ fromSession: 's3', delivery: 'sent', answers: [] }));

    await sendVia(service, body(key, { text: 'B' }));
    await settled(() => expect(store.conversations.message('m-3')).toMatchObject({ delivery: 'sent', answers: [expect.objectContaining({ replyId: 'q1', letters: ['B'] })] }));
  });

  it("reaches a child session, which is never its work item's current session", async () => {
    const { service, store } = setupSend();

    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 'c1', kind: 'child', parentId: 's2', startedAt: NOW + 1, currentAt: undefined as never, currents: undefined as never });
    expect(store.sessions.sessionsFor(2).at(-1)?.id).toBe('s2');
    service.sessionMessage('s2', 'c1', '[from parent Claude session s2]\nReview it.');
    await settled(() => expect(store.conversations.message('m-2')).toMatchObject({ sessionId: 'c1', fromSession: 's2', delivery: 'sent' }));
  });

  it("names each message's sender as the page shows it, a child by the name its parent gave it, with the sender's work item", async () => {
    const { service, store, open } = setupSend();
    const { frames } = open(2);

    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 'c1', kind: 'child', parentId: 's2', name: 'Finder', startedAt: NOW + 1, currentAt: undefined as never, currents: undefined as never });
    service.sessionMessage('c1', 's2', '[from child Claude session c1] finished:\nDone.');
    service.sessionMessage('s3', 's2', FROM);
    const s3 = store.sessions.session('s3')!;
    await settled(() =>
      expect(frames.filter((frame) => frame.type === 'message').map((frame) => (frame as unknown as { message: { sender?: unknown } }).message.sender)).toEqual(
        expect.arrayContaining([{ name: 'Finder', workItemId: 2 }, { name: expect.stringMatching(new RegExp(` ${s3.shortId ?? s3.id}$`)), workItemId: s3.workItemId }]),
      ),
    );
  });

  it("fails its child's result when it never reaches the child, and has the results checked as the child's conversation changes", async () => {
    const lost: Array<[string, string]> = [];
    let checks = 0;
    const held = new FakeHeld();
    const { service, store } = setupSend(held, { results: { check: () => void checks++, announced: () => {}, lost: (message, error) => void lost.push([message.id, error]) } });

    held.refuse = 'Session ended.';
    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 'c1', kind: 'child', parentId: 's2', startedAt: NOW + 1, currentAt: undefined as never, currents: undefined as never });
    service.sessionMessage('s2', 'c1', '[from parent Claude session s2]\nReview it.');
    await settled(() => expect(lost).toEqual([['m-2', 'Session ended.']]));
    expect(store.conversations.message('m-2')).toBeNull();
    expect(checks).toBeGreaterThan(0);
  });

  it("notes a result that never reached its parent, and lets the work item settle only once its message is gone", async () => {
    const held = new FakeHeld();
    const settles: boolean[] = [];
    const notes: Array<[string, string]> = [];
    let service: ReturnType<typeof setupSend>['service'] | null = null;
    let results: ChildResults | null = null;
    const made = setupSend(held, {
      results: {
        check: () => results?.check(),
        announced: () => {},
        lost: (message, error) => results?.lost(message, error),
      },
    });
    const { store } = made;

    service = made.service;
    results = new ChildResults({
      results: store.results,
      sessions: store.sessions,
      work: store.work,
      conversations: store.conversations,
      harnessLabel: (harness) => harness,
      restarting: () => null,
      message: (from, to, text) => service!.sessionMessage(from, to, text),
      note: (sessionId, text) => void notes.push([sessionId, text]),
      folder: 'C:/results',
      writeFile: () => {},
      now: () => held.clock,
      later: () => {},
      // What settlement reads when it is asked: whether a result still holds the parent's work item.
      settle: () => void settles.push(store.results.pending('s2')),
      log: () => {},
    });
    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 'c1', kind: 'child', parentId: 's2', startedAt: NOW + 1, currentAt: undefined as never, currents: undefined as never });
    const open = store.results.openFor('c1', 's2', 0, NOW);

    store.results.freeze(open.id, 'done', 'Done.', null, NOW);
    held.refuse = 'Session ended.';
    results.check();
    await settled(() => expect(settles).toEqual([false]));
    expect(notes).toEqual([['s2', 'The claude session c1 finished; its result did not reach the claude session. Session ended.']]);
  });
});

describe("Approve's prompt, which the flow stores as the operator's next message", { timeout: 20_000 }, () => {
  type Unsent = { workItemId: number; sessionId: string; messageId: string; delivery: string; error: string };
  const approved = (store: ReturnType<typeof setupSend>['store'], patch: { id?: string; text?: string; pastedAt?: number | null } = {}) => {
    const id = patch.id ?? 'm-approve-2-1';

    store.conversations.addMessage({ id, sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed', text: patch.text ?? '/review-pr pr:123 publish', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: `approve-${id}`, pastedAt: patch.pastedAt ?? null, launch: 'launch-1', answers: [] });
    return id;
  };

  it('goes as a reply typed in the composer does, as the operator\'s, a slash command as one, and is typed once', async () => {
    const unsent: Unsent[] = [];
    const { service, store, held } = setupSend(undefined, { promptUnsent: (event) => void unsent.push(event) });
    const id = approved(store);

    service.dispatch(id);
    await settled(() => expect(store.conversations.message(id)).toMatchObject({ sessionId: 's2', text: '/review-pr pr:123 publish', origin: 'typed', delivery: 'sent', answers: [] }));
    expect(store.conversations.message(id)?.fromSession ?? null).toBeNull();
    expect(store.conversations.message(id)?.sender ?? null).toBeNull();
    expect(held.writes[0]).toBe('\u001b[200~/review-pr pr:123 publish\u001b[201~');
    const typed = held.writes.length;

    // A message no longer open is never typed again.
    service.dispatch(id);
    service.dispatch('m-gone');
    await new Promise((resolve) => setImmediate(resolve));
    expect(held.writes).toHaveLength(typed);
    expect(unsent).toEqual([]);
  });

  it('tells the flow, with why, when the session refuses it at once or later, or its resume fails, deleting it', async () => {
    const unsent: Unsent[] = [];
    const held = new FakeHeld();
    const { service, store } = setupSend(held, { promptUnsent: (event) => void unsent.push(event), resume: async () => 'Codex is signed out.' });

    store.sessions.updateSession('s2', { harness: 'retired' });
    service.dispatch(approved(store, { id: 'm-approve-2-1' }));
    expect(unsent).toEqual([{ workItemId: 2, sessionId: 's2', messageId: 'm-approve-2-1', delivery: 'not-sent', error: 'Volant Code has no harness retired, so you cannot send messages to the session from this page.' }]);
    expect(store.conversations.message('m-approve-2-1')).toBeNull();

    // Its input cannot type, which Approve asks before it stores the prompt.
    store.sessions.updateSession('s2', { harness: 'claude' });
    held.cannotType_ = 'The terminal host is not connected.';
    expect(service.refusesTyped(store.sessions.session('s2')!)).toBe('The terminal host is not connected.');
    service.dispatch(approved(store, { id: 'm-approve-2-0' }));
    expect(unsent.at(-1)).toMatchObject({ messageId: 'm-approve-2-0', delivery: 'not-sent', error: 'The terminal host is not connected.' });
    held.cannotType_ = null;

    held.refuse = 'Session ended.';
    service.dispatch(approved(store, { id: 'm-approve-2-2' }));
    await settled(() => expect(unsent.at(-1)).toEqual({ workItemId: 2, sessionId: 's2', messageId: 'm-approve-2-2', delivery: 'not-sent', error: 'Session ended.' }));
    expect(store.conversations.message('m-approve-2-2')).toBeNull();

    held.refuse = null;
    store.sessions.updateSession('s2', { state: 'ended', released: true });
    service.dispatch(approved(store, { id: 'm-approve-2-3' }));
    await settled(() => expect(unsent.at(-1)).toEqual({ workItemId: 2, sessionId: 's2', messageId: 'm-approve-2-3', delivery: 'not-sent', error: 'Codex is signed out.' }));
  });

  it('tells the flow when a sent prompt goes unconfirmed, and nothing for another message', () => {
    const unsent: Unsent[] = [];
    const { service, store } = setupSend(undefined, { promptUnsent: (event) => void unsent.push(event) });
    const id = approved(store);

    store.conversations.addMessage({ id: 'm-other', sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed', text: 'hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'sent', error: null, opId: 'op-1', pastedAt: NOW, launch: 'launch-1', answers: [] });
    store.conversations.updateMessage(id, { delivery: 'sent' });
    service.delivery('s2', [id, 'm-other'], { kind: 'unconfirmed', error: 'No transcript line showed it.' });
    expect(unsent).toEqual([{ workItemId: 2, sessionId: 's2', messageId: id, delivery: 'unconfirmed', error: 'No transcript line showed it.' }]);
  });

  it('records a prompt the session never confirmed after its turn took it, in History and on the work item, releasing Approve for it', async () => {
    let rig: Rig | null = null;
    const held = new FakeHeld();
    const { service, store } = setupSend(held, { promptUnsent: (event) => void rig!.send({ type: 'prompt-unsent', ...event }) });
    const h = (rig = new Rig({ store }));

    h.now = NOW + 10_000;
    store.sessions.updateSession('s2', { state: 'idle', stateAt: NOW, turnAt: NOW });
    store.work.updateWorkItem(2, { status: 'in-review', error: null });
    store.work.setApproval({ workItemId: 2, prompt: '/publish', caption: null, summary: 'Ready.', draft: null, state: 'none', approved: false, sessionId: 's2', sending: null });

    const action = h.act({ type: 'approve', workItemId: 2 }).find((one) => one.type === 'send-prompt');
    const id = action!.messageId;

    service.dispatch(id);
    await settled(() => expect(store.conversations.message(id)).toMatchObject({ delivery: 'sent', provisional: true }));

    // Its turn starts; the transcript never shows the prompt.
    h.now += 1000;
    h.act({ type: 'state-observed', sessionId: 's2', state: 'running', detail: null });
    expect(store.work.approval(2)).toMatchObject({ state: 'none', sending: id });
    service.delivery('s2', [id], { kind: 'unconfirmed', error: 'No transcript line showed it.' });

    expect(store.ticketHistory(store.work.workItem(2)!.ticketId)!.events.at(-1)).toMatchObject({ type: 'prompt-unsent', fact: { type: 'prompt-unsent', delivery: 'unconfirmed', error: 'No transcript line showed it.' } });
    expect(store.work.workItem(2)).toMatchObject({ status: 'running', error: promptUnsentText('unconfirmed', 'No transcript line showed it.') });
    expect(store.work.approval(2)).toMatchObject({ state: 'pending', sending: null, approved: false });

    // The turn's end returns the work item to its review with Approve offered again and why.
    h.now += 1000;
    h.act({ type: 'state-observed', sessionId: 's2', state: 'idle', detail: null });
    expect(store.work.workItem(2)).toMatchObject({ status: 'in-review', error: promptUnsentText('unconfirmed', 'No transcript line showed it.') });
    expect(store.work.approval(2)).toMatchObject({ sending: null });
  });

  it('records a prompt found unconfirmed after the turn that took it ended, on the work item, and offers Approve again', async () => {
    let rig: Rig | null = null;
    const held = new FakeHeld();
    const { service, store } = setupSend(held, { promptUnsent: (event) => void rig!.send({ type: 'prompt-unsent', ...event }) });
    const h = (rig = new Rig({ store }));

    h.now = NOW + 10_000;
    store.sessions.updateSession('s2', { state: 'idle', stateAt: NOW, turnAt: NOW });
    store.work.updateWorkItem(2, { status: 'in-review', error: null });
    store.work.setApproval({ workItemId: 2, prompt: '/publish', caption: null, summary: 'Ready.', draft: null, state: 'none', approved: false, sessionId: 's2', sending: null });

    const id = h.act({ type: 'approve', workItemId: 2 }).find((one) => one.type === 'send-prompt')!.messageId;

    service.dispatch(id);
    await settled(() => expect(store.conversations.message(id)).toMatchObject({ delivery: 'sent', provisional: true }));
    h.now += 1000;
    h.act({ type: 'state-observed', sessionId: 's2', state: 'running', detail: null });
    h.now += 1000;
    h.act({ type: 'state-observed', sessionId: 's2', state: 'idle', detail: null });
    expect(store.work.workItem(2)).toMatchObject({ status: 'blocked' });
    expect(store.work.approval(2)).toMatchObject({ sending: id });

    service.delivery('s2', [id], { kind: 'unconfirmed', error: 'No transcript line showed it.' });
    expect(store.work.workItem(2)).toMatchObject({ status: 'in-review', error: promptUnsentText('unconfirmed', 'No transcript line showed it.') });
    expect(store.work.approval(2)).toMatchObject({ sending: null });
  });

  it('is settled not sent at once when a stopped server never pasted it, and a pasted one waits for a window as other messages do', async () => {
    const unsent: Unsent[] = [];
    const { store, make } = setupSend(undefined, { promptUnsent: (event) => void unsent.push(event) });

    approved(store, { id: 'm-approve-2-1' });
    approved(store, { id: 'm-approve-2-2', pastedAt: NOW });

    const { service } = make();

    service.start();
    expect(unsent).toEqual([{ workItemId: 2, sessionId: 's2', messageId: 'm-approve-2-1', delivery: 'not-sent', error: 'The server restarted before typing the prompt.' }]);
    expect(store.conversations.message('m-approve-2-1')).toBeNull();
    expect(store.conversations.message('m-approve-2-2')?.delivery).toBe('open');
    await service.stop();
  });
});

describe("a page's reply in a child session", { timeout: 20_000 }, () => {
  it('goes to the child, which the page shows beside its parent, and leaves the parent current', async () => {
    const calls: string[] = [];
    const context = setupSend(undefined, { pick: (workItemId, sessionId) => (calls.push(`pick ${workItemId} ${sessionId}`), null) });
    const { service, store, scopes, open } = context;

    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 'c1', kind: 'child', parentId: 's2', startedAt: NOW + 1, currentAt: undefined as never, currents: undefined as never });
    const { key } = open(2);

    expect(scopes.select(key, 2, 'c1')).toBe(true);
    const sent = await sendVia(service, { pageKey: key, scopeGen: scopes.scope(key)!.scopeGen, opId: 'r-1', sessionId: 'c1', launch: 'launch-1', text: 'Look at the tests too.' });

    expect(sent).toMatchObject({ status: 200, body: { message: { sessionId: 'c1', text: 'Look at the tests too.' } } });
    await settled(() => expect(store.conversations.messageByOpId('c1', 'r-1')?.delivery).toBe('sent'));
    expect(store.sessions.sessionsFor(2).at(-1)?.id).toBe('s2');
  });
});

describe("a child's prompts in its work item's current conversation", { timeout: 20_000 }, () => {
  const CARD: PermissionRequest = { id: 'launch-c:1', tool: 'Bash', summary: 'npm test', detail: null, asker: { kind: 'main' }, why: null, since: NOW, expires: null, decisions: [{ id: 'once', kind: 'allow-once', label: 'Allow once' }], more: false, notNow: null };
  const FORM: NativeRequest = { shape: 'request', id: 'form-1', title: 'Claude asks you', kind: 'question', questions: [{ id: 'q', question: 'Which port?', options: ['8765'] }], decisions: [] };

  /** Work item 2 with child `c1` of its current session s2, whose harness has the prompts `asks` holds until each is answered, and a page on s2. */
  function asking() {
    const context = setupSend();
    const { service, store, scopes, open, pageEvents } = context;
    const asks = { cards: [] as PermissionRequest[], forms: [] as NativeRequest[] };
    const answered: unknown[] = [];

    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 'c1', kind: 'child', parentId: 's2', name: 'Finder', launchId: 'launch-c', state: 'running', harnessRecord: { version: 2, data: { codeMode: false, mode: 'structured' } }, startedAt: NOW + 1, currentAt: undefined as never, currents: undefined as never });
    const adapter = service.adapter(store.sessions.session('c1')!)! as ConversationAdapter & { -readonly [K in 'permissions' | 'requests' | 'answer']: ConversationAdapter[K] };

    adapter.permissions = {
      open: (session) => (session.id === 'c1' ? asks.cards : []),
      blocker: (session) => (session.id === 'c1' && asks.cards[0] !== undefined ? { requestId: asks.cards[0].id } : null),
      answer: async (session, id, answer, from) => {
        answered.push([session.id, id, answer.decision, from]);
        asks.cards = asks.cards.filter((one) => one.id !== id);
      },
    };
    adapter.requests = (session) => (session.id === 'c1' ? asks.forms : []);
    adapter.answer = async (session, id, answer) => {
      answered.push([session.id, id, answer]);
      asks.forms = asks.forms.filter((one) => one.id !== id);
    };

    const { key, frames } = open(2);
    const answers = scopedBy(
      new PermissionAnswers({ session: (id) => store.sessions.session(id), adapter: (session) => service.adapter(session), input: context.held, device: () => 'Phone', changed: () => service.sessionsChanged(), log: () => {} }),
      scopes,
    );

    return {
      ...context,
      key,
      asks,
      answered,
      answers,
      wait: (state: 'waiting' | 'running') => (store.sessions.updateSession('c1', { state }), service.sessionsChanged()),
      shown: (page = key) => (pageEvents.hello(page) as unknown as { sessions: SessionView[] }).sessions[0]!,
      /** The view the page was last sent. */
      sent: () => frames.filter((frame) => frame.type === 'session').at(-1)?.['session'] as SessionView | undefined,
    };
  }

  it('has each prompt of the child, by its name, while it is open, as the child\'s own conversation has', () => {
    const t = asking();

    expect(t.shown()).not.toHaveProperty('waitingSessions');
    t.asks.cards = [CARD];
    t.wait('waiting');
    expect(t.sent()?.waitingSessions).toEqual([{ id: 'c1', name: 'Finder', launch: 'launch-c', permissions: [CARD], requests: [] }]);
    // The session shown has none of its own, so its messages and mode are not held back by them.
    expect(t.sent()).not.toHaveProperty('permissions');

    const child = t.open(2).key;

    t.scopes.select(child, 2, 'c1');
    expect(t.shown(child)).toMatchObject({ id: 'c1', permissions: [CARD] });
    expect(t.shown(child)).not.toHaveProperty('waitingSessions');
    t.asks.cards = [];
    t.wait('running');
    expect(t.sent()).not.toHaveProperty('waitingSessions');
  });

  it('takes the answer to a permission card and to a question form from the current conversation, and clears each', async () => {
    const t = asking();
    const ports = { operations: t.store.operations, actor: () => 'phone', now: () => NOW };

    t.asks.cards = [CARD];
    t.asks.forms = [FORM];
    t.wait('waiting');
    expect(t.sent()?.waitingSessions).toEqual([expect.objectContaining({ permissions: [CARD], requests: [FORM] })]);

    const { scopeGen } = t.scopes.scope(t.key)!;
    const card = { pageKey: t.key, scopeGen, opId: 'op-c', sessionId: 'c1', launch: 'launch-c', requestId: CARD.id, decision: 'once' };

    expect(await permissionAnswerVia(t.answers, ports, { ...card, opId: 'op-old', launch: 'launch-1' })).toMatchObject({ status: 409 });
    expect(await permissionAnswerVia(t.answers, ports, card)).toEqual({ status: 200, body: { answered: true } });
    expect(t.sent()?.waitingSessions).toEqual([expect.objectContaining({ permissions: [], requests: [FORM] })]);
    expect(await answerVia(t.service, { pageKey: t.key, scopeGen, sessionId: 'c1', requestId: FORM.id, answer: { q: '8765' } })).toEqual({ status: 200, body: { answered: true } });
    expect(t.answered).toEqual([['c1', CARD.id, 'once', 'Phone'], ['c1', FORM.id, { q: '8765' }]]);
  });

  it('still sends a message to the current session while the child waits', async () => {
    const t = asking();

    t.asks.cards = [CARD];
    t.wait('waiting');
    await sendVia(t.service, t.body(t.key, { scopeGen: t.scopes.scope(t.key)!.scopeGen }));
    await settled(() => expect(t.store.conversations.messageByOpId('s2', 'op-1')?.delivery).toBe('sent'));
  });

  it('names an earlier task session that waits with no prompt to answer here, and nothing once the work item is done', () => {
    const t = asking();
    const current = t.store.sessions.session('s2')!;

    t.store.sessions.insertSession({ ...current, id: 'e1', nativeSessionId: 'n-e1', shortId: 'n-e1', title: 'First try', state: 'waiting', startedAt: current.startedAt - 1_000, currentAt: current.startedAt - 1_000 });
    t.service.sessionsChanged();
    expect(t.sent()?.waitingSessions).toEqual([{ id: 'e1', name: 'First try', launch: 'launch-1', permissions: [], requests: [] }]);
    t.store.work.updateWorkItem(2, { status: 'done', doneAt: NOW, doneReason: 'operator' });
    expect(t.shown()).not.toHaveProperty('waitingSessions');
  });
});

describe("a message from a paired environment's session or from Volant Code", { timeout: 20_000 }, () => {
  const PEER: MessageSender = { peer: { environment: 'env-laptop', session: 's-9', label: 'Codex s-9 on laptop' } };
  const TEXT = '[from Codex session s-9 on laptop · Port the importer]\nRun the Linux tests.';

  it("is stored with its sender, labeled by it, typed as a session's message and never counted as the operator's", async () => {
    const added: string[] = [];
    const { service, store, open } = setupSend(undefined, { messageAdded: (_workItemId, _sessionId, text) => void added.push(text) });
    const { frames } = open(2);

    expect(service.sessionMessage(PEER, 's2', TEXT)).toEqual({ queued: true, id: 'm-2' });
    expect(service.sessionMessage({ server: true }, 's2', '[from Volant Code]\nYour message was sent.')).toMatchObject({ queued: true });
    await settled(() => expect(store.conversations.message('m-2')).toMatchObject({ sender: PEER, text: TEXT, delivery: 'sent', answers: [] }));
    expect(store.conversations.message('m-2')).not.toHaveProperty('fromSession');
    await settled(() =>
      expect(frames.filter((frame) => frame.type === 'message').map((frame) => (frame as unknown as { message: { sender?: { name: string } } }).message.sender)).toEqual(
        expect.arrayContaining([{ name: 'Codex s-9 on laptop' }, { name: 'Volant Code' }]),
      ),
    );
    expect(added).toEqual([]);
  });

  it('is noted in the conversation and goes back to no composer when it does not reach the session', async () => {
    const held = new FakeHeld();
    const { service, store, open } = setupSend(held);
    const { frames } = open(2);

    held.refuse = 'Session ended.';
    service.sessionMessage(PEER, 's2', TEXT);
    await settled(() => expect(store.conversations.message('m-2')).toBeNull());
    await settled(() => expect(store.conversations.conversation('s2', null, 50).items.some((item) => item.type === 'reply' && item.kind === 'note' && item.opening === 'The message from the Codex s-9 on laptop did not reach this session: Session ended.')).toBe(true));
    expect(frames.filter((frame) => frame.type === 'message' && frame['giveBack'] === true)).toEqual([]);
  });

  it("keeps Volant Code's outcome in the note when that message does not reach the session after it was taken", async () => {
    const held = new FakeHeld();
    const { service, store } = setupSend(held);

    held.refuse = 'Session ended.';
    expect(service.sessionMessage({ server: true }, 's2', '[from Volant Code]\nThe operator did not allow your message to laptop:s-51.')).toMatchObject({ id: 'm-2' });
    await settled(() => expect(store.conversations.message('m-2')).toBeNull());
    await settled(() =>
      expect(store.conversations.conversation('s2', null, 50).items.some((item) => item.type === 'reply' && item.kind === 'note' && item.opening === 'The operator did not allow your message to laptop:s-51. Volant Code could not tell the session: Session ended.')).toBe(true),
    );
  });

  it('is not given back to a composer when a restarted server settles it unsent, as the operator\'s is, nor is Volant Code\'s outcome of an Allow', async () => {
    const { store, make, scopes, view } = setupSend();
    const typed = { sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed' as const, transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open' as const, error: null, pastedAt: null, launch: 'launch-1' };

    store.conversations.addMessage({ ...typed, id: 'm-peer', text: TEXT, opId: 'op-p', sender: PEER });
    store.conversations.addMessage({ ...typed, id: 'm-told', text: '[from Volant Code]\nYour message to laptop:s-51 was sent.', opId: 'op-t', sender: { server: true } });
    store.conversations.addMessage({ ...typed, id: 'm-mine', text: 'never pasted', opId: 'op-m' });

    const next = make();
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    next.pageEvents.open(pageOn(scopes, view.view, 2), (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
    await settled(() => expect([store.conversations.message('m-peer'), store.conversations.message('m-told'), store.conversations.message('m-mine')]).toEqual([null, null, null]));
    next.service.stop();
    expect(frames.filter((frame) => frame.type === 'message' && frame['giveBack'] === true).map((frame) => (frame['message'] as { id: string }).id)).toEqual(['m-mine']);
  });
});

describe("a paired environment's session's message received", () => {
  it('lets the receiving session reply only once its harness took it or its transcript holds it, kept though the message is pruned', () => {
    const { store } = setupSend();
    const peer: MessageSender = { peer: { environment: 'env-laptop', session: 's-9', label: 'Codex s-9 on laptop' } };
    const base = { sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed' as const, text: 'Hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open' as const, error: null, pastedAt: NOW, sender: peer };

    store.conversations.addMessage({ ...base, id: 'm-q', opId: 'op-q' });
    // Queued in the transcript, or counted sent by the server's send: not yet received.
    settleDelivery(store.conversations, 's2', ['m-q'], { kind: 'queued' });
    settleDelivery(store.conversations, 's2', ['m-q'], { kind: 'sent' });
    expect(store.conversations.mayReply('s2', 'env-laptop', 's-9')).toBe(false);
    // The harness took it, though its delivery already reads sent.
    settleDelivery(store.conversations, 's2', ['m-q'], { kind: 'accepted' });
    expect(store.conversations.mayReply('s2', 'env-laptop', 's-9')).toBe(true);
    // Only that session, from only that peer session.
    expect([store.conversations.mayReply('s3', 'env-laptop', 's-9'), store.conversations.mayReply('s2', 'env-laptop', 's-8'), store.conversations.mayReply('s2', 'env-desk', 's-9')]).toEqual([false, false, false]);
    store.conversations.deleteMessage('m-q');
    expect(store.conversations.mayReply('s2', 'env-laptop', 's-9')).toBe(true);

    // A transcript line confirms another; an operator's or a local session's message grants nothing.
    store.conversations.addMessage({ ...base, id: 'm-t', opId: 'op-t', sender: { peer: { ...peer.peer, session: 's-7' } } });
    store.conversations.addMessage({ ...base, id: 'm-o', opId: 'op-o', sender: undefined as never });
    settleDelivery(store.conversations, 's2', ['m-t', 'm-o'], { kind: 'transcript', at: NOW + 1, transcriptUuid: 'u1' });
    expect(store.conversations.mayReply('s2', 'env-laptop', 's-7')).toBe(true);
  });
});