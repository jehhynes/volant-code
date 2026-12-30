import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { backgroundDetail } from '@volant/domain/list/group';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { sessionViewOf } from '@volant/domain/harnesses/harness';
import type { Session as StoredSession } from '@volant/domain/model';
import { BACKGROUND_DETAIL, ClaudeConversationAdapter, PERMISSION_PROMPT, projectSlug, heldRecord } from '@volant/claude';
import { currentSpans, PAGE_ITEMS, sessionView } from '../conversation.js';
import type { WorkItemEntry } from '../conversation.js';
import { QUESTIONS_SETTLE_MS } from '../questions.js';
import { Activity } from '../../activity.js';
import type { QuestionsView } from '@volant/shared/routes/questionRoutes';
import { PageScopes } from '../../access/pageScopes.js';
import type { WorkItemView } from '../../read-model/snapshot.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { NOW, item, session, snapshot } from '../../test/viewFixtures.js';
import { useTempDir, dir, WINDOWS, worktree, world, stored, pageOn, FakeHeld, pageEventsOf, select } from './conversationFixtures.js';
import { commandsVia, declaredAnswers, historyVia, seenVia, sendVia } from './sessionRouteCalls.js';
import { migrated } from '../../test/migrated.js';
import { claudeService, questionsOf } from '../../test/claudeService.js';
import type { ClaudeServiceDeps } from '../../test/claudeService.js';
import { threadRecord } from '@volant/codex';
import { applySessionReport } from '../../reports/reportsStore.js';
import { reportTools } from '@volant/domain/reports/reports';

useTempDir();

