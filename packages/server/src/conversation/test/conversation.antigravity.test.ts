import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgyConversationAdapter, transcriptPath } from '@volant/antigravity';
import type { ConversationPorts } from '@volant/domain/contract/conversation';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import type { Session } from '@volant/domain/model';
import { migrated } from '../../test/migrated.js';
import { storeOwners } from '../../test/owners.js';
import { ConversationLog } from '../conversationLog.js';

const cleanups: Array<() => void> = [];

afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

const step = (index: number, text = `s${index}`): string =>
  `${JSON.stringify({ step_index: index, ...(index % 2 === 0 ? { source: 'USER_EXPLICIT', type: 'USER_INPUT' } : { source: 'MODEL', type: 'PLANNER_RESPONSE' }), status: 'DONE', created_at: new Date(Date.UTC(2026, 11, 1) + index * 1_000).toISOString(), content: text })}\n`;

/** The adapter over a real store and a transcript of `count` steps, a message at each even index and its reply after it. */
function setup(count: number) {
  const home = mkdtempSync(join(tmpdir(), 'server-antigravity-'));
  const store = migrated.open();
  const path = transcriptPath(home, 'c1');
  const hooks: { transcript: string | null } = { transcript: null };
  let id = 0;

  cleanups.push(() => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  storeOwners(store, [1], { s1: 1 });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Array.from({ length: count }, (_, index) => step(index)).join(''));

  const session: Session = { ...store.sessions.session('s1')!, harness: 'antigravity', nativeSessionId: 'c1', launchId: 'L1' };
  const start = (): AgyConversationAdapter =>
    new AgyConversationAdapter(
      { store, now: () => 1, log: () => {}, sink: () => new ConversationLog('s1', 1, { store: store.conversations, now: () => 1, newId: () => String(++id), log: () => {}, onChange: () => {} }) } as unknown as ConversationPorts,
      { observer: { hooks: () => hooks } as never, home, models: () => null, observed: async () => {}, messages: home },
    );
  const items = () => store.conversations.conversation('s1', null, 1_000).items;

  return { store, path, hooks, session, start, items, reply: (index: number) => items().find((one) => one.type === 'reply' && one.transcriptUuid === `c1:${index}`), message: (index: number) => items().find((one) => one.type === 'message' && one.transcriptUuid === `c1:${index}`) };
}

describe('Antigravity conversation adapter over the store', () => {
  it('keeps a reply written again with the message it answered, and the next reply with the latest message', () => {
    const t = setup(4);
    const adapter = t.start();

    adapter.readNow(t.session);
    appendFileSync(t.path, step(1, 'Revised.') + step(5, 'Next.'));
    adapter.readNow(t.session);

    expect(t.items()).toHaveLength(5);
    expect(t.reply(1)).toMatchObject({ opening: 'Revised.', answers: t.message(0)!.id });
    expect(t.reply(5)).toMatchObject({ opening: 'Next.', answers: t.message(2)!.id });
  });

  it('keeps the stored items and seen marks past the limit across an added reply, a restart, another path and a reply written again', () => {
    const t = setup(CONVERSATION_RETENTION + 20);
    const last = CONVERSATION_RETENTION + 19;
    const ids = () => t.items().map((one) => one.id);
    let adapter = t.start();

    adapter.readNow(t.session);
    const before = ids();

    expect(before).toHaveLength(CONVERSATION_RETENTION);
    t.store.conversations.markSeen('s1', t.items().flatMap((one) => (one.type === 'reply' ? [one.id] : [])), 5);

    appendFileSync(t.path, step(last + 2));
    adapter.readNow(t.session);
    expect(ids().slice(0, -1)).toEqual(before.slice(1));
    expect(t.store.conversations.unreadCount('s1')).toBe(1);

    const kept = ids();

    // The oldest item kept is now a reply whose message retention deleted.
    const oldest = t.items()[0]!;

    expect(oldest).toMatchObject({ type: 'reply' });
    adapter = t.start();
    adapter.readNow(t.session);
    expect(ids()).toEqual(kept);

    const moved = join(dirname(t.path), 'moved.jsonl');

    writeFileSync(moved, Array.from({ length: last + 1 }, (_, index) => step(index)).join('') + step(last + 2));
    t.hooks.transcript = moved;
    adapter.readNow(t.session);
    expect(ids()).toEqual(kept);

    appendFileSync(moved, step(21, 'Revised.'));
    adapter.readNow(t.session);
    expect(ids()).toEqual(kept);
    expect(t.items()[0]).toMatchObject({ id: oldest.id, opening: 'Revised.', answers: (oldest as { answers: string }).answers });
    expect(t.store.conversations.unreadCount('s1')).toBe(1);
  });

  it.each(['addReply', 'setState', 'setApiMessage'] as const)('stores a reply once, with its state, when the store fails in %s and the step is read again', (write) => {
    const t = setup(2);
    const adapter = t.start();

    adapter.readNow(t.session);
    appendFileSync(t.path, step(3, 'Once.\n[state]\nReady'));
    vi.spyOn(t.store.conversations, write).mockImplementationOnce(() => {
      throw new Error('disk I/O error');
    });
    try {
      adapter.readNow(t.session);
    } catch {
      // The next read passes the step on again.
    }
    adapter.readNow(t.session);

    expect(t.items().flatMap((one) => (one.type === 'reply' ? [one.opening] : []))).toEqual(['s1', 'Once.']);
    expect(t.store.conversations.workItemStates(1).map((one) => one.headline)).toEqual(['Ready']);
  });

  it('ties a typed message to its step when the store fails while confirming it and the step is read again', () => {
    const t = setup(2);
    const adapter = t.start();

    t.store.sessions.updateSession('s1', { nativeSessionId: 'c1' });
    adapter.readNow(t.session);
    t.store.conversations.addMessage({ id: 'typed-1', sessionId: 's1', workItemId: 1, at: 1, origin: 'typed', text: 'Typed', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: null, pastedAt: 1 });
    appendFileSync(t.path, step(2, 'Typed'));
    vi.spyOn(t.store.conversations, 'updateMessage').mockImplementationOnce(() => {
      throw new Error('disk I/O error');
    });

    expect(() => adapter.resolve(t.store.conversations.message('typed-1')!, 'Typed', () => {}, { check: () => null } as never)).toThrow('disk I/O error');
    adapter.readNow(t.session);

    expect(t.items().filter((one) => one.type === 'message' && one.text === 'Typed').map((one) => one.id)).toEqual(['typed-1']);
    expect(t.message(2)).toMatchObject({ id: 'typed-1', delivery: 'sent' });
  });
});
