import { describe, expect, it } from 'vitest';
import { NOW } from '../../test/viewFixtures.js';
import { FakeHeld, useTempDir, setupSend, settled } from './conversationFixtures.js';
import { ChildResults } from '../childResults.js';
import { sendVia } from './sessionRouteCalls.js';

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

  it("waits while the session's question card is open, never answering it, while the operator's message goes and answers it; then it goes", async () => {
    const { service, store, open, body } = setupSend();
    const { key, frames } = open(2);

    store.conversations.addReply({ id: 'q1', sessionId: 's2', workItemId: 2, at: NOW, kind: 'reply', answers: null, opening: ASK, source: 'transcript', withdrawn: false, transcriptUuid: 'q1' });
    service.sessionMessage('s3', 's2', FROM);
    await settled(() => expect(frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-2', fromSession: 's3', delivery: 'open', hold: { on: 'question' } } }));

    await sendVia(service, body(key, { text: 'B' }));
    await settled(() => expect(store.conversations.message('m-3')).toMatchObject({ delivery: 'sent', answers: [expect.objectContaining({ replyId: 'q1', letters: ['B'] })] }));
    service.sessionsChanged();
    await settled(() => expect(store.conversations.message('m-2')).toMatchObject({ delivery: 'sent', answers: [] }));
  });

  it("reaches a child session, which is never its work item's current session", async () => {
    const { service, store } = setupSend();

    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 'c1', kind: 'child', parentId: 's2', startedAt: NOW + 1, currentAt: undefined as never, currents: undefined as never });
    expect(store.sessions.sessionsFor(2).at(-1)?.id).toBe('s2');
    service.sessionMessage('s2', 'c1', '[from parent Claude session s2]\nReview it.');
    await settled(() => expect(store.conversations.message('m-2')).toMatchObject({ sessionId: 'c1', fromSession: 's2', delivery: 'sent' }));
  });

  it('labels each message by its sender: a parent, a child and another work item\'s session', async () => {
    const { service, store, open } = setupSend();
    const { frames } = open(2);

    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 'c1', kind: 'child', parentId: 's2', startedAt: NOW + 1, currentAt: undefined as never, currents: undefined as never });
    service.sessionMessage('c1', 's2', '[from child Claude session c1] finished:\nDone.');
    service.sessionMessage('s3', 's2', FROM);
    await settled(() =>
      expect(frames.filter((frame) => frame.type === 'message').map((frame) => (frame as unknown as { message: { fromLabel?: string } }).message.fromLabel)).toEqual(
        expect.arrayContaining([expect.stringMatching(/^From the child \S+ session \S+$/), expect.stringMatching(/^From the \S+ session \S+ · /)]),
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

  it('waits on a question card that opened while it waited for the session\'s input, and goes once the card is answered', async () => {
    const { service, store, held, open } = setupSend();
    const { frames } = open(2);
    const reserve = held.reserve.bind(held);
    let asked = false;

    // The question arrives after the queue let the message go, while it takes the session's input.
    held.reserve = async (sessionId, launch, kind) => {
      if (!asked) {
        asked = true;
        store.conversations.addReply({ id: 'q1', sessionId: 's2', workItemId: 2, at: NOW, kind: 'reply', answers: null, opening: ASK, source: 'transcript', withdrawn: false, transcriptUuid: 'q1' });
      }

      return reserve(sessionId, launch, kind);
    };
    service.sessionMessage('s3', 's2', FROM);
    await settled(() => expect(frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-2', delivery: 'open', hold: { on: 'question' } } }));
    expect(held.writes).toEqual([]);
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
