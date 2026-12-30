import { describe, expect, it } from 'vitest';
import { storeOwners } from '../../test/owners.js';
import { ConversationLog } from '../conversationLog.js';
import type { ConversationChange } from '@volant/domain/contract/conversation';
import { parseQuestions, questionLedger } from '@volant/shared/conversation/questions';
import { migrated } from '../../test/migrated.js';

class Screen extends ConversationLog {
  screen(text: string): string { return this.publish({ text, at: 5, via: 'screen', answers: null, transcriptUuid: null }); }
}

describe('ConversationLog native entries', () => {
  it('confirms a typed message by native client ID, preserving identity across replay and identical texts', () => {
    const store = migrated.open(); storeOwners(store, [1, 2], { s1: 1, s2: 2 }); let id = 0; const changes: ConversationChange[] = [];
    const deps = { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change: ConversationChange) => changes.push(change) };
    const log = new ConversationLog('s1', 1, deps);
    store.conversations.addMessage({id:'client-1',sessionId:'s1',workItemId:1,at:1,origin:'typed',text:'hello',transcriptUuid:null,provisional:true,withdrawn:false,delivery:'uncertain',error:'lost',opId:'op1',pastedAt:null});
    log.message('native-1','hello',2,'client-1');
    log.message('native-1','hello',2,'client-1');
    log.message('native-2','hello',3,null);
    expect(store.conversations.conversation('s1',null,100).items).toHaveLength(2);
    expect(store.conversations.message('client-1')).toMatchObject({delivery:'sent',error:null,transcriptUuid:'native-1',provisional:false,at:2});
    const reopened = new ConversationLog('s1',1,deps);
    reopened.message('native-1','hello',2,'client-1');
    reopened.reply('reply-1','Hello.\n[state]\nReady.',4);
    reopened.reply('reply-1','Hello.\n[state]\nReady.',4);
    expect(store.conversations.conversation('s1',null,100).items).toHaveLength(3);
    expect(store.conversations.latestReplies('s1',10)[0]).toMatchObject({opening:'Hello.',primaryResponse:'Hello.',source:'transcript',transcriptUuid:'reply-1'});
    expect(store.conversations.workItemStates(1).map(s=>s.headline)).toEqual(['Ready.']);
    store.close();
  });

  it('keeps another session client ID separate and updates an existing reply and status in place', () => {
    const store = migrated.open(); storeOwners(store, [1, 2], { s1: 1, s2: 2 }); let id = 0;
    const log = new ConversationLog('s1',1,{store:store.conversations,now:()=>1000,newId:()=>String(++id),log:()=>{},onChange:()=>{}});
    store.conversations.addMessage({id:'foreign',sessionId:'s2',workItemId:2,at:1,origin:'typed',text:'secret',transcriptUuid:null,provisional:true,withdrawn:false,delivery:'open',error:null,opId:null,pastedAt:null});
    log.message('native-1','hello',2,'foreign');
    log.reply('reply-1','First.\n[state]\nWorking.',3);
    log.reply('reply-1','Revised.\n[state]\nDone.',3);
    expect(store.conversations.message('foreign')).toMatchObject({sessionId:'s2',delivery:'open'});
    expect(store.conversations.latestReplies('s1',10)).toHaveLength(1);
    expect(store.conversations.latestReplies('s1',10)[0]?.opening).toBe('Revised.');
    expect(store.conversations.workItemStates(1).map(s=>s.headline)).toEqual(['Done.']);
    store.close();
  });

  it('keeps the message a reply answers when its text changed and it is read again without that message', () => {
    const store = migrated.open(); storeOwners(store, [1, 2], { s1: 1, s2: 2 }); let id = 0;
    const deps = { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: () => {} };
    const log = new ConversationLog('s1', 1, deps);

    log.message('u1', 'first', 1, null);
    log.reply('a1', 'Draft.', 2);
    log.message('u2', 'second', 3, null);
    new ConversationLog('s1', 1, deps).reply('a1', 'Whole.', 2);
    expect(store.conversations.latestReplies('s1', 1)[0]).toMatchObject({ opening: 'Whole.', answers: store.conversations.messageByTranscriptUuid('s1', 'u1')!.id });
    store.close();
  });

  it('passes on the artifact tags of a transcript copy once per reply and tag, never those of a screen copy', () => {
    const store = migrated.open(); storeOwners(store, [1, 2], { s1: 1, s2: 2 }); let id = 0; const changes: ConversationChange[] = [];
    const log = new Screen('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change: ConversationChange) => changes.push(change) });
    const tagged = () => changes.filter((change) => change.type === 'artifacts');

    log.screen('Done.\n[artifact: D:/r/report.md]');
    expect(tagged()).toEqual([]);
    log.reply('reply-1', 'Done.\n[artifact: D:/r/report.md]', 4);
    log.reply('reply-1', 'Done.\n[artifact: D:/r/report.md]\n[artifact: D:/r/other.md | title: Other]', 4);
    expect(tagged()).toEqual([
      { type: 'artifacts', replyId: expect.any(String), artifacts: [{ path: 'D:/r/report.md', title: null, kind: null }] },
      { type: 'artifacts', replyId: expect.any(String), artifacts: [{ path: 'D:/r/other.md', title: 'Other', kind: null }] },
    ]);
    expect(store.conversations.latestReplies('s1', 10).find((reply) => reply.transcriptUuid === 'reply-1')?.opening).toBe('Done.');
    store.close();
  });

  it("shows a transcript copy's [title] line as text and passes on no name, since a session names itself with the title report", () => {
    const store = migrated.open(); storeOwners(store, [1], { s1: 1 }); let id = 0; const changes: ConversationChange[] = [];
    const log = new Screen('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change: ConversationChange) => changes.push(change) });

    log.reply('reply-1', 'Planned.\n[title: Fix the plug icon]', 4);
    expect(changes.map((change) => change.type)).toEqual(['reply']);
    expect(store.conversations.latestReplies('s1', 10).map((reply) => reply.opening)).toEqual(['Planned.\n[title: Fix the plug icon]']);
    store.close();
  });

  it("shows a reply an earlier session opened with [rewrite] as a reply of its own, without the tag, and logs a withdrawn screen copy", () => {
    const store = migrated.open();
    storeOwners(store, [1], { s1: 1 });
    let id = 0;
    const logs: string[] = [];
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: (line) => logs.push(line), onChange: () => {} });
    const copy = { answers: null, transcriptUuid: null };

    const first = log.publish({ ...copy, text: 'Port 8765.', at: 1, via: 'transcript' });
    const later = log.publish({ ...copy, text: '[rewrite] Port 8799.', at: 2, via: 'transcript' });
    expect(store.conversations.reply(first)).toMatchObject({ opening: 'Port 8765.', withdrawn: false });
    expect(store.conversations.reply(later)).toMatchObject({ opening: 'Port 8799.', withdrawn: false });

    log.withdraw(log.publish({ ...copy, text: 'Not a reply.', at: 5, via: 'screen' }));
    expect(logs).toEqual(['session s1: removed a reply read from the screen, because its transcript did not confirm it']);
    store.close();
  });

  it("takes a status from a reply's transcript copy, never its screen copy, and a reply that is only a status shows no text", () => {
    const store = migrated.open();
    storeOwners(store, [1], { s1: 1 });
    let id = 0;
    const changes: ConversationChange[] = [];
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change) => changes.push(change) });
    const copy = { answers: null, transcriptUuid: null };

    const reply = log.publish({ ...copy, text: 'Fixed.\n\n[state]\nAll green.', at: 1, via: 'screen' });
    expect(store.conversations.reply(reply)).toMatchObject({ opening: 'Fixed.', source: 'screen' });
    expect(store.conversations.latestState('s1')).toBeNull();

    log.publish({ ...copy, text: 'Fixed.\n\n[state]\n## Where it stands\n- All green.', at: 100, via: 'transcript', replaces: reply });
    expect(store.conversations.latestState('s1')).toEqual({ id: `st-${reply}`, sessionId: 's1', workItemId: 1, replyId: reply, at: 100, headline: 'Where it stands' });
    // The lines after the headline are no state: they stay in the reply.
    expect(store.conversations.reply(reply)).toMatchObject({ opening: 'Fixed.\n\n- All green.' });
    expect(changes.filter((change) => change.type === 'state')).toHaveLength(1);

    const only = log.publish({ ...copy, text: '[state]\nNext: ship it.', at: 200, via: 'transcript' });
    expect(store.conversations.reply(only)).toMatchObject({ opening: '' });
    expect(store.conversations.latestState('s1')?.headline).toBe('Next: ship it.');
    store.close();
  });

  it("updates a status in place when a later line of its reply joins it", () => {
    const store = migrated.open();
    storeOwners(store, [1], { s1: 1 });
    let id = 0;
    const changes: ConversationChange[] = [];
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change) => changes.push(change) });
    const copy = { answers: null, transcriptUuid: 'a1', via: 'transcript' as const, at: 1 };

    const reply = log.publish({ ...copy, text: 'Done.\n[state]\nFixing' });
    log.publish({ ...copy, text: 'Done.\n[state]\nFixing tests', replaces: reply, transcriptUuid: null, move: false });
    // A line after the headline joins the reply, not the state.
    log.publish({ ...copy, text: 'Done.\n[state]\nFixing tests\n\nSecond part.', replaces: reply, transcriptUuid: null, move: false });

    const states = changes.flatMap((change) => (change.type === 'state' ? [change.state] : []));

    expect(states.map((state) => state.headline)).toEqual(['Fixing', 'Fixing tests']);
    expect(store.conversations.reply(reply)).toMatchObject({ opening: 'Done.\n\nSecond part.' });
    expect(new Set(states.map((state) => state.id)).size).toBe(1);
    expect(store.conversations.workItemStates(1)).toHaveLength(1);
    store.close();
  });

  it('answers the message a new copy names, keeps the answer and line of the reply a later screen copy updates, and takes those of a transcript copy', () => {
    const store = migrated.open();
    storeOwners(store, [1], { s1: 1 });
    let id = 0;
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: () => {} });

    const reply = log.publish({ text: 'Drawing', at: 1, via: 'screen', answers: 'm-a', transcriptUuid: null });
    log.publish({ text: 'Drawing more', at: 2, via: 'screen', replaces: reply, answers: 'm-b', transcriptUuid: null });
    expect(store.conversations.reply(reply)).toMatchObject({ answers: 'm-a', transcriptUuid: null, at: 1 });

    log.publish({ text: 'Drawn.', at: 3, via: 'transcript', replaces: reply, answers: 'm-b', transcriptUuid: 'a1' });
    log.publish({ text: 'Drawn, joined.', at: 4, via: 'transcript', replaces: reply, answers: 'm-b', transcriptUuid: null, move: false });
    expect(store.conversations.reply(reply)).toMatchObject({ answers: 'm-b', transcriptUuid: 'a1', at: 4, opening: 'Drawn, joined.' });
    store.close();
  });

  it('stores and passes on nothing a read finishes after Delete removed its session', () => {
    const store = migrated.open(); storeOwners(store, [1], { s1: 1 }); let id = 0; const changes: ConversationChange[] = [];
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change: ConversationChange) => changes.push(change) });

    store.deleteWorkItem(1);
    log.message('native-1', 'hello', 2, null);
    log.reply('reply-1', 'Done.\n[state]\nReady.\n[artifact: D:/r/report.md]', 3);
    log.note('Settings changed.');

    expect(changes).toEqual([]);
    expect(store.conversations.conversation('s1', null, 100).items).toEqual([]);
    expect(store.conversations.workItemStates(1)).toEqual([]);
    store.close();
  });
});

