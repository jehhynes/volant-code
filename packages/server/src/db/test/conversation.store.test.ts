import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { storeOwners } from './owners.js';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { Store } from '../store.js';
import { SCHEMA_VERSION } from '../schema.js';
import type { ConversationReply } from '@volant/domain/conversation/conversation';
import { migrated } from './migrated.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const reply = (id: string, at: number, patch: Partial<ConversationReply> = {}): Omit<ConversationReply, 'ord' | 'seenAt'> => ({
  id, sessionId: 's1', workItemId: 1, at, kind: 'reply', answers: null, opening: id, source: 'transcript', withdrawn: false, transcriptUuid: null, ...patch,
});

/** A reply with no primary response, as the store keeps it. */
const noPrimary = { primaryResponse: null } as const;

describe('conversation store', () => {
  it('keeps the questions a message answered, null for one stored without them, and the dismissed questions until a message tells the session', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const answers = [{ replyId: 'r1', slug: 'port-choice', letters: ['B'], other: '', via: 'card' as const }, { replyId: 'r1', slug: 'keep-route', letters: [], other: '', via: 'card' as const, dismissed: true }];

    store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: 1, at: 10, origin: 'typed', text: '[answers]', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'o', pastedAt: null, answers });
    store.conversations.addMessage({ id: 'm2', sessionId: 's1', workItemId: 1, at: 11, origin: 'typed', text: 'hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'p', pastedAt: null, answers: [] });
    store.conversations.addMessage({ id: 'm3', sessionId: 's1', workItemId: 1, at: 12, origin: 'terminal', text: 'hi', transcriptUuid: 'support', provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });

    expect(store.conversations.message('m1')?.answers).toEqual(answers);
    expect(store.conversations.message('m2')?.answers).toEqual([]);
    expect(store.conversations.message('m3')).not.toHaveProperty('answers');
    expect(Object.fromEntries(store.conversations.conversation('s1', null, 10).items.map((item) => [item.id, item.type === 'message' ? (item.answers ?? null) : undefined]))).toEqual({ m1: answers, m2: [], m3: null });

    store.conversations.addDismissal('s1', 'r1', 'keep-route', 20);
    store.conversations.addDismissal('s1', 'r1', 'keep-route', 30);
    store.conversations.addDismissal('s1', 'r2', 'color', 25);
    store.conversations.addDismissal('s2', 'r9', 'other-session', 26);
    store.conversations.addDismissal('s1', 'r3', 'after-item', 27, 'm2');
    expect(store.conversations.dismissals('s1')).toEqual([{ replyId: 'r1', slug: 'keep-route', at: 20, afterId: null, reportedIn: null }, { replyId: 'r2', slug: 'color', at: 25, afterId: null, reportedIn: null }, { replyId: 'r3', slug: 'after-item', at: 27, afterId: 'm2', reportedIn: null }]);
    store.conversations.reportDismissals('s1', [{ replyId: 'r1', slug: 'keep-route' }], 'm1');
    expect(store.conversations.dismissals('s1').map((one) => one.reportedIn)).toEqual(['m1', null, null]);
    expect(store.conversations.dismissals('s2')).toHaveLength(1);
    // A message that was not sent told nothing.
    store.conversations.unreportDismissals('s1', 'm1');
    expect(store.conversations.dismissals('s1').map((one) => one.reportedIn)).toEqual([null, null, null]);
  });

  it('advances a session\'s conversation revision on each write to its items, dismissals or carried questions, and on no read', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const revisions: string[] = [];
    const step = (write: () => void) => {
      const before = store.conversations.conversationRevision('s1');
      const other = store.conversations.conversationRevision('s2');

      write();
      revisions.push(store.conversations.conversationRevision('s1'));
      expect(store.conversations.conversationRevision('s1')).not.toBe(before);
      expect(store.conversations.conversationRevision('s2')).toBe(other);
    };

    step(() => store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: 1, at: 10, origin: 'typed', text: 'hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'o', pastedAt: null }));
    step(() => store.conversations.updateMessage('m1', { delivery: 'sent' }));
    step(() => store.conversations.placeLast('m1'));
    step(() => store.conversations.addReply(reply('r1', 20)));
    step(() => store.conversations.updateReply('r1', { opening: 'Changed.' }));
    step(() => store.conversations.addDismissal('s1', 'r1', 'port-choice', 30));
    step(() => store.conversations.reportDismissals('s1', [{ replyId: 'r1', slug: 'port-choice' }], 'm1'));
    step(() => store.conversations.unreportDismissals('s1', 'm1'));
    step(() => store.conversations.setQuestionCarry('s1', [{ key: 'reply:r0#old' }]));
    step(() => store.conversations.deleteMessage('m1'));
    expect(new Set(revisions).size).toBe(revisions.length);

    const now = store.conversations.conversationRevision('s1');

    store.conversations.conversation('s1', null, 10);
    store.conversations.dismissals('s1');
    store.conversations.questionCarry('s1');
    expect(store.conversations.conversationRevision('s1')).toBe(now);
  });

  it('hands the items retention deletes to beforePrune, oldest first, and keeps carried questions until replaced', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const pruned: string[][] = [];

    store.conversations.beforePrune = (sessionId, items) => pruned.push([sessionId, ...items.map((item) => item.id)]);

    for (let index = 0; index < CONVERSATION_RETENTION; index++) {
      store.conversations.addReply(reply(`r${index}`, index));
    }

    expect(pruned).toEqual([]);
    store.conversations.addReply(reply('next', 1000));
    store.conversations.addReply(reply('again', 1001));
    expect(pruned).toEqual([['s1', 'r0'], ['s1', 'r1']]);

    // A message not yet written stays, as the server's queue still holds it.
    store.conversations.addMessage({ id: 'm-open', sessionId: 's1', workItemId: 1, at: 0, origin: 'typed', text: 'queued', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'op', pastedAt: null });
    for (let index = 0; index < CONVERSATION_RETENTION; index++) {
      store.conversations.addReply(reply(`later${index}`, 2000 + index));
    }
    expect(store.conversations.message('m-open')?.delivery).toBe('open');

    expect(store.conversations.questionCarry('s1')).toEqual([]);
    store.conversations.setQuestionCarry('s1', [{ key: 'reply:r0#port-choice', state: 'open' }]);
    expect(store.conversations.questionCarry('s1')).toEqual([{ key: 'reply:r0#port-choice', state: 'open' }]);
    expect(store.conversations.questionCarry('s2')).toEqual([]);
    store.conversations.setQuestionCarry('s1', []);
    expect(store.conversations.questionCarry('s1')).toEqual([]);
  });

  it("keeps a reply's primary response, null for one without", () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });

    store.conversations.addReply(reply('r1', 20, { primaryResponse: 'Done.' }));
    store.conversations.addReply(reply('r2', 21));

    expect(store.conversations.reply('r1')).toMatchObject({ primaryResponse: 'Done.' });
    expect(store.conversations.reply('r2')).toMatchObject(noPrimary);
  });

  it('keeps a dictated message\'s voice origin and matches voice messages as typed ones', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });

    store.conversations.addMessage({ id: 'v1', sessionId: 's1', workItemId: 1, at: 10, origin: 'voice', text: 'fix the login flow', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'o', pastedAt: 12 });
    store.conversations.addMessage({ id: 't1', sessionId: 's1', workItemId: 1, at: 12, origin: 'typed', text: 'hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'q', pastedAt: 14 });

    expect(store.conversations.message('v1')).toMatchObject({ origin: 'voice', text: 'fix the login flow' });
    expect(store.conversations.typedAwaitingTranscript('s1').map((message) => message.id)).toEqual(['v1', 't1']);
  });

  it("keeps a session's statuses in the order read, updates one in place and keeps the newest CONVERSATION_RETENTION", () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const state = (id: string, sessionId = 's1', headline = `h-${id}`) => store.conversations.setState({ id, sessionId, workItemId: 1, replyId: `r-${id}`, at: 10, headline });

    expect(store.conversations.latestState('s1')).toBeNull();
    state('a');
    state('b');
    state('other', 's2');
    state('c');
    // A later line of the same reply updates its state and keeps its place.
    state('a', 's1', 'h-a, longer');

    expect(store.conversations.state('a')).toEqual({ id: 'a', sessionId: 's1', workItemId: 1, replyId: 'r-a', at: 10, headline: 'h-a, longer' });
    expect(store.conversations.latestState('s1')?.id).toBe('c');
    expect(store.conversations.workItemState(1)?.id).toBe('c');
    expect(store.conversations.workItemState(2)).toBeNull();
    expect(store.conversations.workItemStates(1).map((kept) => kept.id)).toEqual(['a', 'b', 'other', 'c']);

    // A session that a reply made current keeps the row over a later state of the one it replaced; without a state of its own, the newest shows.
    const currentAt = store.sessions.session('s1')!.currentAt!;

    store.sessions.updateSession('s2', { workItemId: 1, currentAt: currentAt + 1 });
    expect([store.conversations.workItemState(1)?.id, store.conversations.workItemStatesAmong([1, 2]).map((kept) => kept.id)]).toEqual(['other', ['other']]);
    store.sessions.updateSession('s1', { currentAt: currentAt + 2 });
    expect(store.conversations.workItemState(1)?.id).toBe('c');

    // A child session's state is its own: History keeps it, and its work item's State stays its other sessions' newest.
    store.sessions.updateSession('s2', { workItemId: 1 });
    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 'c1', kind: 'child', parentId: 's1', currentAt: undefined as never, currents: undefined as never });
    state('child', 'c1');
    expect([store.conversations.workItemState(1)?.id, store.conversations.workItemStatesAmong([1, 2]).map((kept) => kept.id)]).toEqual(['c', ['c']]);
    expect(store.conversations.workItemStates(1).map((kept) => kept.id)).toEqual(['a', 'b', 'other', 'c', 'child']);

    for (let index = 0; index < CONVERSATION_RETENTION; index++) {
      state(`n${index}`);
    }

    expect(store.conversations.state('c')).toBeNull();
    expect(store.conversations.state('n0')).not.toBeNull();
    expect(store.conversations.state('other')).not.toBeNull();
    expect(store.conversations.workItemStates(1).filter((kept) => kept.sessionId === 's1')).toHaveLength(CONVERSATION_RETENTION);
  });

  it('lists messages and replies in the order they were added, whatever their times, and pages older ones', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });

    store.conversations.addReply(reply('r1', 30));
    store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: 1, at: 10, origin: 'terminal', text: 'hi', transcriptUuid: 'u', provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    store.conversations.addReply(reply('r2', 20, { withdrawn: true }));
    store.conversations.addReply(reply('other', 15, { sessionId: 's2' }));

    expect(store.conversations.conversation('s1', null, 10)).toEqual({
      items: [
        { type: 'reply', ...reply('r1', 30), ...noPrimary, ord: 1, seenAt: null },
        { type: 'message', id: 'm1', sessionId: 's1', workItemId: 1, at: 10, origin: 'terminal', text: 'hi', transcriptUuid: 'u', provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null, launch: null, ord: 2 },
        { type: 'reply', ...reply('r2', 20, { withdrawn: true }), ...noPrimary, ord: 3, seenAt: null },
      ],
      more: false,
    });
    expect(store.conversations.conversation('s1', 'r2', 1)).toMatchObject({ items: [{ id: 'm1' }], more: true });
    expect(store.conversations.conversation('s1', 'm1', 5)).toMatchObject({ items: [{ id: 'r1' }], more: false });
    // A cursor that is gone, or another session's, has nothing before it.
    expect(store.conversations.conversation('s1', 'deleted', 5)).toEqual({ items: [], more: false });
    expect(store.conversations.conversation('s2', 'r2', 5)).toEqual({ items: [], more: false });
    store.conversations.updateReply('r1', { opening: 'Changed.', withdrawn: true });
    expect(store.conversations.reply('r1')).toMatchObject({ opening: 'Changed.', withdrawn: true });
    expect(store.conversations.latestReplies('s1', 1).map((one) => one.id)).toEqual(['r2']);
    expect(store.conversations.latestMessageId('s1')).toBe('m1');
    expect(store.conversations.hasTranscriptEntry('s1', 'u')).toBe(true);
    expect(store.conversations.hasTranscriptEntry('s2', 'u')).toBe(false);
  });

  it('puts items not in the transcript yet after those in it, in the order first seen, and moves each to the end when its line is read', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const message = (id: string, provisional: boolean) => store.conversations.addMessage({ id, sessionId: 's1', workItemId: 1, at: 1, origin: 'terminal', text: id, transcriptUuid: null, provisional, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    const ids = () => store.conversations.conversation('s1', null, 10).items.map((item) => item.id);

    message('m1', false);
    message('sent', true);
    store.conversations.addReply(reply('screen', 2, { source: 'screen' }));
    store.conversations.addReply(reply('r1', 3));
    expect(ids()).toEqual(['m1', 'r1', 'sent', 'screen']);
    expect(store.conversations.provisionalMessages('s1').map((one) => one.id)).toEqual(['sent']);
    expect(store.conversations.latestMessageId('s1')).toBe('m1');

    // Paging crosses from the items not in the transcript to those in it.
    expect(store.conversations.conversation('s1', 'sent', 1)).toMatchObject({ items: [{ id: 'r1' }], more: true });
    expect(store.conversations.conversation('s1', 'screen', 5).items.map((item) => item.id)).toEqual(['m1', 'r1', 'sent']);

    // The reply's line is read first, then the message's.
    store.conversations.updateReply('screen', { source: 'transcript' });
    store.conversations.placeLast('screen');
    store.conversations.updateMessage('sent', { provisional: false, transcriptUuid: 'q1', at: 9 });
    store.conversations.placeLast('sent');
    expect(ids()).toEqual(['m1', 'r1', 'screen', 'sent']);
    expect(store.conversations.message('sent')).toMatchObject({ provisional: false, withdrawn: false, transcriptUuid: 'q1', at: 9 });
    expect(store.conversations.latestMessageId('s1')).toBe('sent');

    store.conversations.updateMessage('m1', { withdrawn: true });
    expect(store.conversations.message('m1')?.withdrawn).toBe(true);
    expect(store.conversations.message('gone')).toBeNull();
  });

  it('counts a withdrawn item as in the transcript, leaves withdrawn items out of a page before its limit, and finds the replies before one', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const ids = (withdrawn = true) => store.conversations.conversation('s1', null, 10, withdrawn).items.map((item) => item.id);

    store.conversations.addReply(reply('r1', 1));
    store.conversations.addMessage({ id: 'gone', sessionId: 's1', workItemId: 1, at: 2, origin: 'terminal', text: 'x', transcriptUuid: null, provisional: true, withdrawn: true, delivery: null, error: null, opId: null, pastedAt: null });
    store.conversations.addReply(reply('screen', 3, { source: 'screen' }));
    store.conversations.addReply(reply('dead', 4, { source: 'screen', withdrawn: true }));
    store.conversations.addReply(reply('r2', 5));
    expect(ids()).toEqual(['r1', 'gone', 'dead', 'r2', 'screen']);
    expect(ids(false)).toEqual(['r1', 'r2', 'screen']);
    expect(store.conversations.conversation('s1', 'screen', 1, false)).toMatchObject({ items: [{ id: 'r2' }], more: true });

    // A screen copy still waiting comes after every transcript reply.
    expect(store.conversations.latestReplies('s1', 10).map((one) => one.id)).toEqual(['screen', 'r2', 'dead', 'r1']);
  });

  it(`keeps a session's newest ${CONVERSATION_RETENTION} items, and deletes a work item's conversation with it`, () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });

    for (let at = 1; at <= CONVERSATION_RETENTION + 2; at++) {
      store.conversations.addReply(reply(`r${at}`, at));
    }

    const kept = store.conversations.conversation('s1', null, CONVERSATION_RETENTION + 10);

    expect(kept.items).toHaveLength(CONVERSATION_RETENTION);
    expect(kept.items[0]).toMatchObject({ id: 'r3' });

    // Items of one time are pruned to the exact count, oldest added first.
    for (let index = 0; index < CONVERSATION_RETENTION + 1; index++) {
      store.conversations.addReply(reply(`same${index}`, 1, { sessionId: 's9' }));
    }

    const same = store.conversations.conversation('s9', null, CONVERSATION_RETENTION + 10).items;

    expect(same).toHaveLength(CONVERSATION_RETENTION);
    expect(same[0]).toMatchObject({ id: 'same1' });
    expect(store.conversations.latestMessageId('s1')).toBeNull();
    store.conversations.setCheckpoint({ sessionId: 's1', transcript: 'a.jsonl', offset: 5, lastUuid: 'u', lastAt: 3 });
    expect(store.conversations.checkpoint('s1')).toEqual({ sessionId: 's1', transcript: 'a.jsonl', offset: 5, lastUuid: 'u', lastAt: 3 });
    store.conversations.setCheckpoint({ sessionId: 's1', transcript: 'b.jsonl', offset: 0, lastUuid: null, lastAt: 3 });
    expect(store.conversations.checkpoint('s1')).toMatchObject({ transcript: 'b.jsonl', offset: 0 });
  });

  it('keeps notes past retention with the entry each follows, and knows which entries of a record it deleted', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const { conversations } = store;

    conversations.addReply(reply('n0', 0, { kind: 'note' }));
    conversations.addReply(reply('r1', 1, { transcriptUuid: 'u1' }));
    conversations.addReply(reply('n1', 2, { kind: 'note' }));
    for (let at = 3; at < CONVERSATION_RETENTION; at++) conversations.addReply(reply(`r${at}`, at, { transcriptUuid: `u${at}` }));

    // At the limit, and nothing deleted yet.
    expect([conversations.prunedTo('s1'), conversations.prunedEntries('s1', ['u1', 'u3'])]).toEqual([null, 0]);

    for (let at = 0; at < 4; at++) conversations.addReply(reply(`late${at}`, 900 + at, { transcriptUuid: `late${at}` }));

    const kept = conversations.conversation('s1', null, CONVERSATION_RETENTION + 10);

    expect([kept.items.length, kept.items[0]!.id, kept.more]).toEqual([CONVERSATION_RETENTION, 'r4', false]);
    expect(conversations.keptNotes('s1').map(({ follows, note }) => [follows, note.id])).toEqual([['', 'n0'], ['u1', 'n1']]);
    expect(conversations.prunedTo('s1')).toBe('u3');
    // Each item a page may still show knows the entry before it.
    expect(['n0', 'r1', 'n1', 'r3', 'r4'].map((id) => conversations.prunedAfter.get(id))).toEqual([null, null, 'u1', 'u1', undefined]);
    expect(conversations.prunedEntries('s1', ['u1', 'u3', 'u4', 'u5'])).toBe(2);
    // A record without that entry is read up to the first one stored.
    expect(conversations.prunedEntries('s1', ['x1', 'x2', 'x3', 'u4'])).toBe(3);
    expect(conversations.prunedEntries('s1', ['x1'])).toBe(0);

    // A deleted row does not make the conversation look whole again.
    conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: 1, at: 950, origin: 'typed', text: 'x', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'o', pastedAt: null });
    conversations.deleteMessage('m1');
    expect(conversations.prunedTo('s1')).toBe('u4');
    store.close();
  });

  it("drops a deleted work item's messages, replies, statuses and checkpoints", () => {
    const store = migrated.open();
    const ticket = store.work.insertTicket({ project: 'p', source: 'adhoc', sourceKey: '1', ref: '#1', sourceId: null, title: 't', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' } as never);
    const item = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: 0 } as never);

    store.sessions.insertSession({ id: 's1', workItemId: item.id, kind: 'task', harness: 'claude', nativeSessionId: null, shortId: null, cwd: 'D:/w', state: 'running', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] });
    store.conversations.addReply(reply('r1', 1, { workItemId: item.id }));
    store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: item.id, at: 1, origin: 'terminal', text: 'x', transcriptUuid: null, provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    store.conversations.setCheckpoint({ sessionId: 's1', transcript: 'a', offset: 1, lastUuid: null, lastAt: null });
    store.conversations.setState({ id: 'st1', sessionId: 's1', workItemId: item.id, replyId: 'r1', at: 1, headline: 'x' });
    store.conversations.setState({ id: 'stage-1', sessionId: null, workItemId: item.id, replyId: null, at: 1, headline: 'x' });
    // A ticket has one work item that is not done.
    store.work.updateWorkItem(item.id, { status: 'done', doneAt: 1, doneReason: 'operator' });
    const other = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: 0 } as never);
    store.sessions.insertSession({ id: 's9', workItemId: other.id, kind: 'task', harness: 'claude', nativeSessionId: null, shortId: null, cwd: 'D:/w', state: 'running', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] });
    store.conversations.setState({ id: 'st2', sessionId: 's9', workItemId: other.id, replyId: 'r9', at: 1, headline: 'y' });
    store.deleteWorkItem(item.id);

    expect(store.conversations.conversation('s1', null, 10).items).toEqual([]);
    expect(store.conversations.checkpoint('s1')).toBeNull();
    expect(store.conversations.latestState('s1')).toBeNull();
    expect(store.conversations.state('stage-1')).toBeNull();
    expect(store.conversations.latestState('s9')?.id).toBe('st2');
  });

  it('keeps a typed message with its delivery and opId, finds those still awaiting the transcript, and lists open ones after a restart', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const typed = { sessionId: 's1', workItemId: 1, origin: 'typed' as const, transcriptUuid: null, error: null, pastedAt: 1, provisional: true, withdrawn: false };

    store.conversations.addMessage({ ...typed, id: 'm1', at: 1, text: 'one', delivery: 'open', opId: 'op1', launch: 'launch-1' });
    store.conversations.addMessage({ ...typed, id: 'm2', at: 2, text: 'two', delivery: 'not-sent', opId: 'op2', error: 'Session ended.' });
    store.conversations.addMessage({ ...typed, id: 'm3', at: 3, text: 'three', delivery: 'sent', opId: 'op3' });
    store.conversations.addMessage({ ...typed, id: 'm4', at: 4, text: 'four', delivery: 'sent', opId: 'op4', transcriptUuid: 'u4' });
    store.conversations.addMessage({ ...typed, id: 'm5', at: 5, text: 'five', delivery: 'open', opId: 'op5', sessionId: 's2' });
    store.conversations.addMessage({ ...typed, id: 'm6', at: 6, text: 'six', delivery: 'open', opId: 'op6', pastedAt: null });

    expect(store.conversations.messageByOpId('s1', 'op2')).toMatchObject({ id: 'm2', delivery: 'not-sent', error: 'Session ended.' });
    expect(store.conversations.messageByOpId('s1', 'nope')).toBeNull();
    // A message that was not sent can be removed.
    store.conversations.deleteMessage('m2');
    expect(store.conversations.message('m2')).toBeNull();
    store.conversations.addMessage({ ...typed, id: 'm2', at: 2, text: 'two', delivery: 'not-sent', opId: 'op2', error: 'Session ended.' });
    // An opId is looked up within its session.
    expect(store.conversations.messageByOpId('s1', 'op5')).toBeNull();
    expect(store.conversations.messageByOpId('s2', 'op5')).toMatchObject({ id: 'm5' });
    // m6 waits to be pasted, so no transcript entry can be its yet.
    expect(store.conversations.typedAwaitingTranscript('s1').map((one) => one.id)).toEqual(['m1', 'm3']);
    store.conversations.updateMessage('m3', { delivery: 'sent', transcriptUuid: 'u3' });
    expect(store.conversations.message('m3')).toMatchObject({ delivery: 'sent', transcriptUuid: 'u3', error: null });
    expect(store.conversations.typedAwaitingTranscript('s1').map((one) => one.id)).toEqual(['m1']);
    // The server settles these itself, so listing them changes nothing.
    expect(store.conversations.openMessages().map((one) => [one.id, one.delivery, one.pastedAt, one.launch])).toEqual([['m1', 'open', 1, 'launch-1'], ['m5', 'open', 1, null], ['m6', 'open', null, null]]);
    expect(store.conversations.openMessages()).toHaveLength(3);
  });

  it('counts unread replies the timeline shows and marks each seen on its own', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });

    store.conversations.addReply(reply('r1', 1));
    store.conversations.addReply(reply('r2', 2));
    // Neither a withdrawn screen copy, a status-only reply, a note nor another session's reply counts.
    store.conversations.addReply(reply('gone', 3, { source: 'screen', withdrawn: true }));
    store.conversations.addReply(reply('new', 5));
    store.conversations.addReply(reply('only-status', 6, { opening: '' }));
    store.conversations.addReply(reply('note', 7, { kind: 'note' }));
    store.conversations.addReply(reply('aside', 8, { kind: 'aside' }));
    store.conversations.addReply(reply('theirs', 9, { sessionId: 's2' }));
    expect(store.conversations.unreadCount('s1')).toBe(4);
    expect(store.conversations.reply('r1')?.seenAt).toBeNull();

    // Marking one leaves the earlier ones unread, and a second mark keeps the first time.
    expect(store.conversations.markSeen('s1', ['r2', 'r2'], 50)).toEqual(['r2']);
    expect(store.conversations.reply('r2')?.seenAt).toBe(50);
    expect(store.conversations.reply('r1')?.seenAt).toBeNull();
    expect(store.conversations.unreadCount('s1')).toBe(3);
    expect(store.conversations.markSeen('s1', ['r2'], 60)).toEqual([]);
    expect(store.conversations.reply('r2')?.seenAt).toBe(50);

    // A state is no reply, so it marks nothing.
    store.conversations.setState({ id: 'st1', sessionId: 's1', workItemId: 1, replyId: 'r1', at: 1, headline: 'one' });
    expect(store.conversations.markSeen('s1', ['r1', 'st1'], 70)).toBeNull();
    // Another session's item, or an unknown ID, marks nothing.
    expect(store.conversations.markSeen('s1', ['r1', 'theirs'], 70)).toBeNull();
    expect(store.conversations.markSeen('s1', ['r1', 'nope'], 70)).toBeNull();
    expect(store.conversations.reply('r1')?.seenAt).toBeNull();
    expect(store.conversations.markSeen('s1', [], 70)).toEqual([]);
    expect(store.conversations.unreadCount('nobody')).toBe(0);
  });

  it('opens a migrated database read-only, refuses writes, and refuses one of another schema version', () => {
    const dir = mkdtempSync(join(tmpdir(), 'store-ro-'));

    dirs.push(dir);

    const path = join(dir, 'volant.db');

    migrated.write(path);

    const writer = Store.open(path);

    storeOwners(writer, [1], { s1: 1 });

    writer.conversations.addReply(reply('r1', 1));

    const reader = Store.openReadOnly(path);

    expect(reader.conversations.conversation('s1', null, 5).items).toHaveLength(1);
    expect(() => reader.conversations.addReply(reply('r2', 2))).toThrow(/readonly/i);
    reader.close();
    writer.close();

    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const old = new DatabaseSync(path);

    old.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    old.close();
    // The refusal is the one Store.open gives (store.test.ts).
    expect(() => Store.openReadOnly(path)).toThrow(/^The database is schema version 170, and this build needs version 169\. A newer build wrote it/);
  });
});