describe('standalone sessions on the page', () => {
  function setup(transcriptReadBytes?: number) {
    const store = migrated.open();
    const view = world();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => `k${++keys}` });
    const projects = join(dir, 'projects');
    const held = new FakeHeld();
    let id = 0;
    const titles: Array<{ workItemId: number; title: string }> = [];
    const pageEvents = pageEventsOf(scopes);
    const service = declaredAnswers(claudeService({ harnessView: (session) => sessionViewOf(BUILT_IN_HARNESSES, session),
      activity: new Activity(),
      store,
      pageScopes: scopes,
      pageEvents,
      projectsDir: projects,
      ...(transcriptReadBytes === undefined ? {} : { transcriptReadBytes }),
      claudeConfig: join(dir, '.claude.json'),
      screen: async (session) => held.screen(session),
      input: held,
      now: () => NOW,
      newId: () => String(++id),
      harnessTitle: (workItemId, title) => titles.push({ workItemId, title }),
      log: (line) => logs.push(line),
    }));
    const logs: string[] = [];
    const standaloneItems: WorkItemView[] = [];

    stored(store, view);

    /** A standalone session with a Code Mode session. */
    const standalone = (sessionId: string, status = 'running') => {
      const ticket = store.work.insertTicket({ project: 'p', source: 'adhoc', sourceKey: sessionId, ref: `#${sessionId}`, sourceId: null, title: 'New session', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: NOW, lastPolledAt: null, repoRoot: 'D:/w12' });
      const workItem = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status, createdAt: NOW } as never);
      const one = session({ id: sessionId, workItemId: workItem.id, cwd: 'D:/w12', harnessRecord: heldRecord(true), nativeSessionId: `n-${sessionId}`, state: 'idle' });

      store.sessions.insertSession(one as StoredSession);
      standaloneItems.push(item(workItem.id, { ticketId: ticket.id, status: status as WorkItemView['status'], ticket: { ...view.current.ticket, ...ticket }, worktrees: [], focus: null, sessions: [one] }));

      return workItem.id;
    };
    const open = (workItemId: number) => {
      const key = pageOn(scopes, snapshot([...view.view.workItems, ...standaloneItems]), workItemId);
      const frames: Array<{ type: string; [field: string]: unknown }> = [];

      pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));

      return { key, frames };
    };
    const transcript = (native: string, lines: string[]): void => {
      mkdirSync(join(projects, projectSlug('D:/w12')), { recursive: true });
      writeFileSync(join(projects, projectSlug('D:/w12'), `${native}.jsonl`), lines.map((line) => `${line}\n`).join(''));
    };

    return { store, view, scopes, service, pageEvents, standalone, open, transcript, titles, logs };
  }

  it("hears a name given in Claude Code from the transcript, with no page open, and never Claude Code's automatic titles", async () => {
    const context = setup();
    const id = context.standalone('titles');
    context.transcript('n-titles', [JSON.stringify({ type: 'ai-title', aiTitle: 'Investigate build failure' })]);
    await context.service.poll();
    expect(context.titles).toEqual([]);
    context.transcript('n-titles', [JSON.stringify({ type: 'ai-title', aiTitle: 'Investigate build failure' }), JSON.stringify({ type: 'custom-title', customTitle: 'Investigate build failure' })]);
    await context.service.poll();
    expect(context.titles).toEqual([{ workItemId: id, title: 'Investigate build failure' }]);
    context.transcript('n-titles', [JSON.stringify({ type: 'ai-title', aiTitle: 'Investigate build failure' }), JSON.stringify({ type: 'custom-title', customTitle: 'Build regression' }), JSON.stringify({ type: 'ai-title', aiTitle: 'Later guess' })]);
    await context.service.poll();
    expect(context.titles.at(-1)).toEqual({ workItemId: id, title: 'Build regression' });
  });

  it('reads the title of a transcript the conversation cannot store, several batches past the failure, and the sessions after it, logging the failure once', async () => {
    const context = setup(256);
    const first = context.standalone('big');
    const second = context.standalone('small');
    const filler = Array.from({ length: 10 }, (_, n) => JSON.stringify({ type: 'system', subtype: 'informational', content: `Line ${n} `.padEnd(100, '.') }));
    context.transcript('n-big', [...filler, JSON.stringify({ type: 'custom-title', customTitle: 'Too big to read' })]);
    context.transcript('n-small', [JSON.stringify({ type: 'custom-title', customTitle: 'Read after it' })]);
    const store = context.store.conversations;
    const setCheckpoint = store.setCheckpoint.bind(store);
    const spy = vi.spyOn(store, 'setCheckpoint').mockImplementation((checkpoint) => {
      if (checkpoint.sessionId === 'big' && checkpoint.offset > 0) throw new Error('database disk image is malformed');
      setCheckpoint(checkpoint);
    });

    try {
      await context.service.poll();
      // Sessions are read side by side, so the first poll hears their titles in either order.
      expect(context.titles).toHaveLength(2);
      expect(context.titles).toEqual(expect.arrayContaining([
        { workItemId: first, title: 'Too big to read' },
        { workItemId: second, title: 'Read after it' },
      ]));
      context.transcript('n-big', [...filler, JSON.stringify({ type: 'custom-title', customTitle: 'Too big to read' }), JSON.stringify({ type: 'custom-title', customTitle: 'Renamed' })]);
      await context.service.poll();
    } finally {
      spy.mockRestore();
    }

    expect(context.titles.slice(2)).toEqual([{ workItemId: first, title: 'Renamed' }]);
    expect(context.logs.filter((line) => line.includes('conversation read failed'))).toEqual(['session big conversation read failed: Error: database disk image is malformed']);
  });

  it("keeps work items separate and refuses another page's sessions and a stale scope generation", async () => {
    const { scopes, service, standalone, open } = setup();
    const mineSession = standalone('h1');
    standalone('h2');
    const mine = open(2);
    const theirs = open(3);

    expect(mine.frames[0]).toMatchObject({ type: 'hello', scope: { kind: 'page', workItemId: 2, sessionId: 's2', workItem: { workItemId: 2, title: 'Issue <1>' } } });
    expect(scopes.scope(theirs.key)?.workItemId).toBe(3);

    // Selecting a standalone session raises the scope generation, and the page starts from that conversation's hello.
    expect(select(scopes, service, mine.key, { workItemId: mineSession })).toEqual({ status: 200, body: { scopeGen: 2 } });
    expect(mine.frames.slice(-2)).toMatchObject([{ type: 'scope', scope: { workItemId: mineSession, sessionId: 'h1', scopeGen: 2 } }, { type: 'hello', sessions: [{ id: 'h1' }], scope: { workItemId: mineSession } }]);
    expect(theirs.frames.filter((frame) => frame.type === 'scope')).toEqual([]);

    // Commands name the shown session only; the other page's, the earlier selection's, or one sent at an older generation are refused.
    expect(await historyVia(service, { pageKey: mine.key, scopeGen: 2, sessionId: 'h2', before: null })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await historyVia(service, { pageKey: mine.key, scopeGen: 2, sessionId: 's2', before: null })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await historyVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 'h1', before: null })).toEqual({ status: 409, body: { error: "Nothing was done: you switched to another session. Try again.", code: 'scope-changed' } });
    expect(await seenVia(service, { pageKey: theirs.key, scopeGen: 1, sessionId: 'h1', ids: [] })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await sendVia(service, { pageKey: theirs.key, scopeGen: 1, opId: 'o6', sessionId: 'h1', launch: null, text: 'hi' })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
  });

  it("isolates a standalone session from work items in the same folder", async () => {
    const { scopes, service, standalone, open } = setup();
    const inFolder = standalone('f1');
    standalone('a1');
    const folder = open(inFolder);
    const itemPage = open(2);

    expect(scopes.scope(folder.key)).toMatchObject({ kind: 'page', workItemId: inFolder, sessionId: 'f1' });
    expect(scopes.scope(itemPage.key)?.workItemId).toBe(2);
    expect(await historyVia(service, { pageKey: folder.key, scopeGen: 1, sessionId: 's2', before: null })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await historyVia(service, { pageKey: itemPage.key, scopeGen: 1, sessionId: 'f1', before: null })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await sendVia(service, { pageKey: itemPage.key, scopeGen: 1, opId: 'h3', sessionId: 'f1', launch: null, text: 'hi' })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
  });

  it("names a session with its title report, which names its work item when it is the first task session, sends an open page the names once the views are built, and leaves a [title] line as text", async () => {
    const { store, service, standalone, open, transcript } = setup();
    const workItemId = standalone('t1');
    const page = open(workItemId);
    const reply = (uuid: string, text: string) => JSON.stringify({ type: 'assistant', uuid, timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } });
    const ticketTitle = () => store.work.ticket(store.work.workItem(workItemId)!.ticketId)?.title;
    const entry = () => page.frames.filter((frame) => frame.type === 'work-item').at(-1)?.['workItem'] as WorkItemEntry | undefined;
    // The flow's report transaction, after which a views build sends the pages their sessions (`sessionsChanged`).
    const report = (sessionId: string, title: string) => {
      const refused = applySessionReport({ work: store.work, sessions: store.sessions, conversations: store.conversations, recordFact: () => {} }, { playbooks: new Map() }, reportTools(), store.sessions.session(sessionId)!, { kind: 'title', title }, { now: NOW, stopTarget: () => null, actions: { push: () => {} } });

      service.sessionsChanged();
      return refused;
    };

    store.sessions.updateSession('t1', { reports: ['stage', 'title'] });
    transcript('n-t1', [reply('x1', 'Planned.\n\n[title: Not a name]')]);
    await service.poll();
    expect(page.frames.filter((frame) => frame.type === 'reply').map((frame) => (frame['reply'] as { opening: string }).opening)).toEqual(['Planned.\n\n[title: Not a name]']);
    expect([store.sessions.session('t1')?.title, ticketTitle()]).toEqual([null, 'New session']);

    expect(report('t1', 'Fix the plug icon on the list')).toBeNull();
    expect([store.sessions.session('t1')?.title, ticketTitle(), store.work.workItem(workItemId)?.titleOrigin]).toEqual(['Fix the plug icon on the list', 'Fix the plug icon on the list', 'reply']);
    expect(entry()).toMatchObject({ sessionTitle: 'Fix the plug icon on the list' });
    // The report adds no reply.
    expect(store.conversations.latestReplies('t1', 10)).toHaveLength(1);

    // A later task session, as one that ships the work, names only itself, and the open page hears its name.
    const later = session({ id: 't2', workItemId, cwd: 'D:/w12', harnessRecord: heldRecord(true), nativeSessionId: 'n-t2', state: 'idle', startedAt: NOW + 1, reports: ['title'] });
    store.sessions.insertSession(later as StoredSession);
    expect(report('t2', 'Ship the plug icon fix')).toBeNull();
    expect([store.sessions.session('t2')?.title, ticketTitle()]).toEqual(['Ship the plug icon fix', 'Fix the plug icon on the list']);
    expect(entry()).toMatchObject({ sessionTitle: 'Ship the plug icon fix', sessions: [expect.objectContaining({ sessionId: 't1', title: 'Fix the plug icon on the list' })] });
  });

  it('counts each conversation unread on its own and sends the dropdown when it changes, without moving the selection', async () => {
    const { service, standalone, open, transcript } = setup();
    const standaloneItems = standalone('h1');
    const mine = open(standaloneItems);
    const theirs = open(3);

    transcript('n-h1', [JSON.stringify({ type: 'assistant', uuid: 'x1', timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Standalone reply.' }] } })]);
    await service.poll();

    expect(mine.frames.filter((frame) => frame.type === 'reply')).toHaveLength(1);
    expect(mine.frames.filter((frame) => frame.type === 'unread')).toEqual([expect.objectContaining({ workItemId: standaloneItems, count: 1 })]);
    service.workItemChanged();
    expect(mine.frames.filter((frame) => frame.type === 'work-item').at(-1)).toMatchObject({ workItem: { workItemId: standaloneItems, unread: 1 } });
    expect(mine.frames.filter((frame) => frame.type === 'scope')).toEqual([]);
    expect(theirs.frames.filter((frame) => frame.type === 'unread' || frame.type === 'work-item')).toEqual([]);

    // A stage a reply sets shows in the header at once.
    transcript('n-h1', [JSON.stringify({ type: 'assistant', uuid: 'x2', timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed.\n\n[state]\nready for review' }] } })]);
    await service.poll();
    expect(mine.frames.filter((frame) => frame.type === 'work-item').at(-1)).toMatchObject({ workItem: { workItemId: standaloneItems, stage: 'ready for review' } });
  });
});

describe('ConversationService', () => {
  function setup(held = new FakeHeld(), extra: Partial<ClaudeServiceDeps> = {}) {
    const store = migrated.open();
    const view = world();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => `k${++keys}` });
    const projects = join(dir, 'projects');
    const logs: string[] = [];
    let id = 0;
    const pageEvents = pageEventsOf(scopes, () => held.clock);
    const service = declaredAnswers(claudeService({ harnessView: (session) => sessionViewOf(BUILT_IN_HARNESSES, session),
      activity: new Activity(),
      store,
      pageScopes: scopes,
      pageEvents,
      projectsDir: projects,
      claudeConfig: join(dir, '.claude.json'),
      screen: async (session) => held.screen(session),
      input: held,
      now: () => held.clock,
      sleep: async (ms) => {
        held.clock += ms;
        await new Promise((resolve) => setImmediate(resolve));
      },
      newId: () => String(++id),
      log: (line) => logs.push(line),
      ...extra,
    }));

    held.transcript = (session) => (session === 's2' ? join(projects, projectSlug('D:/w12'), 'n2.jsonl') : null);

    stored(store, view);

    const transcript = (cwd: string, native: string, lines: string[]): void => {
      mkdirSync(join(projects, projectSlug(cwd)), { recursive: true });
      writeFileSync(join(projects, projectSlug(cwd), `${native}.jsonl`), lines.map((line) => `${line}\n`).join(''));
    };
    const reply = (uuid: string, text: string) => JSON.stringify({ type: 'assistant', uuid, timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } });
    const open = (workItemId: number) => {
      const key = pageOn(scopes, view.view, workItemId);
      const frames: Array<{ type: string; [field: string]: unknown }> = [];
      const stream = pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }))!;

      return { key, frames, stream };
    };

    /** Writes session s2's transcript and polls until its last line is stored. */
    const read = async (lines: string[]) => {
      transcript('D:/w12', 'n2', lines);
      for (let polls = 0; polls < 20 && !store.conversations.hasTranscriptEntry('s2', (JSON.parse(lines.at(-1)!) as { uuid: string }).uuid); polls++) await service.poll();
    };
    const earlier = async (key: string, before: string | null) =>
      (await historyVia(service, { pageKey: key, scopeGen: scopes.scope(key)!.scopeGen, opId: `h${before}`, sessionId: 's2', before })) as { status: number; body: { items: Array<{ id: string; opening: string; ord: number }>; more: boolean; cursor?: string; error?: string } };

    return { store, view, scopes, service, pageEvents, transcript, reply, open, logs, held, read, earlier };
  }

  it('sends the questions a reply asks or withdraws with the reply, not once the conversation settles', async () => {
    const { service, transcript, reply, open } = setup();
    const mine = open(2);
    const asked = reply('a1', 'Before I go on:\n\n1. Port? {#port-choice}\n   - A) 1\n   - B) 2');
    const withdrawn = reply('a2', 'Not needed.\n\n[withdraw: port-choice]');
    const sent = () => mine.frames.filter((frame) => frame.type === 'questions').map((frame) => (frame['questions'] as QuestionsView).cards.map((card) => card.questions.map((one) => [one.question.slug, one.state])));
    // The questions the page holds just after each reply, before any timer could run.
    const withReply: unknown[] = [];
    const push = mine.frames.push.bind(mine.frames);

    mine.frames.push = (...frames) => {
      if (frames.some((frame) => frame.type === 'reply')) {
        queueMicrotask(() => withReply.push(sent().at(-1) ?? null));
      }

      return push(...frames);
    };
    transcript('D:/w12', 'n2', [asked]);
    await service.poll();
    transcript('D:/w12', 'n2', [asked, withdrawn]);
    await service.poll();
    transcript('D:/w12', 'n2', [asked, withdrawn, reply('a3', 'Done.')]);
    await service.poll();
    // A reply that asks nothing changes no question.
    expect(withReply).toEqual([[[['port-choice', 'open']]], [[['port-choice', 'withdrawn']]], [[['port-choice', 'withdrawn']]]]);
  });

  it('sends a card that asides carried past retention to the page once the conversation settles', async () => {
    const { service, transcript, reply, open } = setup();
    const mine = open(2);
    const lines = [reply('a0', '1. Port? {#port-choice}\n   - A) 1\n   - B) 2'), ...Array.from({ length: CONVERSATION_RETENTION + 5 }, (_, index) => reply(`b${index}`, `[aside] Step ${index}.`))];
    const latest = () => (mine.frames.filter((frame) => frame.type === 'questions').at(-1)?.['questions'] as QuestionsView | undefined);

    transcript('D:/w12', 'n2', lines);

    for (let polls = 0; polls < 50 && mine.frames.filter((frame) => frame.type === 'reply').length < lines.length; polls++) {
      await service.poll();
    }

    await new Promise((resolve) => setTimeout(resolve, QUESTIONS_SETTLE_MS * 3));
    expect(mine.frames.filter((frame) => frame.type === 'reply')).toHaveLength(lines.length);
    expect(latest()).toMatchObject({ open: 1, carried: [expect.stringMatching(/^reply:/)] });
  });

  it('pages from the stored items into the transcript with its notes in place, says why a read failed, and reads no transcript for stored items', async () => {
    const { service, reply, open, read, earlier } = setup();
    const mine = open(2);
    const total = CONVERSATION_RETENTION + 150;
    const at = (index: number) => (index === 3 ? '1. Port? {#port-choice}\n   - A) 1\n   - B) 2' : `Reply ${index}`);
    // Line order is the conversation's order, whatever the times say.
    const lines = Array.from({ length: total }, (_, index) => JSON.stringify({ ...(JSON.parse(reply(`a${index}`, index === 3 ? `[questions]\n${at(3)}\n[/questions]` : at(index))) as object), timestamp: new Date(NOW - index * 1_000).toISOString() }));
    const ask = (before: string | null) => earlier(mine.key, before);

    await read(lines.slice(0, 41));
    service.sessionNote('s2', 'A note.');
    await read(lines);

    const shown: Array<{ id: string; opening: string; ord: number }> = [];
    const record = vi.spyOn(ClaudeConversationAdapter.prototype, 'record');
    let answer = await ask(null);

    for (let pages = 0; pages < 10; pages++) {
      expect(answer.status).toBe(200);
      shown.unshift(...answer.body.items);
      if (shown.length === CONVERSATION_RETENTION) {
        // Every stored page came without the transcript, and more is known to be there.
        expect([record.mock.calls.length, answer.body.more]).toEqual([0, true]);
        record.mockRejectedValueOnce(new Error('EBUSY: the file is busy'));
        expect(await ask(shown[0]!.id)).toMatchObject({ status: 409, body: { error: expect.stringContaining('EBUSY') as string } });
        // Not found for a session that did not end: refused too, never taken as the start of the conversation.
        record.mockResolvedValueOnce(null);
        expect(await ask(shown[0]!.id)).toMatchObject({ status: 409, body: { error: expect.stringContaining('did not find') as string } });
      }
      if (!answer.body.more) break;
      answer = await ask(answer.body.cursor ?? answer.body.items[0]!.id);
    }

    record.mockRestore();
    expect(shown.map((one) => one.opening)).toEqual([...Array.from({ length: 41 }, (_, index) => at(index)), 'A note.', ...Array.from({ length: total - 41 }, (_, index) => at(index + 41))]);
    expect(new Set(shown.map((one) => one.id)).size).toBe(total + 1);
    expect(shown.map((one) => one.ord)).toEqual(shown.map((one) => one.ord).sort((a, b) => a - b));
  });

  it("shows only Volant Code's own items of an ended session whose transcript is gone, and all of it once the transcript is back", async () => {
    const { service, scopes, pageEvents, reply, open, store, read } = setup();
    // The list's count of the work item's questions, which reads no transcript.
    const list = questionsOf({ store, pageScopes: scopes, pageEvents, harnessView: (one) => sessionViewOf(BUILT_IN_HARNESSES, one), now: () => NOW, gone: (id) => service.gone(id) });
    const lines = [...Array.from({ length: PAGE_ITEMS + 5 }, (_, index) => reply(`a${index}`, `Reply ${index}`)), reply('q1', '1. Port? {#port-choice}\n   - A) 1\n   - B) 2')];
    const path = join(dir, 'projects', projectSlug('D:/w12'), 'n2.jsonl');
    const waiting = () => list.waiting({ status: 'running', sessions: [{ id: 's2' }] });

    service.sessionNote('s2', 'An early note.');
    await read(lines);
    store.conversations.addMessage({ id: 'lost', sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed', text: 'Never received.', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'unconfirmed', error: 'x', opId: 'o', pastedAt: null });
    // A live session's transcript may only not be written yet.
    rmSync(path);
    const live = open(2);

    expect(live.frames[0]).toMatchObject({ more: true, unread: PAGE_ITEMS + 6 });
    live.stream.close();
    store.sessions.updateSession('s2', { state: 'ended' });
    expect(waiting()).toBe(1);

    const gone = open(2);

    expect(gone.frames[0]).toMatchObject({ type: 'hello', unread: 0, more: false, chapters: [], questions: { open: 0, cards: [] }, sessions: [{ gone: true, conversation: 'none', reason: expect.stringContaining('no longer has this conversation') as string }] });
    expect((gone.frames[0]!['items'] as Array<{ opening?: string; text?: string }>).map((one) => one.opening ?? one.text)).toEqual(['An early note.', 'Never received.']);
    expect(waiting()).toBe(0);
    expect(store.conversations.unreadCount('s2')).toBe(PAGE_ITEMS + 6);
    gone.stream.close();

    writeFileSync(path, lines.map((line) => `${line}\n`).join(''));
    expect(open(2).frames[0]).toMatchObject({ unread: PAGE_ITEMS + 6, more: true, questions: { open: 1 }, sessions: [{ conversation: 'full' }] });
    expect(waiting()).toBe(1);

    // Deleted again, with no page opened since: a message finds out itself.
    rmSync(path);
    expect(service.sessionMessage('s3', 's2', 'Please go on.')).toEqual({ refused: expect.stringContaining('no longer has this conversation') as string });
  });

  it('pages back from an item retention took while the page still showed it, and to a note it kept, without repeating one', async () => {
    const { service, reply, open, store, read, earlier } = setup();
    const mine = open(2);
    const lines = Array.from({ length: CONVERSATION_RETENTION + 30 }, (_, index) => reply(`a${index}`, `Reply ${index}`));
    const oldest = (items: number) => store.conversations.conversation('s2', null, items).items[0]!.id;
    const page = async (before: string) => (await earlier(mine.key, before)).body;

    service.sessionNote('s2', 'The first note.');
    await read(lines.slice(0, 30));
    // The oldest item a page opened now holds, were its page 10 long.
    const held = oldest(10);

    // The note alone was taken: no message or reply was deleted yet.
    await read(lines.slice(0, CONVERSATION_RETENTION));
    expect(await page(oldest(CONVERSATION_RETENTION))).toMatchObject({ items: [{ opening: 'The first note.' }], more: false });

    await read(lines);
    expect(store.conversations.reply(held)).toBeNull();

    const { items, more } = await page(held);

    expect([items.map((one) => one.opening), more]).toEqual([['The first note.', ...Array.from({ length: 20 }, (_, index) => `Reply ${index}`)], false]);
  });

  it("counts its session's unread replies, marks each seen on its own, and tells its own windows", async () => {
    const { view, service, transcript, reply, open, store } = setup();

    const mine = open(2);
    const theirs = open(3);

    expect(mine.frames[0]).toMatchObject({ type: 'hello', unread: 0 });
    transcript('D:/w12', 'n2', [reply('a1', 'One.'), reply('a2', 'Two.\n[state]\nDone')]);
    transcript('D:/w3', 'n3', [reply('b1', 'Theirs.')]);
    await service.poll();

    expect(mine.frames.filter((frame) => frame.type === 'reply')).toMatchObject([{ reply: { opening: 'One.', unread: true } }, { reply: { opening: 'Two.', unread: true } }]);
    expect(mine.frames.filter((frame) => frame.type === 'reply')[0]!['reply']).not.toHaveProperty('seenAt');
    expect(mine.frames.filter((frame) => frame.type === 'state')).toMatchObject([{ state: { headline: 'Done' } }]);
    expect(mine.frames.filter((frame) => frame.type === 'state')[0]!['state']).not.toHaveProperty('unread');
    expect(mine.frames.filter((frame) => frame.type === 'unread').at(-1)).toMatchObject({ count: 2 });
    expect(theirs.frames.filter((frame) => frame.type === 'unread').at(-1)).toMatchObject({ count: 1 });

    const [one, two] = store.conversations.conversation('s2', null, 10).items.map((item) => item.id) as [string, string];
    const before = { mine: mine.frames.length, theirs: theirs.frames.length };

    // Another window's item, an unknown ID, another session and a stale scope mark nothing.
    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 's2', ids: [two, store.conversations.conversation('s3', null, 10).items[0]!.id] })).toEqual({ status: 403, body: { error: 'That reply is not in the session this page shows.', code: 'out-of-scope' } });
    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 's2', ids: ['forged'] })).toEqual({ status: 403, body: { error: 'That reply is not in the session this page shows.', code: 'out-of-scope' } });
    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 's3', ids: [] })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await seenVia(service, { pageKey: theirs.key, scopeGen: 1, sessionId: 's2', ids: [two] })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 0, sessionId: 's2', ids: [two] })).toEqual({ status: 409, body: { error: "Nothing was done: you switched to another session. Try again.", code: 'scope-changed' } });
    expect(store.conversations.unreadCount('s2')).toBe(2);
    expect(mine.frames.length).toBe(before.mine);

    // The second reply is seen; the first stays unread.
    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 's2', ids: [two] })).toEqual({ status: 200, body: { unread: 1 } });
    const after = mine.frames.slice(before.mine);

    expect(after.filter((frame) => frame.type === 'reply')).toMatchObject([{ reply: { id: two, unread: false } }]);
    expect(after.filter((frame) => frame.type === 'unread')).toMatchObject([{ count: 1 }]);
    expect(theirs.frames.length).toBe(before.theirs);
    expect(store.conversations.reply(one!)?.seenAt).toBeNull();

    // Marking again sends nothing new.
    const again = mine.frames.length;

    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 's2', ids: [two] })).toEqual({ status: 200, body: { unread: 1 } });
    expect(mine.frames.length).toBe(again);

    // Any change counts again, as a message that pushes an unread reply past the retention limit.
    store.conversations.markSeen('s2', [one!], NOW);
    transcript('D:/w12', 'n2', [reply('a1', 'One.'), reply('a2', 'Two.\n[state]\nDone'), JSON.stringify({ type: 'user', uuid: 'u3', timestamp: new Date(NOW).toISOString(), message: { role: 'user', content: 'Next?' } })]);
    await service.poll();
    expect(mine.frames.filter((frame) => frame.type === 'unread').at(-1)).toMatchObject({ count: 0 });
    store.conversations.updateReply(one!, { seenAt: null });

    // A reconnect's hello carries the count and each item's state.
    mine.stream.close();
    expect(open(2).frames[0]).toMatchObject({ type: 'hello', unread: 1, items: [{ id: one, unread: true }, { id: two, unread: false }, { type: 'message', text: 'Next?' }], state: { headline: 'Done' } });
  });

  it('reads a live session\'s transcript at once when the server asks before a turn end, and nothing for an unknown session', () => {
    const { service, transcript, reply, store } = setup();

    transcript('D:/w12', 'n2', [reply('a1', 'Which one? {#which-one}\n\n- A) This\n- B) That')]);
    service.readNow(['s2', 'forged']);

    expect(store.conversations.conversation('s2', null, 10).items).toMatchObject([{ type: 'reply', opening: 'Which one? {#which-one}\n\n- A) This\n- B) That' }]);
    expect(store.conversations.conversation('s3', null, 10).items).toEqual([]);
  });

  it("says hello with the window's scope, its current session and its items, and sends each window only its own session's replies", async () => {
    const { view, service, transcript, reply, open } = setup();

    transcript('D:/w12', 'n2', [reply('a1', 'Mine.')]);
    transcript('D:/w3', 'n3', [reply('b1', 'Not yours.')]);

    const mine = open(2);
    const theirs = open(3);

    expect(mine.frames).toMatchObject([{ v: 1, seq: 1, type: 'hello', protocol: 1, scope: { workItemId: 2, sessionId: 's2', scopeGen: 1 }, sessions: [{ id: 's2', state: 'running', conversation: 'full' }], items: [], more: false }]);
    await service.poll();
    expect(mine.frames.slice(1)).toMatchObject([{ type: 'reply', reply: { sessionId: 's2', opening: 'Mine.', kind: 'reply', source: 'transcript' } }, { type: 'unread', count: 1 }]);
    expect(theirs.frames.slice(1)).toMatchObject([{ type: 'reply', reply: { sessionId: 's3', opening: 'Not yours.' } }, { type: 'unread', count: 1 }]);
    expect(JSON.stringify(mine.frames)).not.toContain('Not yours.');
    expect(JSON.stringify(theirs.frames)).not.toContain('Mine.');
    // The reply drops the store's work item and transcript fields.
    expect(mine.frames[1]!['reply']).not.toHaveProperty('workItemId');

    // A reconnect starts again from a hello with the items so far.
    mine.stream.close();
    expect(open(2).frames).toMatchObject([{ type: 'hello', items: [{ type: 'reply', opening: 'Mine.' }] }]);
  });

  it('refuses a stream for a key no window holds, and history for a forged session, another window or a stale scope generation', async () => {
    const { view, service, pageEvents, transcript, reply, open, store } = setup();

    transcript('D:/w12', 'n2', [reply('a1', 'One.'), reply('a2', 'Two.')]);
    await service.poll();

    const { key } = open(2);
    const other = open(3).key;

    expect(pageEvents.open('forged', () => undefined)).toBeNull();
    expect(await historyVia(service, { pageKey: key, scopeGen: 1, sessionId: 's3', before: null })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await historyVia(service, { pageKey: other, scopeGen: 1, sessionId: 's2', before: null })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await historyVia(service, { pageKey: 'forged', scopeGen: 1, sessionId: 's2', before: null })).toEqual({ status: 403, body: { error: "Nothing was done: this page's connection to the server ended. Try again once the page reconnects, or reload the page.", code: 'page-closed' } });
    expect(await historyVia(service, { pageKey: key, scopeGen: 0, sessionId: 's2', before: null })).toEqual({ status: 409, body: { error: "Nothing was done: you switched to another session. Try again.", code: 'scope-changed' } });

    const page = await historyVia(service, { pageKey: key, scopeGen: 1, sessionId: 's2', before: null, limit: 1 });

    expect(page).toMatchObject({ status: 200, body: { items: [{ opening: 'Two.' }], more: true } });
    expect(store.conversations.conversation('s2', null, 10).items).toHaveLength(2);
  });

  it("says hello with the stage before the session's first status, then each window its own session's latest status, once", async () => {
    const { view, service, transcript, reply, open, store } = setup();

    store.conversations.setState({ id: 'stage-s2-1', sessionId: 's2', workItemId: 2, replyId: null, at: NOW - 60_000, headline: 'Reading the inbox code' });

    const mine = open(2);
    const theirs = open(3);

    expect(mine.frames[0]).toMatchObject({ type: 'hello', state: { id: 'stage-s2-1', sessionId: 's2', at: NOW - 60_000, headline: 'Reading the inbox code' } });
    // Item 3 has no state.
    expect(theirs.frames[0]).toMatchObject({ type: 'hello', state: null });

    // A new stage reaches the window with the next snapshot, once.
    store.conversations.setState({ id: 'stage-s2-2', sessionId: 's2', workItemId: 2, replyId: null, at: NOW, headline: 'Writing the fix' });
    service.sessionsChanged();
    service.sessionsChanged();
    expect(mine.frames.filter((frame) => frame.type === 'state')).toMatchObject([{ state: { headline: 'Writing the fix' } }]);

    transcript('D:/w12', 'n2', [reply('a1', 'Fixed.\n[state]\n## Done\n- the badge')]);
    transcript('D:/w3', 'n3', [reply('b1', 'Theirs.\n[state]\nNot yours.')]);
    await service.poll();
    service.sessionsChanged();

    expect(mine.frames.filter((frame) => frame.type === 'state').at(-1)).toMatchObject({ state: { sessionId: 's2', headline: 'Done' } });
    expect(mine.frames.filter((frame) => frame.type === 'state')).toHaveLength(2);
    // The lines after the headline are no state: they stay in the reply.
    expect(mine.frames.find((frame) => frame.type === 'reply')).toMatchObject({ reply: { opening: 'Fixed.\n\n- the badge' } });
    expect(JSON.stringify(mine.frames)).not.toContain('Not yours.');
    expect(theirs.frames.filter((frame) => frame.type === 'state')).toMatchObject([{ state: { sessionId: 's3', headline: 'Not yours.' } }]);
    // The store's work item and reply fields stay in the server.
    const shown = mine.frames.filter((frame) => frame.type === 'state').at(-1)!['state'];

    expect(shown).not.toHaveProperty('workItemId');
    expect(shown).not.toHaveProperty('replyId');

    // A reconnect gets the latest state in its hello.
    mine.stream.close();
    expect(open(2).frames[0]).toMatchObject({ state: { headline: 'Done' } });

    // An earlier session's later state does not replace the current session's own.
    store.sessions.insertSession({ ...session({ id: 's9', workItemId: 3, cwd: 'D:/w3', state: 'ended', startedAt: NOW - 10 * 60_000 }), currentAt: NOW - 10 * 60_000 } as StoredSession);
    store.conversations.setState({ id: 'other', sessionId: 's9', workItemId: 3, replyId: 'r9', at: NOW, headline: 'Earlier session' });
    expect(service.state({ workItemId: 3, sessionId: 's-new' } as never)).toMatchObject({ sessionId: 's3', headline: 'Not yours.', stale: null });
  });

  it('keeps a state current after its turn and session end, and dims it once a newer session starts', async () => {
    const { service, transcript, reply, open, store } = setup();

    store.sessions.updateSession('s2', { state: 'running' });
    transcript('D:/w12', 'n2', [reply('a1', 'Working.\n[state]\nfixing tests')]);
    await service.poll();

    const mine = open(2);

    expect(mine.frames[0]).toMatchObject({ state: { headline: 'fixing tests', stale: null } });
    store.sessions.updateSession('s2', { state: 'idle' });
    service.sessionsChanged();
    store.sessions.updateSession('s2', { state: 'running', turnAt: NOW + 1 });
    service.sessionsChanged();
    store.sessions.updateSession('s2', { state: 'ended' });
    service.sessionsChanged();
    // Neither a new turn nor the session's end changes the state shown.
    expect(mine.frames.filter((frame) => frame.type === 'state')).toEqual([]);
    expect(service.state({ workItemId: store.sessions.session('s2')!.workItemId, sessionId: 's2' } as never)).toMatchObject({ headline: 'fixing tests', stale: null });

    const s2 = store.sessions.session('s2')!;

    store.sessions.insertSession({ ...s2, id: 's2b', nativeSessionId: 'n2b', shortId: null, state: 'running', startedAt: s2.startedAt + 1, endedAt: null });
    service.sessionsChanged();
    expect(mine.frames.filter((frame) => frame.type === 'state').map((frame) => frame['state'])).toMatchObject([{ headline: 'fixing tests', stale: 'session' }]);
    expect(service.state({ workItemId: s2.workItemId, sessionId: 's2b' } as never)).toMatchObject({ headline: 'fixing tests', stale: 'session' });
  });

  it("pins the current session's state, else the work item's newest from a session that is not a child, whichever session the page shows", async () => {
    const { service, transcript, reply, open, store, scopes } = setup();
    const s2 = store.sessions.session('s2')!;
    const at = (sessionId: string) => ({ workItemId: s2.workItemId, sessionId }) as never;

    store.sessions.insertSession({ ...s2, id: 'c2', nativeSessionId: 'nc2', shortId: null, kind: 'child', parentId: 's2', startedAt: s2.startedAt + 1, endedAt: null });
    // A child's state never stands for the work item: alone it pins nothing, and the older state of an earlier parent outranks it.
    store.conversations.setState({ id: 'child-1', sessionId: 'c2', workItemId: s2.workItemId, replyId: null, at: NOW - 60_000, headline: 'child work' });
    expect(service.state(at('c2'))).toBeNull();
    // An earlier parent session, with its own state.
    store.sessions.insertSession({ ...s2, id: 's1b', nativeSessionId: 'n1b', shortId: null, state: 'ended', startedAt: s2.startedAt - 10, currentAt: s2.currentAt! - 10 });
    store.conversations.setState({ id: 'early', sessionId: 's1b', workItemId: s2.workItemId, replyId: null, at: NOW - 120_000, headline: 'early work' });
    expect(service.state(at('c2'))).toMatchObject({ sessionId: 's1b', headline: 'early work', stale: 'session' });
    expect(service.state(at('s2'))).toMatchObject({ sessionId: 's1b', headline: 'early work' });

    // A page showing the child hears the parent's state, read from its reply, before any other change refreshes it.
    const mine = open(2);

    expect(scopes.select(mine.key, s2.workItemId, 'c2')).toBe(true);
    expect(scopes.scope(mine.key)?.sessionId).toBe('c2');
    store.sessions.updateSession('s2', { state: 'running' });
    transcript('D:/w12', 'n2', [reply('a1', 'Working.\n[state]\nparent work')]);
    await service.poll();
    expect(mine.frames.filter((frame) => frame.type === 'state').map((frame) => frame['state'])).toMatchObject([{ sessionId: 's2', headline: 'parent work', stale: null }]);
    expect(service.state(at('c2'))).toMatchObject({ sessionId: 's2', headline: 'parent work' });

    // The earlier parent with its older state shows the same state; once it is current again, its own state shows.
    expect(service.state(at('s1b'))).toMatchObject({ sessionId: 's2', headline: 'parent work', stale: null });
    store.sessions.updateSession('s1b', { currentAt: s2.currentAt! + 100 });
    expect(service.state(at('s1b'))).toMatchObject({ sessionId: 's1b', headline: 'early work', stale: null });
  });

  describe('a transcript more than one bounded read behind', () => {
    const replies = (reply: (uuid: string, text: string) => string, count: number, from = 0) => Array.from({ length: count }, (_, n) => reply(`r${from + n}`, `Reply ${from + n}, ${'padding '.repeat(10)}`));

    it('reads a backlog past one read to the end before a turn end is decided, so the last question counts', async () => {
      const { service, transcript, reply, store } = setup(new FakeHeld(), { transcriptReadBytes: 256 });

      transcript('D:/w12', 'n2', [...replies(reply, 20), reply('q', 'Which one? {#which-one}\n\n- A) This\n- B) That')]);
      // The turn end's own read is one bounded batch; the rest is read first, in batches that let other work run.
      await service.catchUp('s2');
      service.readNow(['s2']);

      const items = store.conversations.conversation('s2', null, 50).items;
      expect(items).toHaveLength(21);
      expect(items.at(-1)).toMatchObject({ type: 'reply', opening: 'Which one? {#which-one}\n\n- A) This\n- B) That' });
    });

    it('reads all of an ended session\'s backlog before dropping its reader', async () => {
      const { service, transcript, reply, store } = setup(new FakeHeld(), { transcriptReadBytes: 256 });

      transcript('D:/w12', 'n2', [reply('first', 'First.')]);
      await service.poll();
      transcript('D:/w12', 'n2', [reply('first', 'First.'), ...replies(reply, 20), reply('last', 'Last.')]);
      store.sessions.updateSession('s2', { state: 'ended' });
      await service.poll();

      const items = store.conversations.conversation('s2', null, 50).items;
      expect(items).toHaveLength(22);
      expect(items.at(-1)).toMatchObject({ type: 'reply', opening: 'Last.' });
    });

    it('lists skills past one read in one commands request', async () => {
      const { service, transcript, reply, open } = setup(new FakeHeld(), { transcriptReadBytes: 256 });
      const listing = JSON.stringify({ type: 'attachment', attachment: { type: 'skill_listing', content: '- late: Listed late', isInitial: true, names: ['late'] } });

      transcript('D:/w12', 'n2', [...replies(reply, 20), listing]);
      const { key } = open(2);

      expect(await commandsVia(service, { pageKey: key, scopeGen: 1, opId: 'o1', sessionId: 's2' })).toMatchObject({ status: 200, body: { commands: [{ name: 'clear' }, { name: 'compact' }, { name: 'late', description: 'Listed late' }] } });
    });
  });

  it("lists its session's slash commands from the transcript for the window's composer, and refuses another window's session, a forged key or a stale scope generation", async () => {
    const { view, service, transcript, reply, open } = setup();
    const listing = (initial: boolean, skills: Array<[string, string]>) =>
      JSON.stringify({ type: 'attachment', attachment: { type: 'skill_listing', content: skills.map(([name, description]) => `- ${name}: ${description}`).join('\n'), isInitial: initial, names: skills.map(([name]) => name) } });

    transcript('D:/w12', 'n2', [listing(true, [['hello7', 'Say hello seven'], ['init', 'Initialize a new CLAUDE.md file']]), reply('a1', 'Hi.'), listing(false, [['demo-video', 'Record a video']])]);
    transcript('D:/w3', 'n3', [listing(true, [['theirs', 'Not yours']])]);
    await service.poll();

    const { key } = open(2);
    const other = open(3).key;

    expect(await commandsVia(service, { pageKey: key, scopeGen: 1, opId: 'o1', sessionId: 's2' })).toEqual({
      status: 200,
      body: {
        commands: [
          { name: 'clear', description: 'Clear the conversation history and free up context' },
          { name: 'compact', description: 'Clear the conversation history but keep a summary in context. Optional: /compact [instructions]' },
          { name: 'hello7', description: 'Say hello seven' },
          { name: 'init', description: 'Initialize a new CLAUDE.md file' },
          { name: 'demo-video', description: 'Record a video' },
        ],
      },
    });
    expect(await commandsVia(service, { pageKey: key, scopeGen: 1, opId: 'o2', sessionId: 's3' })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await commandsVia(service, { pageKey: other, scopeGen: 1, opId: 'o3', sessionId: 's2' })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(await commandsVia(service, { pageKey: 'forged', scopeGen: 1, opId: 'o4', sessionId: 's2' })).toEqual({ status: 403, body: { error: "Nothing was done: this page's connection to the server ended. Try again once the page reconnects, or reload the page.", code: 'page-closed' } });
    expect(await commandsVia(service, { pageKey: key, scopeGen: 0, opId: 'o5', sessionId: 's2' })).toEqual({ status: 409, body: { error: "Nothing was done: you switched to another session. Try again.", code: 'scope-changed' } });
    expect(await commandsVia(service, { pageKey: key, scopeGen: 1, sessionId: 7 })).toEqual({ status: 400, body: { error: 'Expected {pageKey, scopeGen, opId, sessionId}.', code: 'invalid-input' } });
  });

  it("gives a session of a harness that is not registered no composer and says why, and reads and offers nothing of it, even with a Claude session's fields", async () => {
    const { service, transcript, reply, open, store } = setup();

    // s2 keeps Code Mode and a native ID, which Claude's adapter would read as its own.
    store.sessions.updateSession('s2', { harness: 'acme' });
    transcript('D:/w12', 'n2', [reply('a1', 'Hi.')]);
    await service.poll();
    service.readNow(['s2']);
    const { key, frames } = open(2);
    const body = { pageKey: key, scopeGen: 1, opId: 'o1', sessionId: 's2' };

    expect(frames[0]).toMatchObject({ type: 'hello', sessions: [{ id: 's2', conversation: 'none', reason: 'Volant Code has no harness acme, so you cannot send messages to the session from this page.', context: null }], items: [] });
    expect(await commandsVia(service, body)).toEqual({ status: 200, body: { commands: [] } });
    expect(await sendVia(service, { ...body, launch: null, text: 'Hello' })).toMatchObject({ status: 409 });
    expect(store.conversations.conversation('s2', null, 10).items).toEqual([]);
  });

  it("reads and offers nothing of a Claude session Volant Code does not hold, which keeps only what History stored", async () => {
    const { service, transcript, reply, open, store } = setup();

    store.sessions.updateSession('s2', { harnessRecord: null, state: 'ended', endedAt: NOW });
    transcript('D:/w12', 'n2', [reply('a1', 'Hi.')]);
    const { key, frames } = open(2);
    const body = { pageKey: key, scopeGen: 1, opId: 'o1', sessionId: 's2' };

    expect(frames[0]).toMatchObject({ type: 'hello', sessions: [{ id: 's2', conversation: 'none' }], items: [] });
    expect(await commandsVia(service, body)).toEqual({ status: 200, body: { commands: [] } });
    expect(store.conversations.conversation('s2', null, 10).items).toEqual([]);
  });

  it("tells a page its session's new state once", () => {
    const { service, open, store } = setup();
    const { frames } = open(2);

    service.sessionsChanged();
    service.sessionsChanged();
    store.sessions.updateSession('s2', { state: 'waiting', stateDetail: PERMISSION_PROMPT });
    service.sessionsChanged();
    expect(frames.filter((frame) => frame.type === 'session')).toMatchObject([{ session: { state: 'running' } }, { session: { state: 'waiting', waitingFor: 'permission' } }]);
  });
});