describe('a reply the sink hears in parts', () => {
  const open = () => {
    const store = migrated.open(); storeOwners(store, [1], { s1: 1 }); let id = 0; const changes: ConversationChange[] = [];
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change) => changes.push(change) });
    const items = () => store.conversations.conversation('s1', null, 100).items.map((item) => (item.type === 'reply' ? `${item.kind} ${item.source} ${item.opening}` : `message ${item.text}`));

    return { store, log, changes, items };
  };

  it('grows in place, takes its state and artifacts only from the whole reply, and ignores a part that comes after it', () => {
    const { store, log, changes, items } = open();

    log.reply('item-1', 'Done', 2, false, true);
    log.reply('item-1', 'Done.\n[state]\nReady', 2, false, true);
    expect(items()).toEqual(['reply stream Done.']);
    expect(store.conversations.workItemStates(1)).toEqual([]);
    log.reply('item-1', 'Done.\n[artifact: D:/r/report.md]\n[state]\nReady for review', 3);
    log.reply('item-1', 'Done', 2, false, true);
    expect(items()).toEqual(['reply transcript Done.']);
    expect(store.conversations.workItemStates(1).map((state) => state.headline)).toEqual(['Ready for review']);
    expect(changes.filter((change) => change.type === 'artifacts')).toHaveLength(1);
    store.close();
  });

  it('settles a cut-off reply above later messages, with none of its tags in effect, and still takes the whole reply in its place', () => {
    const { store, log, changes, items } = open();
    const asked = '1. **Store.** Keep the cache on disk? {#cache-disk}\n   - A) On disk (recommended) — survives a restart.\n   - B) In memory — starts empty.';
    const openQuestions = () => questionLedger(store.conversations.conversation('s1', null, 100).items).open;

    log.reply('item-1', asked, 1);
    expect(openQuestions()).toHaveLength(1);
    log.reply('item-2', 'Stopping here.\n\n[withdraw: cache-disk]\n\n[artifact: D:/r/report.md]\n[state]\nReady', 2, false, true);
    // Not even while it is written, when closing the card would drop its draft.
    expect(openQuestions()).toHaveLength(1);
    changes.splice(0);
    log.settle('item-2');
    expect(changes).toMatchObject([{ type: 'reply', reply: { source: 'transcript', kind: 'aside' } }]);
    log.message('native-1', 'Go on.', 3, null);

    expect(items().map((item) => item.split('\n')[0])).toEqual([expect.stringMatching(/^reply transcript /), 'aside transcript Stopping here.', 'message Go on.']);
    expect(openQuestions()).toHaveLength(1);
    expect(store.conversations.workItemStates(1)).toEqual([]);
    // What a child's result takes: never the cut-off reply.
    expect(store.conversations.lastReplyAfter('s1', 0)?.opening).toContain('Keep the cache on disk?');

    log.reply('item-2', 'Stopping here, all done.', 4);
    expect(items().at(1)).toBe('reply transcript Stopping here, all done.');
    log.settle('item-2');
    log.settle('unknown');
    expect(items().at(1)).toBe('reply transcript Stopping here, all done.');
    store.close();
  });
});