describe('tool call counts', () => {
  /** A store with session s1 and its entries: a message and two updates, each with its native ID. */
  function entries() {
    const store = migrated.open();

    storeOwners(store, [1], { s1: 1 });
    store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: 1, at: 100, origin: 'terminal', text: 'Go', transcriptUuid: 'n-m1', provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    store.conversations.addReply(reply('u1', 110, { kind: 'aside', transcriptUuid: 'n-u1' }));
    store.conversations.addReply(reply('u2', 300, { kind: 'aside', transcriptUuid: 'line-2' }), { id: 'api-u2', blocks: [{ uuid: 'line-1', text: 'a' }, { uuid: 'line-2', text: 'b' }] });
    return store;
  }

  it("stores a turn's chapter counts once per turn, and its stage reports apart from the states replies wrote", () => {
    const store = entries();

    store.conversations.setTurnCalls('s1', 'm1', [{ id: 'chapter:u1', count: 2, lastAt: 120 }]);
    store.conversations.setTurnCalls('s1', 'm1', [{ id: 'chapter:u1', count: 3, lastAt: 130 }]);
    store.conversations.setTurnCalls('gone', 'm1', [{ id: 'chapter:u1', count: 1, lastAt: 1 }]);
    expect(store.conversations.turnCalls('s1')).toEqual(new Map([['m1', [{ id: 'chapter:u1', count: 3, lastAt: 130 }]]]));
    store.conversations.setState({ id: 'st1', sessionId: 's1', workItemId: 1, replyId: null, at: 150, headline: 'st1' });
    store.conversations.setState({ id: 'st-u1', sessionId: 's1', workItemId: 1, replyId: 'u1', at: 170, headline: 'A state of a reply' });
    expect(store.conversations.stageReports('s1')).toEqual([{ id: 'st1', at: 150, headline: 'st1' }]);
    expect(store.conversations.nativeIds('s1')).toEqual(
      new Map([
        ['m1', ['n-m1']],
        ['u1', ['n-u1']],
        ['u2', ['line-2', 'api-u2', 'line-1']],
      ]),
    );
  });

  it("deletes a turn's counts once retention deletes its message, and keeps the rest", () => {
    const store = entries();

    store.conversations.addMessage({ id: 'm2', sessionId: 's1', workItemId: 1, at: 400, origin: 'terminal', text: 'Next', transcriptUuid: 'n-m2', provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    store.conversations.setTurnCalls('s1', 'm1', []);
    store.conversations.setTurnCalls('s1', 'm2', []);

    for (let index = 0; index < CONVERSATION_RETENTION - 3; index++) {
      store.conversations.addReply(reply(`k${index}`, 500 + index, { transcriptUuid: `n-k${index}` }));
    }

    expect([...store.conversations.turnCalls('s1').keys()]).toEqual(['m2']);
  });
});