describe('sessionView', () => {
  it('marks a running session whose turn ended with background tasks as in no turn, and no other', () => {
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'running', stateDetail: BACKGROUND_DETAIL }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'running', stateDetail: BACKGROUND_DETAIL })), true)).toMatchObject({ state: 'running', background: { agents: 0, shells: 0, other: 0 } });
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'running', stateDetail: null }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'running', stateDetail: null })), true)).toMatchObject({ state: 'running', background: null });
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'idle', stateDetail: BACKGROUND_DETAIL }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'idle', stateDetail: BACKGROUND_DETAIL })), true)).toMatchObject({ state: 'idle', background: null });
  });

  it('names what the view can do with each kind of session', () => {
    // An ended held session takes a message, which resumes it, unless the server cannot track it.
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'ended' }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'ended' })), true)).toMatchObject({ state: 'ended', conversation: 'full', reason: null });
    expect(sessionView(session({ state: 'waiting', stateDetail: null }), sessionViewOf(BUILT_IN_HARNESSES, session({ state: 'waiting', stateDetail: null })), false)).toMatchObject({ waitingFor: 'question', conversation: 'none', current: false });
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'failed' }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'failed' })), true)).toMatchObject({ state: 'idle', conversation: 'full' });
    // A session Volant Code did not hold has no conversation and cannot be resumed, ended or not.
    expect(sessionView(session({ state: 'ended' }), sessionViewOf(BUILT_IN_HARNESSES, session({ state: 'ended' })), true)).toMatchObject({ conversation: 'none' });
    expect(sessionView(session({ state: 'idle' }), sessionViewOf(BUILT_IN_HARNESSES, session({ state: 'idle' })), true)).toMatchObject({ conversation: 'none' });
  });

  it('takes no message for a session that ended before its start gave it an ID, of either harness', () => {
    const view = (patch: Partial<StoredSession>) => sessionView(session(patch), sessionViewOf(BUILT_IN_HARNESSES, session(patch)), true);
    const never = { conversation: 'none', reason: 'The session never started.' };

    expect(view({ harnessRecord: heldRecord(true), state: 'ended', outcome: 'failed', nativeSessionId: null, shortId: null })).toMatchObject(never);
    expect(view({ harness: 'codex', harnessRecord: threadRecord(null), state: 'ended', outcome: 'failed', nativeSessionId: null, shortId: null })).toMatchObject(never);
    // One that started resumes on a message, and one still starting has no ID yet.
    expect(view({ harness: 'codex', harnessRecord: threadRecord(null), state: 'ended', nativeSessionId: 'thread-1' })).toMatchObject({ conversation: 'full' });
    expect(view({ harnessRecord: heldRecord(true), state: 'starting', nativeSessionId: null })).toMatchObject({ conversation: 'full', reason: null });
  });

  it('counts the background work a turn left running, from the state detail of its Stop', () => {
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'running', stateDetail: backgroundDetail({ agents: 2, shells: 1, other: 0 }) }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'running', stateDetail: backgroundDetail({ agents: 2, shells: 1, other: 0 }) })), true).background).toEqual({ agents: 2, shells: 1, other: 0 });
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'running', stateDetail: null }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'running', stateDetail: null })), true).background).toBeNull();
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'idle', stateDetail: null }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'idle', stateDetail: null })), true).background).toBeNull();
  });

  it('carries when a held session waiting on its limit resumes: the reset Claude Code waits for, else the next attempt', () => {
    const limit = { kind: 'usage' as const, window: 'five_hour', resetsAt: NOW + 3_600_000, exact: true, cli: true, message: null, since: NOW, at: NOW, launchId: 'l', attempts: 0, nextAt: NOW + 3_780_000 };

    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'failed', rateLimit: limit }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'failed', rateLimit: limit })), true).limit).toEqual({ until: NOW + 3_600_000, retry: false });
    const attempted = session({ harnessRecord: heldRecord(true), state: 'failed', rateLimit: { ...limit, attempts: 1 } });
    expect(sessionView(attempted, sessionViewOf(BUILT_IN_HARNESSES, attempted), true, false, true).limit).toEqual({ until: NOW + 3_780_000, retry: true });
    // Only while the server continues the session, as not for a work item its turn's failure blocked, and not where its wait times out.
    expect(sessionView(attempted, sessionViewOf(BUILT_IN_HARNESSES, attempted), true).limit).toBeNull();
    const last = session({ harnessRecord: heldRecord(true), state: 'failed', rateLimit: { ...limit, attempts: 6 } });
    expect(sessionView(last, sessionViewOf(BUILT_IN_HARNESSES, last), true, false, true).limit).toBeNull();
    // Claude Code's own wait shows whether or not the server continues it.
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'failed', rateLimit: limit }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'failed', rateLimit: limit })), true, false, false).limit).toEqual({ until: NOW + 3_600_000, retry: false });
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'running', rateLimit: limit }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'running', rateLimit: limit })), true).limit).toBeNull();
    expect(sessionView(session({ state: 'failed', rateLimit: limit }), sessionViewOf(BUILT_IN_HARNESSES, session({ state: 'failed', rateLimit: limit })), true).limit).toBeNull();
    // A harness's throttle is told apart from a usage limit, so the page names it Rate limited.
    expect(sessionView(session({ harnessRecord: heldRecord(true), state: 'failed', rateLimit: { ...limit, kind: 'throttle' } }), sessionViewOf(BUILT_IN_HARNESSES, session({ harnessRecord: heldRecord(true), state: 'failed', rateLimit: { ...limit, kind: 'throttle' } })), true).limit).toEqual({ until: NOW + 3_600_000, retry: false, throttle: true });
  });
});