describe('ConversationLog asides by position', () => {
  it('stores progress the harness marks as an aside, keeps it one through a later stream copy, and leaves one that asks a question a reply', () => {
    const store = migrated.open();
    storeOwners(store, [1], { s1: 1 });
    let id = 0;
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: () => {} });
    const copy = { answers: null, transcriptUuid: null, at: 1 };
    const kindOf = (nativeId: string) => store.conversations.reply(store.conversations.replyOfApiMessage('s1', nativeId)!.replyId)?.kind;

    const progress = log.publish({ ...copy, text: 'Reading the handler.', via: 'transcript', aside: true });
    expect(store.conversations.reply(progress)).toMatchObject({ kind: 'aside', primaryResponse: null });
    log.publish({ ...copy, text: 'Reading the handler.\n\nAnd its test.', via: 'stream', replaces: progress });
    expect(store.conversations.reply(progress)).toMatchObject({ kind: 'aside', opening: 'Reading the handler.\n\nAnd its test.' });

    // A card shows only on a reply, so progress that asks or withdraws a question stays one.
    const card = '1. **Store.** Keep the cache on disk? {#cache-disk}\n   It decides what a restart keeps.\n   - A) On disk (recommended) — survives a restart.\n   - B) In memory — starts empty.';
    expect(store.conversations.reply(log.publish({ ...copy, text: card, via: 'transcript', aside: true }))?.kind).toBe('reply');
    expect(store.conversations.reply(log.publish({ ...copy, text: '[withdraw: cache-disk]', via: 'transcript', aside: true }))?.kind).toBe('reply');
    // A lettered list without a slug asks nothing, so the progress stays one (operator decision 2026-12-20).
    expect(store.conversations.reply(log.publish({ ...copy, text: 'Two ways to cache:\n1. Store\n   - A) On disk\n   - B) In memory', via: 'transcript', aside: true }))?.kind).toBe('aside');

    // Codex's commentary through the sink, and its final answer.
    log.reply('item-1', 'Checking the logs.', 2, true);
    log.reply('item-2', 'Done.', 3);
    expect([kindOf('item-1'), kindOf('item-2')]).toEqual(['aside', 'reply']);
    store.close();
  });
});

describe("a child's ConversationLog", () => {
  it('keeps progress that asks or withdraws in card syntax an aside, since a child has no cards', () => {
    const store = migrated.open();
    storeOwners(store, [1], { c1: 1 });
    let id = 0;
    const log = new ConversationLog('c1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: () => {}, child: true });
    const copy = { answers: null, transcriptUuid: null, at: 1 };
    const card = '1. **Store.** Keep the cache on disk? {#cache-disk}\n   - A) On disk (recommended) — survives a restart.\n   - B) In memory — starts empty.';

    expect(store.conversations.reply(log.publish({ ...copy, text: card, via: 'transcript', aside: true }))).toMatchObject({ kind: 'aside', opening: card });
    expect(store.conversations.reply(log.publish({ ...copy, text: '[withdraw: cache-disk]', via: 'transcript', aside: true }))?.kind).toBe('aside');
    store.close();
  });
});

describe('ConversationLog stream copies', () => {
  function open() {
    const store = migrated.open();
    let id = 0;
    const changes: ConversationChange[] = [];

    storeOwners(store, [1], { s1: 1 });
    store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: 1, at: 1, origin: 'typed', text: 'Go.', transcriptUuid: 'u1', provisional: false, withdrawn: false, delivery: 'sent', error: null, opId: null, pastedAt: 1 });

    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change: ConversationChange) => changes.push(change) });
    const items = () => store.conversations.conversation('s1', null, 100).items.map((item) => (item.type === 'message' ? `message ${item.id}` : `${item.kind} ${item.source} ${item.source === 'transcript' ? 'placed' : 'provisional'}: ${item.opening}`));

    return { store, log, changes, items };
  }

  it('stores a stream copy with its API message in one write, waits last until its transcript copy places it, and keeps one reply', () => {
    const { store, log, items } = open();
    const id = log.publish({ text: 'Hello', at: 10, via: 'stream', answers: 'm1', transcriptUuid: null, apiMessage: { id: 'msg-1', blocks: [] } });

    expect(store.conversations.replyOfApiMessage('s1', 'msg-1')).toEqual({ replyId: id, blocks: [] });
    expect(items()).toEqual(['message m1', 'reply stream provisional: Hello']);

    log.publish({ text: 'Hello there.\n[state]\nDone.', at: 20, via: 'transcript', replaces: id, answers: 'm1', transcriptUuid: 'a1' });
    expect(items()).toEqual(['message m1', 'reply transcript placed: Hello there.']);
    expect(store.conversations.latestReplies('s1', 10)).toMatchObject([{ id, at: 20, transcriptUuid: 'a1' }]);
    expect(store.conversations.workItemStates(1).map((state) => state.headline)).toEqual(['Done.']);
    store.close();
  });

  it('lets the stream show a later block of a reply the transcript placed, without moving it or storing its state', () => {
    const { store, log, items } = open();
    const id = log.publish({ text: 'First.', at: 10, via: 'transcript', answers: 'm1', transcriptUuid: 'a1' });

    log.publish({ text: 'First.\n\nSecond, being written.\n[state]\nHal', at: 30, via: 'stream', replaces: id, answers: null, transcriptUuid: null });
    expect(items().at(-1)).toBe('reply transcript placed: First.\n\nSecond, being written.');
    expect(store.conversations.reply(id)).toMatchObject({ at: 10, answers: 'm1', transcriptUuid: 'a1' });
    expect(store.conversations.workItemStates(1)).toEqual([]);
    store.close();
  });

  it('places a note waiting for its transcript line with the items not in the transcript yet', () => {
    const { store, log, items } = open();

    log.publish({ text: 'Partial', at: 10, via: 'stream', answers: 'm1', transcriptUuid: null, apiMessage: { id: 'msg-1', blocks: [] } });
    log.note('Interrupted.', 'marker-1');
    log.note('Plain.');
    expect(items()).toEqual(['message m1', 'note transcript placed: Plain.', 'reply stream provisional: Partial', 'note stream provisional: Interrupted.']);
    store.close();
  });

  it('stores a transcript copy with its API message and lines in its own write, and before the line of a copy it replaces', () => {
    const { store, log } = open();
    const first = log.publish({ text: 'Done.', at: 10, via: 'transcript', answers: 'm1', transcriptUuid: 'a1', apiMessage: { id: 'msg-1', blocks: [{ uuid: 'a1', text: 'Done.' }] } });

    expect(store.conversations.replyOfApiMessage('s1', 'msg-1')).toEqual({ replyId: first, blocks: [{ uuid: 'a1', text: 'Done.' }] });

    const streamed = log.publish({ text: 'Hel', at: 20, via: 'stream', answers: 'm1', transcriptUuid: null, apiMessage: { id: 'msg-2', blocks: [] } });

    log.publish({ text: 'Hello.', at: 30, via: 'transcript', replaces: streamed, answers: 'm1', transcriptUuid: 'a2', apiMessage: { id: 'msg-2', blocks: [{ uuid: 'a2', text: 'Hello.' }] }, live: 'More, being written.' });
    expect(store.conversations.replyOfApiMessage('s1', 'msg-2')).toEqual({ replyId: streamed, blocks: [{ uuid: 'a2', text: 'Hello.' }] });
    expect(store.conversations.reply(streamed)).toMatchObject({ source: 'transcript', transcriptUuid: 'a2', opening: 'Hello.\n\nMore, being written.' });
    store.close();
  });

  const ASK = '1. **Port.** Which port? {#port-choice}\n   - A) 8765 — the default.\n   - B) 8799 — free here.';
  const TAGGED = `Two things first.\n\nAn example: 1. Not asked.\n\n[questions]\n${ASK}\n[/questions]\n\nThen I start.`;

  it('stores no part of a tagged question while the stream writes it, only adds text at the end, and asks it from the transcript copy', () => {
    const { store, log } = open();
    const opening = () => store.conversations.reply(id)!.opening;
    const id = log.publish({ text: 'T', at: 10, via: 'stream', answers: 'm1', transcriptUuid: null });
    let before = opening();

    for (let end = 2; end <= TAGGED.length; end++) {
      log.publish({ text: TAGGED.slice(0, end), at: 10, via: 'stream', replaces: id, answers: 'm1', transcriptUuid: null });
      const now = opening();

      expect(now).not.toMatch(/Port|port|8765|8799|\[q(?!uestions\])/);
      expect(now.startsWith(before.trimEnd()), JSON.stringify([before, now])).toBe(true);
      expect(parseQuestions(now)).toEqual([]);
      before = now;
    }

    expect(before).toContain('Then I start.');
    log.publish({ text: TAGGED, at: 20, via: 'transcript', replaces: id, answers: 'm1', transcriptUuid: 'a1' });
    expect(parseQuestions(opening()).map((question) => question.slug)).toEqual(['port-choice']);
    store.close();
  });

  it('holds a question of the block the stream still writes, and keeps one the transcript has', () => {
    const { store, log } = open();
    const asked = (id: string) => parseQuestions(store.conversations.reply(id)!.opening).map((question) => question.slug);
    const block = `[questions]\n${ASK}\n[/questions]`;
    const id = log.publish({ text: 'First.', at: 10, via: 'transcript', answers: 'm1', transcriptUuid: 'a1', live: block });
    const example = `An example:\n\n${ASK}\n\n${block}`;

    expect(asked(id)).toEqual([]);

    // Nor does an untagged example above it ask, at any point.
    for (let end = 1; end <= example.length; end++) {
      log.publish({ text: 'First.', live: example.slice(0, end), at: 10, via: 'stream', replaces: id, answers: 'm1', transcriptUuid: null });
      expect(asked(id)).toEqual([]);
    }

    log.publish({ text: `First.\n\n${block}`, at: 10, via: 'transcript', replaces: id, answers: 'm1', transcriptUuid: null });
    expect(asked(id)).toEqual(['port-choice']);
    log.publish({ text: `First.\n\n${block}`, live: 'More, being', at: 10, via: 'stream', replaces: id, answers: 'm1', transcriptUuid: null });
    expect(asked(id)).toEqual(['port-choice']);
    expect(store.conversations.reply(id)!.opening).toContain('More, being');
    store.close();
  });
});