describe('the Claude conversation poll', () => {
  /** Six busy Code Mode sessions whose screens answer only when the test lets them, with the most screens asked for at once. */
  function busy() {
    const store = migrated.open();
    const waiting: Array<{ session: string; answer: () => void }> = [];
    const asked: string[] = [];
    let open = 0;
    let most = 0;
    const screen = (session: string) => {
      asked.push(session);
      most = Math.max(most, ++open);

      return new Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: null }>((resolve) => {
        waiting.push({ session, answer: () => { open--; resolve({ data: '', cols: 40, rows: 5, rev: 1, keyAt: null }); } });
      });
    };
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => 'k1' });
    const service = declaredAnswers(claudeService({ harnessView: (session) => sessionViewOf(BUILT_IN_HARNESSES, session), activity: new Activity(), store, pageScopes: scopes, pageEvents: pageEventsOf(scopes), projectsDir: join(dir, 'projects'), claudeConfig: join(dir, '.claude.json'), screen: screen as never, input: new FakeHeld(), now: () => NOW, newId: () => '1', log: () => {} }));
    const ticket = store.work.insertTicket({ project: 'p', source: 'adhoc', sourceKey: 'busy', ref: '#busy', sourceId: null, title: 'Busy', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: NOW, lastPolledAt: null, repoRoot: 'D:/w12' } as never);
    const workItem = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: NOW } as never);

    for (let n = 1; n <= 6; n++) {
      store.sessions.insertSession(session({ id: `b${n}`, workItemId: workItem.id, cwd: 'D:/w12', harnessRecord: heldRecord(true), nativeSessionId: `n-b${n}`, state: 'running', startedAt: NOW + n }) as StoredSession);
    }

    return { service, waiting, asked, most: () => most };
  }

  /** Answers each screen as it is asked for until `poll` ends. */
  async function drain(poll: Promise<void>, waiting: Array<{ answer: () => void }>): Promise<void> {
    let done = false;
    void poll.finally(() => (done = true));

    while (!done) {
      waiting.shift()?.answer();
      await new Promise((resolve) => setImmediate(resolve));
    }

    await poll;
  }

  it('reads at most four screens at once and each once when polling six busy Claude sessions', async () => {
    const { service, waiting, asked, most } = busy();
    const poll = service.poll();

    await vi.waitFor(() => expect(asked).toHaveLength(4));
    expect(asked).toEqual(['b1', 'b2', 'b3', 'b4']);
    waiting.shift()!.answer();
    await vi.waitFor(() => expect(asked).toHaveLength(5));
    expect(asked[4]).toBe('b5');

    await drain(poll, waiting);
    expect(asked.sort()).toEqual(['b1', 'b2', 'b3', 'b4', 'b5', 'b6']);
    expect(most()).toBe(4);
  });

  it('skips the next Claude poll while the previous poll is still reading', async () => {
    const { service, waiting, asked } = busy();
    const first = service.poll();

    await vi.waitFor(() => expect(asked).toHaveLength(4));
    await service.poll();
    expect(asked).toHaveLength(4);

    await drain(first, waiting);
    expect(asked).toHaveLength(6);
  });
});

describe('currentSpans', () => {
  it("gives each session the stretches it was the work item's session, from its start and each reply that picked it to the next session's", () => {
    const spans = currentSpans([
      { id: 'setup', startedAt: 100, currents: [100] },
      { id: 'first', startedAt: 200, currents: [200, 400, 600] },
      { id: 'second', startedAt: 300, currents: [300, 500] },
    ]);

    expect(Object.fromEntries(spans)).toEqual({
      setup: [{ from: 100, to: 200 }],
      first: [{ from: 200, to: 300 }, { from: 400, to: 500 }, { from: 600 }],
      second: [{ from: 300, to: 400 }, { from: 500, to: 600 }],
    });
    // A session without its times reads as current from its start.
    expect(Object.fromEntries(currentSpans([{ id: 'only', startedAt: 100 }]))).toEqual({ only: [{ from: 100 }] });
  });
});
