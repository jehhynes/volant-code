import { join } from 'node:path';
import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { timeline } from '../conversation/timelineModel.js';
import { parseQuestions } from '@volant/shared/conversation/questions';
import { html } from './html.js';
import { loadMermaid, startPage } from '../main.js';
import { COMMENT_SETTLE_MS } from '../conversation/interactions.js';
import { GRACE_MS } from '../connection/connection.js';
import { rendered } from './rendered.js';
import { act } from 'preact/test-utils';
import { artifact, FakeSource, listGroup, listRow, message, questionsOf, reply, resizeTo, scope, serverAnswer, session, snoozeForm } from './pageFixtures.js';
import type { MessageView, ReplyView } from '@volant/shared/routes/conversationRoutes';
import type { CardDraft, QuestionsView } from '@volant/shared/routes/questionRoutes';
import { LINK_KINDS } from './linkKinds.js';

describe('the page in use', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let answers: Record<string, { status: number; body: unknown; text?: string; wait?: Promise<void> }>;
  let installed: boolean;

  beforeEach(() => {
    posts = [];
    answers = {};
    installed = false;
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const start = (loadDiagrams: () => Promise<boolean> = async () => false) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const name = Object.keys(answers).find((one) => url.includes(one));
      const answer = name === undefined ? { status: 200, body: serverAnswer(url, init) } : answers[name]!;

      await answer.wait;

      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => answer.text ?? '' } as unknown as Response;
    });
    const mermaid = vi.fn(loadDiagrams);
    const opened: string[] = [];
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await rendered();
  };
  // In `act`, so a component's own state drawn after the click, as a menu's, shows at once.
  const click = async (selector: string) => {
  act(() => root.querySelector<HTMLElement>(selector)!.click());
  await rendered();
};
  /** The panel's text as read: a folded reply's fade is only a glimpse, hidden from screen readers. */
  const shownText = () => {
    const panel = root.querySelector('#panel')!.cloneNode(true) as Element;

    panel.querySelectorAll('.reply-fade-text').forEach((glimpse) => glimpse.remove());
    return panel.textContent;
  };
  /** The items of the last `hello`, whose questions the server sends. */
  let shown: Array<MessageView | ReplyView> = [];
  /** The server's `hello`, with the questions of its items, with what the patch's `questions` gives in their place. */
  const hello = async (source: FakeSource, patch: Record<string, unknown> = {}) => {
    shown = (patch['items'] as Array<MessageView | ReplyView> | undefined) ?? [message('m1', 1), reply('r1', 2, { unread: true, opening: '1. Port? {#port}\n   - A) 1\n   - B) 2', answers: 'm1' })];

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: shown, more: true, state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', stale: null }, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')], unread: 1, voice: { enabled: true, here: false, error: null }, ...patch, questions: { ...questionsOf(shown), ...(patch['questions'] as object | undefined) } });
    await rendered();
  };
  /** A `questions` event for the items of the last `hello`, with what `patch` gives in their place. */
  const emitQuestions = async (source: FakeSource, patch: Partial<QuestionsView>) => {
    source.emit('questions', { questions: { ...questionsOf(shown), ...patch } });
    await rendered();
  };

  it('links an answer and its card both ways, each going to the other and highlighting it', async () => {
    const { page, source } = start();
    const scrolled: string[] = [];
    const asked = '1. Move this work to a Code Mode session? {#move-work-code}\n   - A) Not now, keep it here\n   - B) Yes';

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? this.dataset['id'] ?? '');
    };
    await hello(source, { items: [reply('r1', 2, { opening: asked }), message('m1', 3, { text: '1A' })] });

    const ref = root.querySelector<HTMLButtonElement>('li[data-id="m1"] .bubble > .answer-ref')!;

    expect(ref.textContent).toBe('↳Move this work to a Code Mode session?→ Not now, keep it here');
    await click('li[data-id="m1"] .answer-ref');
    // The answered card is not drawn, so the line goes to the reply that asked.
    expect(root.querySelector('.question-card')).toBeNull();
    expect(scrolled).toEqual(['r1']);
    expect(root.querySelector('li[data-id="r1"]')!.classList.contains('linked')).toBe(true);

    const questions = { sessionId: 's', open: 0, oldest: null, drafts: {} };

    await hello(source, { questions, items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Working on it.' }), message('m1', 4, { text: '[answers]\n- code-mode-session: Move this work to a Code Mode session? → B) Yes', answers: [{ replyId: 'r1', slug: 'move-work-code', letters: ['B'], other: '', via: 'card' }] })] });
    expect(root.querySelector('li[data-id="m1"] .answers-answer')!.textContent).toBe('Yes');
    expect(root.querySelector('li[data-id="m1"] .box')!.textContent).not.toMatch(/\[answers\]|code-mode-session/);
    expect(root.querySelector('.question-card')).toBeNull();
    // An Answers message the transcript does not show leaves its question open on the card, to answer again there.
    await hello(source, { questions, items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Working on it.' }), message('m1', 4, { delivery: 'unconfirmed', text: '[answers]\n- code-mode-session: Move this work to a Code Mode session? → B) Yes', answers: [{ replyId: 'r1', slug: 'move-work-code', letters: ['B'], other: '', via: 'card' }] })] });
    expect(root.querySelector('.question-card .qc-send')).not.toBeNull();
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    page.close();
  });

  it("opens a row's work item at its oldest open card when its waiting questions are pressed, by click or by key", async () => {
    window.innerWidth = 700;

    const { page, source } = start();
    const scrolled: string[] = [];
    const asked = '1. Port? {#port}\n   - A) 1\n   - B) 2';

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };

      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1, harness: { id: 'claude', live: true } }), listRow(2, { questions: 3, harness: { id: 'claude', live: true } })])], questions, items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.', kind: 'aside' })] });
      await click('[data-work-item="1"] .questions');
      await flush();
      expect(scrolled).toEqual(['reply:r1']);
      expect(document.activeElement).toBe(root.querySelector('.question-card.qc'));
      // The row's waiting questions are a keyboard stop with its row, and Enter on them does the same.
      const badge = root.querySelector<HTMLElement>('[data-work-item="1"] .questions')!;

      root.querySelector<HTMLElement>('[data-work-item="1"]')!.focus();
      await rendered();
      expect(badge.tabIndex).toBe(0);
      expect(root.querySelector<HTMLElement>('[data-work-item="2"] .questions')!.tabIndex).toBe(-1);
      badge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await rendered();
      await flush();
      expect(scrolled).toEqual(['reply:r1', 'reply:r1']);
      badge.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      await rendered();
      await flush();
      expect(scrolled).toEqual(['reply:r1', 'reply:r1', 'reply:r1']);
      // With no question open any more, a press opens the work item and goes to no card.
      await emitQuestions(source, { ...questions, open: 0, oldest: null });
      await click('[data-work-item="1"] .questions');
      await flush();
      expect(scrolled).toEqual(['reply:r1', 'reply:r1', 'reply:r1']);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      page.close();
    }
  });

  it("goes to the card waiting in an earlier session of the work item shown, not taking the session left's questions for its own", async () => {
    const { page, source } = start();
    const scrolled: string[] = [];
    const groups = [listGroup('progress', [listRow(1, { questions: 1, questionSession: 's0', harness: { id: 'claude', live: true } })])];
    const target = { ...scope, scopeGen: 4, sessionId: 's0', earlier: true };

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      await hello(source, { groups, items: [reply('r1', 2, { opening: 'Done.' })], questions: { sessionId: 's', open: 0, oldest: null } });
      await click('[data-work-item="1"] .questions');
      // Its scope comes first, the session left's conversation still held.
      source.emit('scope', { scope: target });
      await rendered();
      await flush();
      await hello(source, { groups, scope: target, sessions: [session({ id: 's0' })], items: [reply('r9', 2, { opening: '1. Port? {#port}\n   - A) 1\n   - B) 2' })], questions: { sessionId: 's0', open: 1, oldest: 'reply:r9' } });
      await flush();
      expect(scrolled).toEqual(['reply:r9']);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      page.close();
    }
  });

  it("goes to a child's prompt in the current conversation from another tab when no question of its own is open", async () => {
    window.innerWidth = 700;

    const { page, source } = start();
    const scrolled: string[] = [];
    const waitingSessions = [{ id: 'c1', name: 'Finder', launch: 'l1', permissions: [], requests: [] }];

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['session'] ?? '');
    };

    try {
      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1, questionSession: 'c1', questionsInCurrent: true, harness: { id: 'claude', live: true } })])], sessions: [session({ waitingSessions })], items: [reply('r1', 2, { opening: 'Started a review.' })], questions: { sessionId: 's', open: 0, oldest: null, drafts: {} } });
      root.querySelector<HTMLElement>('[data-action="diff-tab"]')!.click();
      await rendered();
      expect(root.classList.contains('off-conversation')).toBe(true);
      await click('[data-work-item="1"] .questions');
      await flush();
      expect(root.classList.contains('off-conversation')).toBe(false);
      expect(posts.filter((post) => post.url.endsWith('/select')).every((post) => post.body['sessionId'] === undefined)).toBe(true);
      expect(scrolled).toEqual(['c1']);
      expect(root.querySelector('.waiting-session')!.textContent).toContain('Finder waits on you');
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      page.close();
    }
  });

  it("goes to the oldest open card a waiting-questions press asked for once its questions come, though another tab was chosen while they were coming", async () => {
    window.innerWidth = 700;

    const { page, source } = start();
    const scrolled: string[] = [];
    const asked = '1. Port? {#port}\n   - A) 1\n   - B) 2';
    const items = [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.', kind: 'aside' })];

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      // The questions held are another session's: the shown session's have not come yet.
      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1, harness: { id: 'claude', live: true } })])], items, questions: { sessionId: 'earlier' } });
      await click('[data-work-item="1"] .questions');
      await flush();
      expect(scrolled).toEqual([]);
      root.querySelector<HTMLElement>('[data-action="diff-tab"]')!.click();
      await rendered();
      expect(root.classList.contains('off-conversation')).toBe(true);

      await emitQuestions(source, { sessionId: 's' });
      await flush();
      expect(root.classList.contains('off-conversation')).toBe(false);
      expect(scrolled).toEqual(['reply:r1']);
      expect(document.activeElement).toBe(root.querySelector('.question-card.qc'));
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      page.close();
    }
  });

  it('shows the conversation and reads it back to an older card a waiting-questions press goes to, and says so when it cannot', async () => {
    window.innerWidth = 700;

    const { page, source } = start();
    const scrolled: string[] = [];
    const asked = '1. Port? {#port}\n   - A) 1\n   - B) 2';
    // The server's questions come from the whole conversation, the reply before the items the page holds too.
    const questions = questionsOf([reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.', kind: 'aside' })]);

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1, harness: { id: 'claude', live: true } })])], questions, items: [reply('r2', 3, { opening: 'Checking.', kind: 'aside' })], more: true });
      root.querySelector<HTMLElement>('[data-action="diff-tab"]')!.click();
      await rendered();
      expect(root.classList.contains('off-conversation')).toBe(true);
      // A read slower than the jump's wait still ends at the card.
      let answer = (): void => {};

      answers['/history'] = { status: 200, body: { items: [reply('r1', 2, { opening: asked })], more: false }, wait: new Promise<void>((done) => (answer = done)) };
      await click('[data-work-item="1"] .questions');
      await flush();
      await flush();
      const later = Date.now() + 60_000;

      vi.spyOn(Date, 'now').mockReturnValue(later);
      answer();
      await flush();
      await flush();
      await flush();
      expect(root.classList.contains('off-conversation')).toBe(false);
      expect(posts.filter((post) => post.url.includes('/history'))).toHaveLength(1);
      expect(scrolled).toEqual(['reply:r1']);

      // A read the server refuses ends the jump with a warning, and asks no more.
      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1, harness: { id: 'claude', live: true } })])], questions: { ...questions, oldest: 'reply:r0' }, items: [reply('r2', 3, { opening: 'Checking.', kind: 'aside' })], more: true });
      answers['/history'] = { status: 409, body: { error: 'Stale.' } };
      await click('[data-work-item="1"] .questions');
      await flush();
      await flush();
      await flush();
      expect(posts.filter((post) => post.url.includes('/history'))).toHaveLength(2);
      expect(root.querySelector('.toast.toast-danger .toast-text')?.textContent).toBe('Volant Code could not find the reply that asked these questions.');
      expect(scrolled).toEqual(['reply:r1']);

      // So does a read answered in a form the page does not read, here one that says whether there is more in words: the reply it holds is not taken.
      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1, harness: { id: 'claude', live: true } })])], questions, items: [reply('r2', 3, { opening: 'Checking.', kind: 'aside' })], more: true });
      root.querySelector('.toast.toast-danger')?.remove();
      answers['/history'] = { status: 200, body: { items: [reply('r1', 2, { opening: asked })], more: 'no' } };
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await click('[data-work-item="1"] .questions');
      await flush();
      await flush();
      await flush();
      expect(warn.mock.calls).toEqual([['Volant Code: /v1/conversation/history answered in another form: more: Expected true or false.']]);
      warn.mockRestore();
      expect(posts.filter((post) => post.url.includes('/history'))).toHaveLength(3);
      expect(root.querySelector('.toast.toast-danger .toast-text')?.textContent).toBe('Volant Code could not find the reply that asked these questions.');
      expect(scrolled).toEqual(['reply:r1']);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      page.close();
    }
  });

  it("reads back to the reply a typed answer's reference goes to when the page does not hold its reply", async () => {
    const { page, source } = start();
    const scrolled: string[] = [];
    const asked = reply('r1', 2, { opening: '1. Port? {#port}\n   - A) 1\n   - B) 2' });
    const answer = message('m1', 3, { text: '2', answers: [{ replyId: 'r1', slug: 'port', letters: ['B'], other: '', via: 'card' }] });

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? this.dataset['id'] ?? '');
    };

    try {
      await hello(source, { items: [answer], questions: questionsOf([asked, answer]), more: true });
      expect(root.querySelector('.question-card')).toBeNull();
      answers['/history'] = { status: 200, body: { items: [asked], more: false } };
      await click('li[data-id="m1"] [data-target-card]');
      await flush();
      await flush();
      await flush();
      expect(posts.filter((post) => post.url.includes('/history'))).toHaveLength(1);
      expect(scrolled).toEqual(['r1']);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      page.close();
    }
  });

  it('shows how many questions wait over the composer while the answerable card is off screen, and goes to it on a click', async () => {
    window.innerWidth = 700;

    const { page, source } = start();
    const scrolled: string[] = [];
    let cardTop = -500;
    const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const original = Element.prototype.getBoundingClientRect;
    const asked = '1. Port? {#port}\n   - A) 1\n   - B) 2';

    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.id === 'panel' ? rect(0, 400) : this.classList.contains('question-card') ? rect(cardTop, 200) : original.call(this);
    };
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      const chip = () => root.querySelector<HTMLElement>('#composer > .question-waiting');

      await hello(source, { items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.', kind: 'aside' })] });
      expect(chip()!.hidden).toBe(false);
      expect(chip()!.textContent).toBe('1 question waiting');
      await click('#composer .question-waiting');
      expect(scrolled).toEqual(['reply:r1']);
      cardTop = 100;
      root.querySelector('#panel')!.dispatchEvent(new Event('scroll'));
      await rendered();
      expect(chip()!.hidden).toBe(true);
      cardTop = -500;
      root.querySelector('#panel')!.dispatchEvent(new Event('scroll'));
      await rendered();
      expect(chip()!.hidden).toBe(false);
      // On another tab, where the card is not shown, too; a click goes back to it.
      cardTop = 100;
      root.querySelector<HTMLElement>('[data-action="diff-tab"]')!.click();
      await rendered();
      expect(chip()!.hidden).toBe(false);
      await click('#composer .question-waiting');
      expect(root.classList.contains('off-conversation')).toBe(false);
      expect(scrolled).toEqual(['reply:r1', 'reply:r1']);
      expect(chip()!.hidden).toBe(true);
      // The server's count is every open question of the conversation, across cards, and the chip goes to the oldest.
      cardTop = -500;
      await hello(source, { items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.', kind: 'aside' })], questions: { sessionId: 's', open: 3, oldest: 'reply:r1', drafts: {} } });
      expect(chip()!.textContent).toBe('3 questions waiting');
      await emitQuestions(source, { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} });
      expect(chip()!.textContent).toBe('2 questions waiting');
      // New session covers the conversation, so the chip hides; it shows again back on the work item.
      await click('[data-action="list-new-session"]');
      expect(chip()!.hidden).toBe(true);
      await click('#list .row[data-work-item="1"]');
      await flush();
      expect(chip()!.hidden).toBe(false);
      // Another session's questions change nothing.
      await emitQuestions(source, { sessionId: 'other', open: 9, oldest: 'reply:x', drafts: {} });
      expect(chip()!.textContent).toBe('2 questions waiting');
      // An answered card does not count. A later reply leaves an unanswered card open.
      await hello(source, { items: [reply('r1', 2, { opening: asked }), message('m1', 3, { text: '1B' })] });
      expect(chip()!.hidden).toBe(true);
      await hello(source, { items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.' })] });
      expect(chip()!.hidden).toBe(false);
      await hello(source, { items: [reply('r1', 2, { opening: asked })], sessions: [session({ conversation: 'read-only' })] });
      expect(chip()!.hidden).toBe(true);
    } finally {
      // Own properties shadow Element.prototype's, which other tests stub.
      delete (HTMLElement.prototype as Partial<HTMLElement>).getBoundingClientRect;
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      resizeTo(1024);
      await rendered();
      page.close();
    }
  });

  it('draws the cards carried past retention in a Still open section at the top, answers them as any card, and the chip goes there', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const scrolled: string[] = [];
    const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const original = Element.prototype.getBoundingClientRect;

    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.id === 'panel' ? rect(0, 400) : this.classList.contains('question-card') ? rect(-500, 200) : original.call(this);
    };
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      const { page, source } = start();
      const asked = '1. **Port.** Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
      const gone = parseQuestions(asked).map((question) => ({ key: `reply:gone#${question.slug}`, card: 'reply:gone', replyId: 'gone', question, state: 'open' as const, answer: null, reason: null, replacedBy: null }));
      const items = [reply('r9', 9, { opening: 'Step.', kind: 'aside' })];
      const questions = questionsOf(items, { carried: gone });
      const section = () => root.querySelector('#panel .still-open');
      const step = () => section()!.querySelector('.question-card')!.getAttribute('data-step');

      await hello(source, { items, questions });
      expect(section()!.querySelector('.still-open-title')!.textContent).toBe('Still open');
      // The section comes before the timeline, which draws no card for these questions.
      expect(section()!.compareDocumentPosition(root.querySelector('.timeline')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(root.querySelectorAll('.timeline .question-card')).toHaveLength(0);
      expect(section()!.querySelector('.question-card')!.getAttribute('data-card-key')).toBe('reply:gone');
      expect(section()!.querySelectorAll('.qc-tab')).toHaveLength(2);

      // The chip goes to the carried card.
      const chip = root.querySelector<HTMLElement>('#composer > .question-waiting')!;

      expect(chip.hidden).toBe(false);
      expect(chip.textContent).toBe('2 questions waiting');
      await click('#composer .question-waiting');
      expect(scrolled).toEqual(['reply:gone']);

      // One question at a time, with the draft on the server.
      await click('.still-open .qc-option[data-letter="B"]');
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).at(-1)?.body).toMatchObject({ sessionId: 's', card: 'reply:gone', draft: { step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: null } } } });
      expect(step()).toBe('keep-route');
      expect(section()!.querySelector('textarea.qc-comment')).not.toBeNull();

      // Answered in part, as by a typed message, the card stays with its open question and the answered one as a line; the X dismisses what is open.
      const answered = { ...gone[0]!, state: 'answered' as const, answer: { messageId: 'm10', letters: ['B'], other: '', via: 'card' as const, sending: false } };

      await emitQuestions(source, questionsOf(items, { carried: [answered, gone[1]!] }));
      expect(step()).toBe('keep-route');
      expect(section()!.querySelector('.question-card .closed-questions > summary')!.textContent).toBe('1 question answered');
      await click('.still-open .qc-dismiss');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.find((post) => post.url.endsWith('/card-dismiss'))?.body).toMatchObject({ sessionId: 's', card: 'reply:gone', slug: 'keep-route' });

      // Settled, or withdrawn, it leaves the section, and the chip with it.
      await emitQuestions(source, questionsOf(items));
      expect(section()).toBeNull();
      expect(chip.hidden).toBe(true);

      // Answered by a message the page holds, it is not in the section.
      const answeredAll = [...items, message('m10', 10, { text: '[answers]', answers: [{ replyId: 'gone', slug: 'port-choice', letters: ['A'], other: '', via: 'card' }, { replyId: 'gone', slug: 'keep-route', letters: ['B'], other: '', via: 'card' }] })];

      await hello(source, { items: answeredAll, questions: questionsOf(answeredAll, { carried: gone }) });
      expect(section()).toBeNull();

      // A reply the page still holds keeps its card under it, once.
      await hello(source, { items: [reply('gone', 1, { opening: asked }), ...items], questions });
      expect(section()).toBeNull();
      expect(root.querySelectorAll('.question-card')).toHaveLength(1);
      expect(root.querySelector('li[data-id="gone"] .question-card')).not.toBeNull();

      // A typed "B" that answered nothing leaves the question open, and the answer the server links to a question is shown with its message.
      const typed = [message('m8', 8, { text: 'B' }), ...items, message('m11', 11, { text: '[answers]\n- port-choice: Which port? → A) 1', answers: [{ replyId: 'gone', slug: 'port-choice', letters: ['A'], other: '', via: 'card' }] })];

      await hello(source, { items: typed, questions: questionsOf(typed, { carried: gone }) });
      expect(step()).toBe('keep-route');
      expect(root.querySelector('li[data-id="m11"] .answers-answer')!.textContent).toBe('1');

      // A session that cannot take answers shows the card locked, as under a reply.
      await hello(source, { items, questions, sessions: [session({ conversation: 'read-only' })] });
      expect(section()!.querySelector<HTMLButtonElement>('.qc-option')!.disabled).toBe(true);

      // Send posts both questions, the blank one to skip.
      await hello(source, { items, questions });
      await click('.still-open .qc-send');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([{ card: 'reply:gone', slug: 'port-choice', letters: ['B'], other: '' }, { card: 'reply:gone', slug: 'keep-route', letters: [], other: '' }]);
      page.close();
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).getBoundingClientRect;
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      vi.useRealTimers();
    }
  });

  it('steps through a card one question at a time, keeps its draft on the server, and sends the picks for the server to write, showing a refusal on the card', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { page, source } = start();
      const asked = '1. **Port.** Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
      const questions = { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} };
      const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body['draft']);
      const step = () => root.querySelector('.question-card')!.getAttribute('data-step');

      await hello(source, { items: [reply('r1', 2, { opening: asked })], questions });
      expect([...root.querySelectorAll('.qc-tab')].map((tab) => tab.textContent)).toEqual(['Port', 'Question 2']);
      await click('.qc-option[data-letter="B"]');
      // A pick goes on to the next question; the last one's stays, and nothing is sent. A double click's second click picks nothing there.
      expect(step()).toBe('keep-route');
      root.querySelector('.qc-option[data-letter="B"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
      await rendered();
      expect(drafts().at(-1)).toEqual({ step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: null } } });
      await click('.qc-option[data-letter="A"]');
      expect(step()).toBe('keep-route');
      await click('.qc-option[data-letter="A"]');
      expect(posts.some((post) => post.url.endsWith('/send'))).toBe(false);
      expect(root.querySelector('.qc-send')!.textContent).toBe('Send 1, skip 1');
      await click('.qc-tab[data-slug="port-choice"]');
      expect(step()).toBe('port-choice');
      expect(root.querySelector('[data-letter="B"]')!.getAttribute('aria-checked')).toBe('true');
      // Dropping the pick stays; picking again goes on.
      await click('.qc-option[data-letter="B"]');
      expect(step()).toBe('port-choice');
      await click('.qc-option[data-letter="B"]');
      expect(step()).toBe('keep-route');
      // The Comment field's text reaches the server once the typing pauses.
      const other = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

      other.value = 'keep it, for now';
      other.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      expect(drafts().at(-1)).toEqual({ step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: null }, 'keep-route': { letters: [], other: 'keep it, for now' } } });

      // The server's draft, as another device changed it, shows once the server has carried this page's last draft back to it.
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': drafts().at(-1) as CardDraft } });
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': { step: 'keep-route', picks: { 'port-choice': { letters: ['A'], other: null }, 'keep-route': { letters: ['A'], other: null } } } } });
      expect(root.querySelector('[data-letter="A"]')!.getAttribute('aria-checked')).toBe('true');
      expect(root.querySelector('.qc-send')!.textContent).toBe('Send 2 answers');

      answers['/send'] = { status: 409, body: { error: 'That question was withdrawn.' } };
      await click('.qc-send');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.find((post) => post.url.endsWith('/send'))?.body).toMatchObject({ sessionId: 's', launch: 'L', scopeGen: 3, answers: [{ card: 'reply:r1', slug: 'port-choice', letters: ['A'], other: '' }, { card: 'reply:r1', slug: 'keep-route', letters: ['A'], other: '' }] });
      expect(posts.find((post) => post.url.endsWith('/send'))?.body).not.toHaveProperty('text');
      expect(root.querySelector('.qc-error')!.textContent).toBe('That question was withdrawn.');
      expect(root.querySelector<HTMLButtonElement>('.qc-send')!.disabled).toBe(false);

      // The X dismisses each open question; one whose answer was lost is tried again with the same opId.
      const dismissals = () => posts.filter((post) => post.url.endsWith('/card-dismiss')).map((post) => post.body);

      answers['/card-dismiss'] = { status: 503, body: { error: 'The server is restarting onto a new build; try again in a few seconds.' } };
      await click('.qc-dismiss');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(dismissals()).toEqual([expect.objectContaining({ sessionId: 's', card: 'reply:r1', slug: 'port-choice', scopeGen: 3, opId: expect.stringMatching(/./) })]);
      answers['/card-dismiss'] = { status: 200, body: { done: true } };
      await vi.advanceTimersByTimeAsync(5_000);
      await rendered();
      expect(dismissals().map((body) => body['slug'])).toEqual(['port-choice', 'port-choice', 'keep-route']);
      expect(dismissals()[1]!['opId']).toBe(dismissals()[0]!['opId']);

      // A dismissal the server refuses shows its reason on the card and ends there; another dismissal is another operation.
      answers['/card-dismiss'] = { status: 409, body: { error: 'That question was dismissed.' } };
      await click('.qc-dismiss');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(root.querySelector('.qc-error')!.textContent).toBe('That question was dismissed.');
      expect(dismissals()).toHaveLength(4);
      expect(dismissals()[3]!['opId']).not.toBe(dismissals()[0]!['opId']);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips a question by going on with it blank, to come back to until Send, which posts the blank ones as skipped', async () => {
    const { page, source } = start();
    const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove\n3. Which color? {#color-choice}\n   - A) Red\n   - B) Blue';
    const step = () => root.querySelector('.question-card')!.getAttribute('data-step');

    await hello(source, { items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 3, oldest: 'reply:r1', drafts: {} } });
    await click('.qc-skip');
    expect(step()).toBe('keep-route');
    await click('.qc-skip');
    expect(step()).toBe('color-choice');
    expect(root.querySelectorAll('.qc-tab')).toHaveLength(3);
    expect(root.querySelector('.qc-send')!.textContent).toBe('Skip all 3');
    // Back to the first one skipped, which takes its answer.
    await click('.qc-tab[data-slug="port-choice"]');
    await click('.qc-option[data-letter="B"]');
    await click('.qc-tab[data-slug="color-choice"]');
    expect(root.querySelector('.qc-send')!.textContent).toBe('Send 1, skip 2');
    expect(posts.some((post) => /\/(card-dismiss|send)$/.test(post.url))).toBe(false);
    await click('.qc-send');
    expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([
      { card: 'reply:r1', slug: 'port-choice', letters: ['B'], other: '' },
      { card: 'reply:r1', slug: 'keep-route', letters: [], other: '' },
      { card: 'reply:r1', slug: 'color-choice', letters: [], other: '' },
    ]);
    // The card closes at once, before the server answers, with the blank ones skipped.
    expect(root.querySelector('.closed-questions summary')?.textContent).toBe('3 questions closed · 1 answered, 2 skipped');
    page.close();
  });

  it('answers skipped questions later: Answer opens them, Close folds them back, and Send posts those answered', async () => {
    const { page, source } = start();
    const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
    const skip = message('m3', 3, { text: '[answers]', answers: ['port-choice', 'keep-route'].map((slug) => ({ replyId: 'r1', slug, letters: [], other: '', via: 'card' as const, dismissed: true })) });
    const items = [reply('r1', 2, { opening: asked }), skip];
    const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body['draft']);
    const closed = () => [root.querySelector('.question-card'), root.querySelector('.closed-questions > summary')?.textContent];
    const shows = (draft: CardDraft, given = items) => emitQuestions(source, questionsOf(given, { drafts: { 'reply:r1': draft } }));

    await hello(source, { items, questions: questionsOf(items) });
    expect(closed()).toEqual([null, '2 questions skipped']);
    await click('.qc-reopen');
    expect(root.querySelectorAll('.qc-tab')).toHaveLength(2);
    expect(drafts()).toEqual([{ step: null, picks: {}, reopened: true }]);
    expect(root.querySelector<HTMLElement>('#composer .question-waiting')?.hidden ?? true).toBe(true);
    await click('.qc-dismiss');
    expect(closed()).toEqual([null, '2 questions skipped']);
    expect(drafts().at(-1)).toEqual({ step: null, picks: {}, reopened: false });
    await shows({ step: null, picks: {}, reopened: false });

    // Opened again on another page, it opens here, and folded back there, it folds here and is not opened again from this device's copy.
    await shows({ step: 'keep-route', picks: {}, reopened: true });
    expect(root.querySelector('.question-card')!.getAttribute('data-step')).toBe('keep-route');
    await shows({ step: null, picks: {}, reopened: false });
    expect(closed()).toEqual([null, '2 questions skipped']);
    expect(drafts()).toHaveLength(2);

    await click('.qc-reopen');
    await click('.qc-option[data-letter="B"]');
    const draft = { step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: null } }, reopened: true };

    expect(drafts().at(-1)).toEqual(draft);
    await shows(draft);
    // A restarted server holds no draft: this device gives it back, and the card stays open.
    const before = drafts().length;

    await emitQuestions(source, questionsOf(items));
    expect(drafts().slice(before)).toEqual([draft]);
    await shows(draft);

    const sent = { replyId: 'r1', slug: 'port-choice', letters: ['B'], other: '', via: 'card' as const };
    const text = '[answers]\n- port-choice: Which port? → B) 2';

    answers['/send'] = { status: 200, body: { message: message('m4', 4, { text, delivery: 'open' }) } };
    await click('.qc-send');
    expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([{ card: 'reply:r1', slug: 'port-choice', letters: ['B'], other: '' }]);
    expect(closed()).toEqual([null, '2 questions closed · 1 answered, 1 skipped']);

    // Not sent, it is open again with its pick; sent, it folds, and Answer offers the one still skipped.
    const sending = [...items, message('m4', 4, { text, delivery: 'open', answers: [sent] })];

    source.emit('message', { message: sending[2] });
    await shows(draft, sending);
    expect([...closed(), root.querySelector('.qc-reopen')]).toEqual([null, '2 questions closed · 1 answered, 1 skipped', null]);
    source.emit('message', { message: { ...sending[2], delivery: 'not-sent', error: 'The session ended.' } });
    await shows(draft);
    await click('.qc-tab[data-slug="port-choice"]');
    expect(root.querySelector('.qc-option[data-letter="B"]')!.getAttribute('aria-checked')).toBe('true');
    await shows({ ...draft, step: 'port-choice' });
    // Sent, the server drops the draft; if the transcript then never shows the message, the question is skipped again, to answer afresh.
    source.emit('message', { message: { ...sending[2], delivery: 'sent' } });
    await emitQuestions(source, questionsOf([...items, message('m4', 4, { text, answers: [sent] })]));
    expect(closed()).toEqual([null, '2 questions closed · 1 answered, 1 skipped']);
    source.emit('message', { message: { ...sending[2], delivery: 'unconfirmed' } });
    await emitQuestions(source, questionsOf([...items, message('m4', 4, { text, delivery: 'unconfirmed', answers: [sent] })]));
    expect(closed()).toEqual([null, '2 questions skipped']);
    expect(root.querySelector('.qc-reopen')).not.toBeNull();
    page.close();
  });

  it('stays on a question that takes several options while they are picked', async () => {
    const { source } = start();
    const asked = '1. Which checks? Select all that apply. {#commit-checks}\n   - A) Unit\n   - B) Lint\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';

    await hello(source, { items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} } });
    await click('.qc-option[data-letter="A"]');
    await click('.qc-option[data-letter="B"]');
    expect(root.querySelector('.question-card')!.getAttribute('data-step')).toBe('commit-checks');
    expect(root.querySelectorAll('.qc-option[aria-checked="true"]')).toHaveLength(2);
  });

  it('sends a pick with a comment, and a comment typed just before a pick, Next or Send, never waiting for the pause', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { page, source } = start();
      const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
      const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body['draft']);
      const type = async (text: string) => {
        const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        await rendered();
      };

      await hello(source, { items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} } });
      // A comment typed, then at once a pick: the pick's draft carries the comment.
      await type('unless 2 is taken');
      await click('.qc-option[data-letter="A"]');
      expect(drafts().at(-1)).toEqual({ step: 'keep-route', picks: { 'port-choice': { letters: ['A'], other: 'unless 2 is taken' } } });
      await click('.qc-tab[data-slug="port-choice"]');
      // Picking the picked option again drops it and leaves the comment as the answer.
      await click('.qc-option[data-letter="A"]');
      expect(root.querySelector('[data-letter="A"]')!.getAttribute('aria-checked')).toBe('false');
      expect(root.querySelector<HTMLButtonElement>('.qc-next')!.disabled).toBe(false);
      // A comment alone enables Next at once, before the typing pauses.
      await type('');
      expect(root.querySelector<HTMLButtonElement>('.qc-next')!.disabled).toBe(true);
      await type('either');
      expect(root.querySelector<HTMLButtonElement>('.qc-next')!.disabled).toBe(false);
      await click('.qc-option[data-letter="B"]');
      await click('.qc-tab[data-slug="port-choice"]');
      // Next straight after typing carries the newest comment.
      await type('unless it is taken');
      await click('.qc-next');
      expect(drafts().at(-1)).toEqual({ step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: 'unless it is taken' } } });
      // Send counts a comment typed alone at once.
      expect(root.querySelector('.qc-send')!.textContent).toBe('Send 1, skip 1');
      await type('next week');
      expect(root.querySelector('.qc-send')!.textContent).toBe('Send 2 answers');
      await click('.qc-option[data-letter="B"]');
      await click('.qc-send');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([
        { card: 'reply:r1', slug: 'port-choice', letters: ['B'], other: 'unless it is taken' },
        { card: 'reply:r1', slug: 'keep-route', letters: ['B'], other: 'next week' },
      ]);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('dismisses every open question of a card from its X, those past the first four too, one after another up to one the server refuses', async () => {
    const { source } = start();
    const slugs = Array.from({ length: 5 }, (_, index) => `question-${index + 1}`);
    const asked = slugs.map((slug, index) => `${index + 1}. Question ${index + 1}? {#${slug}}\n   - A) x\n   - B) y`).join('\n');
    const dismissed = () => posts.filter((post) => post.url.endsWith('/card-dismiss')).map((post) => post.body);
    const settled = async () => {
      for (let round = 0; round < 10; round += 1) await rendered();
    };

    await hello(source, { items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 5, oldest: 'reply:r1', drafts: {} } });
    answers['/card-dismiss'] = { status: 200, body: { done: true } };
    await click('.qc-dismiss');
    await settled();
    expect(dismissed().map((body) => body['slug'])).toEqual(slugs);
    expect(new Set(dismissed().map((body) => body['opId'])).size).toBe(5);

    posts.length = 0;
    answers['/card-dismiss'] = { status: 409, body: { error: 'That question was withdrawn.' } };
    await click('.qc-dismiss');
    await settled();
    expect(dismissed().map((body) => body['slug'])).toEqual(['question-1']);
    expect(root.querySelector('.qc-error')!.textContent).toBe('That question was withdrawn.');
  });

  it('sends on Enter from an earlier question once every question has its answer', async () => {
    const { source } = start();
    const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';

    await hello(source, { items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} } });
    await click('.qc-option[data-letter="A"]');
    await click('.qc-option[data-letter="A"]');
    await click('.qc-tab[data-slug="port-choice"]');
    act(() => void root.querySelector('.question-card')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await rendered();
    expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toHaveLength(2);
  });

  it("closes the page's menus, not its sheets, when its window loses the focus, as to a press in a website's frame", async () => {
    const { page, source } = start();
    const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2';
    const actions = [{ id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Fix it') }];
    const blur = async () => {
      const result = window.dispatchEvent(new Event('blur'));

      await rendered();
      return result;
    };

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions })])], items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} } });
    for (const [opener, menu] of [['button.actions', '.actions-menu'], ['button.picker', '.conversation-menu'], ['.more-actions', '.more-menu']]) {
      // The list header's More menu is its component's state, drawn after the event.
      await click(opener!);
      expect(root.querySelector(menu!)).not.toBeNull();
      await act(async () => void (await blur()));
      expect(root.querySelector(menu!)).toBeNull();
    }

    // The composer's file list too.
    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    answers['/files'] = { status: 200, body: { files: [{ path: 'src/a.ts', dir: false }] } };
    input.value = '@a';
    input.setSelectionRange(2, 2);
    input.dispatchEvent(new Event('input'));
    await rendered();
    await flush();
    await flush();
    expect(root.querySelector<HTMLElement>('.composer-menu')!.hidden).toBe(false);
    await blur();
    expect(root.querySelector<HTMLElement>('.composer-menu')!.hidden).toBe(true);

    await click('button.actions');
    await click('.actions-menu [data-id="snooze"]');
    await blur();
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Snooze');
    expect(root.querySelector('.dialog-subtitle')!.textContent).toBe('Fix it');
    page.close();
  });

  it('sizes a menu to the room below its button, and keeps its scroll over a redraw', async () => {
    const { page, source } = start();
    const actions = [{ id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Fix it') }];
    const rect = (top: number, height: number) => ({ left: 300, right: 340, top, bottom: top + height, width: 40, height, x: 300, y: top, toJSON: () => ({}) }) as DOMRect;
    const isMenu = (node: Element) => node.classList.contains('actions-menu');

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions })])] });
    // A phone on its side, 393 px tall: the button's bottom at 52 px, and 600 px of rows, which a browser draws 2 px under it.
    Object.defineProperty(document.documentElement, 'clientWidth', { value: 852, configurable: true });
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 393, configurable: true });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('actions-anchor') ? rect(8, 44) : isMenu(this) ? rect(54, 600) : rect(0, 0);
    });
    onTestFinished(() => {
      delete (document.documentElement as { clientWidth?: number }).clientWidth;
      delete (document.documentElement as { clientHeight?: number }).clientHeight;
    });

    await click('button.actions');
    const menu = root.querySelector<HTMLElement>('.actions-menu')!;

    // All 331 px below the button, less the 8 px margin, not a share of the height.
    expect(menu.style.maxHeight).toBe('331px');
    menu.scrollTop = 100;
    menu.dispatchEvent(new Event('scroll'));
    await rendered();
    // A redraw for the stream keeps where it was scrolled to.
    source.emit('session', { session: session() });
    await rendered();
    expect(root.querySelector('.actions-menu')).toBe(menu);
    expect(menu.scrollTop).toBe(100);
    page.close();
  });

  it('answers a card from the keyboard: numbers pick by place, arrows move between options, Enter goes on and sends, Backspace goes back', async () => {
    const { page, source } = start();
    const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
    const key = async (name: string, target: Element = root.querySelector('.question-card')!) => {
      const result = target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));

      await rendered();
      return result;
    };
    const step = () => root.querySelector('.question-card')!.getAttribute('data-step');

    await hello(source, { items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} } });
    // Letters no longer pick; the second option is 2.
    await key('b');
    expect(root.querySelector('[data-letter="B"]')!.getAttribute('aria-checked')).toBe('false');
    await key('2');
    expect(step()).toBe('keep-route');
    await key('Backspace');
    expect(root.querySelector('[data-letter="B"]')!.getAttribute('aria-checked')).toBe('true');
    await key('9');
    expect(root.querySelector('[data-letter="B"]')!.getAttribute('aria-checked')).toBe('true');
    // Down and Up move the focus between the options, stopping at the ends.
    await key('ArrowDown');
    expect(document.activeElement?.getAttribute('data-letter')).toBe('A');
    await key('ArrowDown', document.activeElement!);
    await key('ArrowDown', document.activeElement!);
    expect(document.activeElement?.getAttribute('data-letter')).toBe('B');
    await key('ArrowUp', document.activeElement!);
    expect(document.activeElement?.getAttribute('data-letter')).toBe('A');
    await key('Enter');
    expect(step()).toBe('keep-route');
    await key('Backspace');
    expect(step()).toBe('port-choice');
    await key('Enter');
    // Keys typed in the Comment field are its text, not picks; Shift+Enter there adds a line.
    expect((await key('1', root.querySelector('textarea.qc-comment')!))).toBe(true);
    expect(root.querySelector('textarea.qc-comment')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))).toBe(true);
    expect(step()).toBe('keep-route');
    root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!.value = 'later';
    root.querySelector('textarea.qc-comment')!.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    await key('Enter', root.querySelector('textarea.qc-comment')!);
    await flush();
    expect(posts.find((post) => post.url.endsWith('/send'))?.body).toMatchObject({ answers: [{ slug: 'port-choice', letters: ['B'] }, { slug: 'keep-route', letters: [], other: 'later' }] });
    page.close();
  });

  it('keeps Other text typed before the pause through a questions event, waits for each card on its own, and sends it to the conversation it was typed in', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { page, source } = start();
      const questions = { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} };
      const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body);
      const field = (card: string) => root.querySelector<HTMLTextAreaElement>(`.question-card[data-card="${card}"] textarea.qc-comment`)!;
      const type = async (card: string, text: string) => {
        field(card).value = text;
        field(card).dispatchEvent(new Event('input', { bubbles: true }));
        await rendered();
      };

      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' }), reply('r2', 3, { opening: '1. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      posts = [];

      await type('reply:r1', 'first');
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS / 2);
      await rendered();
      // Typing in another card leaves this one's pause running.
      await type('reply:r2', 'second');
      // The server's older draft, as another device last sent it, does not take the place of the text not sent yet.
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': { step: 'port-choice', picks: { 'port-choice': { letters: ['A'], other: null } } } } });
      expect(field('reply:r1').value).toBe('first');
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS / 2);
      await rendered();
      expect(drafts()).toEqual([expect.objectContaining({ sessionId: 's', scopeGen: 3, card: 'reply:r1', draft: { step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'first' } } } })]);
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS / 2);
      await rendered();
      expect(drafts().map((one) => [one['card'], (one['draft'] as { picks: Record<string, { other: string }> }).picks])).toEqual([
        ['reply:r1', { 'port-choice': { letters: [], other: 'first' } }],
        ['reply:r2', { 'keep-route': { letters: [], other: 'second' } }],
      ]);

      // Opening another work item first sends the text still waiting to the conversation it was typed in, and nothing follows after the pause.
      posts = [];
      await type('reply:r1', 'third');
      await click('#list [data-work-item="2"]');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      // The composer's own report may come between; the card's text goes before the select.
      expect(posts.map((post) => post.url.split('/').at(-1)).filter((name) => name !== 'composer' && name !== 'subagents')).toEqual(['card-draft', 'select']);
      expect(drafts()[0]).toMatchObject({ sessionId: 's', scopeGen: 3, card: 'reply:r1', draft: { picks: { 'port-choice': { other: 'third' } } } });
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      expect(drafts()).toHaveLength(1);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs a row-menu opening action at once from the phone list while a card comment is still being sent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      history.replaceState(null, '', '#w=1');
      const { page, source } = start();
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      let release = (): void => {};

      await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', history: { ticketId: 1, key: 'gh 1' }, opens: [{ label: 'Open report', icon: 'file', artifact: 'chat/report.md' }] })])], items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], artifacts: [artifact('chat/report.md', 'markdown', 'md')], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(root.classList.contains('listing')).toBe(false);
      // A comment typed in the card, still in its pause, and then Back to the list: the work item stays shown behind it.
      const field = root.querySelector<HTMLTextAreaElement>('.question-card[data-card="reply:r1"] textarea.qc-comment')!;

      field.value = 'later';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await click('.header > button.back-toggle');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(root.classList.contains('listing')).toBe(true);

      // The comment's send waits; History from the row's menu brings the work item forward on its History tab at once.
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>((done) => (release = done)) };
      const menu = async () => {
  act(() => void root.querySelector('.row[data-row="item:1"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true })));
  await rendered();
};

      await menu();
      await click('.row-menu [data-action="row-history"]');
      const onHistory = () => [root.classList.contains('listing'), root.querySelector('.tabs [data-tab="history"]')?.getAttribute('aria-selected')];

      expect(posts.some((post) => post.url.endsWith('/card-draft'))).toBe(true);
      expect(onHistory()).toEqual([false, 'true']);
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(onHistory()).toEqual([false, 'true']);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the newest Other text through a questions event from before the server took it, so Send sends it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { page, source } = start();
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const field = () => root.querySelector<HTMLTextAreaElement>('.question-card[data-card="reply:r1"] textarea.qc-comment')!;
      const older = { step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'older' } } };

      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      field().value = 'newest';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).at(-1)?.body['draft']).toEqual({ step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'newest' } } });

      // The server answered; events it sent before it took the draft arrive after, with an older draft or none.
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': older } });
      expect(field().value).toBe('newest');
      await emitQuestions(source, { ...questions, drafts: {} });
      expect(field().value).toBe('newest');
      await click('.qc-send');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([{ card: 'reply:r1', slug: 'port-choice', letters: [], other: 'newest' }]);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows another device\'s draft once its own is carried back, whatever order the answers and events come in, and opens the work item chosen last', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { page, source } = start();
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const field = () => root.querySelector<HTMLTextAreaElement>('.question-card[data-card="reply:r1"] textarea.qc-comment')!;
      const draft = (other: string) => ({ step: 'port-choice', picks: { 'port-choice': { letters: [], other } } });
      // Another device picks B.
      const picked = { step: 'port-choice', picks: { 'port-choice': { letters: ['B'], other: null } } };
      const chose = () => root.querySelector('.question-card[data-card="reply:r1"] [data-letter="B"]')!.getAttribute('aria-checked');
      const type = async (text: string) => {
        field().value = text;
        field().dispatchEvent(new Event('input', { bubbles: true }));
        await rendered();
        await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
        await rendered();
      };
      const held = () => {
        let release = (): void => {};
        const wait = new Promise<void>((resolve) => (release = resolve));

        return { wait, release };
      };

      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();

      // Its own draft carried back, then another device's, both before the server's answer: the other device's shows once the answer comes.
      let slow = held();

      answers['/card-draft'] = { status: 200, body: { done: true }, wait: slow.wait };
      await type('mine');
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': draft('mine') } });
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': picked } });
      expect(field().value).toBe('mine');
      expect(chose()).toBe('false');
      slow.release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(chose()).toBe('true');

      // An older draft refused after the newest was carried back changes nothing.
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      slow = held();
      answers['/card-draft'] = { status: 409, body: { error: 'x' }, wait: slow.wait };
      await type('first');
      answers['/card-draft'] = { status: 200, body: { done: true } };
      await type('second');
      // The comment keeps the other device's pick beside it.
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': { step: 'port-choice', picks: { 'port-choice': { letters: ['B'], other: 'second' } } } } });
      slow.release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(field().value).toBe('second');
      expect(chose()).toBe('true');
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': { step: 'port-choice', picks: { 'port-choice': { letters: ['A'], other: null } } } } });
      expect(root.querySelector('.question-card[data-card="reply:r1"] [data-letter="A"]')!.getAttribute('aria-checked')).toBe('true');

      // A work item chosen while Other text is on its way wins over one chosen before it.
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      slow = held();
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: slow.wait };
      field().value = 'leaving';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      posts = [];
      await click('#list [data-work-item="2"]');
      await click('#list [data-work-item="1"]');
      slow.release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => (post.body['draft'] as ReturnType<typeof draft>).picks['port-choice'].other)).toEqual(['leaving']);
      expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).not.toContain(2);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('trusts a matching questions event for a draft whose answer never came, so another device\'s draft still shows', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      let release = () => {};
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => release = done) };
      const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field.value = 'acknowledged';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      const mine = { step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'acknowledged' } } };
      const other = { step: 'port-choice', picks: { 'port-choice': { letters: ['B'], other: null } } };
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': mine } });
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': other } });
      await vi.advanceTimersByTimeAsync(20_000);
      await rendered();
      release();
      expect(root.querySelector('.question-card [data-letter="B"]')!.getAttribute('aria-checked')).toBe('true');
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it('sends Other text at the scope generation the same session is shown at after a reconnect, and keeps it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const items = [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })];
      await hello(source, { items, questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      const field = () => root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field().value = 'keep across reconnect';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      // The stream reconnects and the server shows the same session at a new scope generation before the typing pauses.
      await hello(source, { key: 'reconnected', items, questions, scope: { ...scope, scopeGen: 1 } });
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).at(-1)?.body).toMatchObject({ sessionId: 's', scopeGen: 1, draft: { picks: { 'port-choice': { other: 'keep across reconnect' } } } });
      expect(field()?.value).toBe('keep across reconnect');
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it("keeps a card's picks, comment and question through a server restart and a reload onto the new build, and gives them back to the server", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let { page, source } = start();

    try {
      const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
      const items = [reply('r1', 2, { opening: asked })];
      const empty = { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} };
      const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body['draft']);
      const picked = () => [...root.querySelectorAll('.qc-option[aria-checked="true"]')].map((one) => one.getAttribute('data-letter'));
      const step = () => root.querySelector('.question-card')!.getAttribute('data-step');
      const comment = () => root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!.value;

      await hello(source, { items, questions: empty });
      await click('.qc-option[data-letter="B"]');
      root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!.value = 'only on weekdays';
      root.querySelector('textarea.qc-comment')!.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();

      const held = drafts().at(-1) as CardDraft;

      expect(held).toEqual({ step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: null }, 'keep-route': { letters: [], other: 'only on weekdays' } } });
      // The server carries the draft back, so the card shows the server's draft.
      await emitQuestions(source, { ...empty, drafts: { 'reply:r1': held } });

      // The server restarts onto a new build, past the grace period: it holds no drafts, and the page's new stream says hello again.
      source.emit('error', {});
      await vi.advanceTimersByTimeAsync(GRACE_MS);
      await rendered();
      expect(root.querySelector('.conn-banner')).not.toBeNull();
      posts.length = 0;
      source = FakeSource.last!;
      await hello(source, { key: 'restarted', items, questions: empty });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect([step(), comment()]).toEqual(['keep-route', 'only on weekdays']);
      expect(drafts()).toEqual([held]);

      // Update ready's Reload: a new page on this device, while the server has not heard the draft again.
      page.close();
      posts.length = 0;
      ({ page, source } = start());
      await hello(source, { items, questions: empty });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect([step(), comment()]).toEqual(['keep-route', 'only on weekdays']);
      await click('.qc-tab[data-slug="port-choice"]');
      expect(picked()).toEqual(['B']);
      expect(drafts()[0]).toEqual(held);

      // A draft the server holds wins over the one kept here, as another device's.
      const theirs: CardDraft = { step: 'port-choice', picks: { 'port-choice': { letters: ['A'], other: null } } };

      await emitQuestions(source, { ...empty, drafts: { 'reply:r1': drafts().at(-1) as CardDraft } });
      await emitQuestions(source, { ...empty, drafts: { 'reply:r1': theirs } });
      expect(picked()).toEqual(['A']);
      page.close();
      posts.length = 0;
      ({ page, source } = start());
      await hello(source, { items, questions: empty });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(picked()).toEqual(['A']);
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it.each([
    ['gives it back after a reload while the server still holds the draft it was made on', false],
    ['gives way after a reload to a draft another device sent since', true],
  ])('keeps an edit the server did not take: %s', async (_name, moved) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let { page, source } = start();

    try {
      const items = [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })];
      const draft = (other: string): CardDraft => ({ step: 'port-choice', picks: { 'port-choice': { letters: [], other } } });
      const questions = (other: string) => ({ sessionId: 's', open: 1, oldest: 'reply:r1', drafts: { 'reply:r1': draft(other) } });
      const field = () => root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

      await hello(source, { items, questions: questions('older') });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      answers['/card-draft'] = { status: 403, body: { error: 'Not shown.', code: 'out-of-scope' } };
      field().value = 'newer';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      expect(field().value).toBe('newer');

      page.close();
      posts = [];
      delete answers['/card-draft'];
      ({ page, source } = start());
      await hello(source, { items, questions: questions(moved ? 'theirs' : 'older') });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(field().value).toBe(moved ? 'theirs' : 'newer');
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body['draft'])).toEqual(moved ? [] : [draft('newer')]);
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it("never gives a kept draft to another card, even one with the same slugs, and forgets it once its card is answered", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let { page, source } = start();

    try {
      const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2';
      const first = [reply('r1', 2, { opening: asked })];
      const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft'));
      const picked = () => [...root.querySelectorAll('.qc-option[aria-checked="true"]')].map((one) => one.getAttribute('data-letter'));

      await hello(source, { items: first, questions: { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} } });
      await click('.qc-option[data-letter="B"]');
      await vi.advanceTimersByTimeAsync(0);

      // The same reply asking another question under the same slug is another card.
      page.close();
      posts.length = 0;
      ({ page, source } = start());
      await hello(source, { items: [reply('r1', 2, { opening: '1. Which host? {#port-choice}\n   - A) 1\n   - B) 2' })] });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(picked()).toEqual([]);
      expect(drafts()).toEqual([]);

      // Its card answered, the draft kept for the first card goes, so a later card with the same reply and question gets none.
      await hello(source, { items: [reply('r1', 2, { opening: asked }), message('m2', 3, { answers: [{ replyId: 'r1', slug: 'port-choice', letters: ['B'], other: '', via: 'card' }] })] });
      await vi.advanceTimersByTimeAsync(0);
      page.close();
      posts.length = 0;
      ({ page, source } = start());
      await hello(source, { items: first });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(picked()).toEqual([]);
      expect(drafts()).toEqual([]);
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it("keeps another device's draft that came while this page's was on its way, and a card's draft while its answer is being sent", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let { page, source } = start();

    try {
      const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2';
      const items = [reply('r1', 2, { opening: asked })];
      const empty = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const picked = () => [...root.querySelectorAll('.qc-option[aria-checked="true"]')].map((one) => one.getAttribute('data-letter'));
      const reload = async (shownItems = items) => {
        page.close();
        ({ page, source } = start());
        await hello(source, { items: shownItems, questions: empty });
        await vi.advanceTimersByTimeAsync(0);
        await rendered();
      };
      let release = () => {};

      await hello(source, { items, questions: empty });
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>((resolve) => (release = resolve)) };
      await click('.qc-option[data-letter="B"]');
      const mine = posts.filter((post) => post.url.endsWith('/card-draft')).at(-1)!.body['draft'] as CardDraft;
      const theirs: CardDraft = { step: 'port-choice', picks: { 'port-choice': { letters: ['A'], other: null } } };

      await emitQuestions(source, { ...empty, drafts: { 'reply:r1': mine } });
      await emitQuestions(source, { ...empty, drafts: { 'reply:r1': theirs } });
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(picked()).toEqual(['A']);
      delete answers['/card-draft'];
      await reload();
      expect(picked()).toEqual(['A']);

      // The card's answer still being sent leaves nothing open; the draft stays, in case the answer comes back not sent.
      await hello(source, { items: [...items, message('m2', 3, { delivery: 'open', answers: [{ replyId: 'r1', slug: 'port-choice', letters: ['A'], other: '', via: 'card' }] })], questions: { ...empty, open: 0, oldest: null } });
      await vi.advanceTimersByTimeAsync(0);
      await reload();
      expect(picked()).toEqual(['A']);
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  describe('while Other text is on its way', () => {
    const opening = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2';
    const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
    /** The work items' rows, a hello of work item 1 with an open card, and Other text typed in it whose send waits for `release`. */
    const typing = async (status = 200) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

      const { page, source } = start();
      const patch = { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' }), listRow(3, { title: 'Third', questions: 1, harness: { id: 'claude', live: true } })])], items: [reply('r1', 2, { opening })], questions };
      let release = (): void => {};

      onTestFinished(() => {
        release();
        page.close();
      });
      await hello(source, patch);
      answers['/card-draft'] = { status, body: status === 200 ? { done: true } : { error: 'No.' }, wait: new Promise<void>((done) => (release = done)) };

      const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

      field.value = 'on its way';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      posts = [];

      return {
        source,
        patch,
        release: async () => {
          release();
          await vi.advanceTimersByTimeAsync(0);
          await rendered();
        },
      };
    };
    /** The posts that matter here, in order: each draft's text and each work item selected. */
    const sent = () =>
      posts.flatMap((post) => {
        const path = post.url.split('/').at(-1);

        return path === 'card-draft' ? [(post.body['draft'] as CardDraft).picks['port-choice']!.other] : path === 'select' ? [post.body['workItemId']] : [];
      });
    /** The row drawn selected, the head's title and whether the conversation's cards show. */
    const shows = () => [root.querySelector('#list .row.selected')?.getAttribute('data-work-item'), root.querySelector('.header .title')?.textContent, root.querySelector('.question-card') !== null];

    it('opens the work item chosen at once and asks the server for it only after the text', async () => {
      const { release } = await typing();

      await click('#list [data-work-item="2"]');
      expect(shows()).toEqual(['2', 'Side', false]);
      expect(root.classList.contains('item-opening')).toBe(true);
      await vi.advanceTimersByTimeAsync(5_000);
      await rendered();
      expect(sent()).toEqual(['on its way']);
      await release();
      expect(sent()).toEqual(['on its way', 2]);
    });

    it('asks only for the last work item chosen', async () => {
      const { release } = await typing();

      await click('#list [data-work-item="2"]');
      await click('#list [data-work-item="3"]');
      expect(shows()).toEqual(['3', 'Third', false]);
      await release();
      expect(sent()).toEqual(['on its way', 3]);
    });

    it('shows the work item left again at once, its text kept, and asks for none', async () => {
      const { release } = await typing();

      await click('#list [data-work-item="2"]');
      await click('#list [data-work-item="1"]');
      expect(shows()).toEqual(['1', 'Fix it', true]);
      expect(root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!.value).toBe('on its way');
      await release();
      expect(sent()).toEqual(['on its way']);
      expect(shows()).toEqual(['1', 'Fix it', true]);
    });

    it('asks a stream that opens meanwhile only for the last work item chosen, after the text', async () => {
      const { source, release } = await typing();

      await click('#list [data-work-item="2"]');
      source.emit('hello', { key: 'pk2', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: null });
      await rendered();
      expect(sent()).toEqual(['on its way']);
      // The new stream shows nothing yet, so the work item left is asked for too, and the one replaced never is.
      await click('#list [data-work-item="1"]');
      expect(sent()).toEqual(['on its way']);
      await release();
      expect(sent()).toEqual(['on its way', 1]);
    });

    it('keeps the text through a refusal that the page did not show the session, as after a reconnect', async () => {
      const { release } = await typing();

      answers['/card-draft']!.status = 403;
      answers['/card-draft']!.body = { error: 'Not shown.', code: 'out-of-scope' };
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await release();
      expect(root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!.value).toBe('on its way');
      expect(JSON.stringify(localStorage)).toContain('on its way');
    });

    it('sends text typed after coming back at once on leaving again, while the first is still on its way', async () => {
      await typing();
      await click('#list [data-work-item="2"]');
      await click('#list [data-work-item="1"]');

      const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

      field.value = 'typed again';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await click('#list [data-work-item="3"]');
      expect(sent()).toEqual(['on its way', 'typed again']);
    });

    it('opens the work item once the text gets no answer, and keeps the text on this device', async () => {
      await typing();
      await click('#list [data-work-item="2"]');
      await vi.advanceTimersByTimeAsync(20_000);
      await rendered();
      expect(sent()).toEqual(['on its way', 2]);
      expect(JSON.stringify(localStorage)).toContain('on its way');
    });

    it.each([
      ['its current session', undefined],
      ['an earlier session', 's0'],
    ])("goes to the card of a row's waiting questions in %s, however long the text took", async (_name, questionSession) => {
      const scrolled: string[] = [];
      const { source, patch, release } = await typing();
      const id = questionSession ?? 's3';
      const rows = [listGroup('progress', [listRow(1), listRow(3, { questions: 1, harness: { id: 'claude', live: true }, ...(questionSession === undefined ? {} : { questionSession }) })])];

      HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
        scrolled.push(this.dataset['cardKey'] ?? '');
      };
      onTestFinished(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView);
      await hello(source, { ...patch, groups: rows });
      await click('#list [data-work-item="3"] .questions');
      await vi.advanceTimersByTimeAsync(8_000);
      await release();
      expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => [post.body['workItemId'], post.body['sessionId']])).toEqual([[3, questionSession]]);
      expect(scrolled).toEqual([]);

      const target = { ...scope, workItemId: 3, scopeGen: 9, sessionId: id, ...(questionSession === undefined ? {} : { earlier: true }), workItem: { ...scope.workItem!, id: 3 } };

      await hello(source, { groups: rows, scope: target, sessions: [session({ id })], items: [reply('r9', 2, { opening })], questions: { sessionId: id, open: 1, oldest: 'reply:r9', drafts: {} } });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(scrolled).toEqual(['reply:r9']);
    });
  });

  it("opens the work item a phone's forward goes to at once while Other text is on its way", async () => {
    const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    const { page, source } = start();
    let release = () => {};
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const items = [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })];
      await hello(source, { items, questions });
      await click('#list [data-work-item="1"]');
      await hello(source, { items, questions });
      await flush();
      // Back to the list, then a conversation entry of work item 2 ahead of it, as the browser's forward finds one.
      let pop = popped();
      history.back();
      await pop;
      await rendered();
      expect(root.classList.contains('listing')).toBe(true);
      history.pushState({ volantConversation: true }, '', '#w=2');
      pop = popped();
      history.back();
      await pop;
      await rendered();
      // Other text on its way, which the forward's select waits for.
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>((done) => (release = done)) };
      const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field.value = 'on its way';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      posts = [];
      pop = popped();
      history.forward();
      await pop;
      await rendered();
      expect([root.classList.contains('listing'), root.classList.contains('item-opening'), location.hash]).toEqual([false, true, '#w=2']);
      expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
      release();
      await flush();
      await flush();
      expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).toEqual([2]);
    } finally {
      page.close();
    }
  });

  it('gives an earlier session chosen while Other text is on its way the win over a work item chosen before it, and sends the text first', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    let release = () => {};
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const earlier = [{ sessionId: 's1', title: 'Task session s1', state: 'ended' as const, startedAt: 1_000, harness: 'claude', spans: [{ from: 1_000, to: 2_000 }] }];
      const listed = { ...scope, workItem: { ...scope.workItem!, sessionTitle: 'Task session s', sessionSpans: [{ from: 2_000 }], sessions: earlier } };
      await hello(source, { scope: listed, items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => release = done) };
      const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field.value = 'on its way';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      posts = [];
      await click('#list [data-work-item="2"]');
      await click('#list [data-work-item="1"]');
      await click('button.picker');
      await click('.session-row[data-session="s1"]');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      // Nothing is asked until the text has gone to the session it was typed in.
      expect(posts.map((post) => post.url.split('/').at(-1)).filter((name) => name !== 'composer' && name !== 'subagents')).toEqual(['card-draft']);
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => [post.body['sessionId'], (post.body['draft'] as { picks: Record<string, { other: string }> }).picks['port-choice']!.other])).toEqual([['s', 'on its way']]);
      expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => [post.body['workItemId'], post.body['sessionId']])).toEqual([[1, 's1']]);
      expect(location.hash).toBe('#w=1');
    } finally {
      release();
      page.close();
      vi.useRealTimers();
    }
  });

  it('keeps the shown session after a refused earlier session chosen over a work item while Other text was on its way, and asks for neither again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    let release = () => {};
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const earlier = [{ sessionId: 's1', title: 'Task session s1', state: 'ended' as const, startedAt: 1_000, harness: 'claude', spans: [{ from: 1_000, to: 2_000 }] }];
      const listed = { ...scope, workItem: { ...scope.workItem!, sessionTitle: 'Task session s', sessionSpans: [{ from: 2_000 }], sessions: earlier } };
      await hello(source, { scope: listed, items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => release = done) };
      answers['/select'] = { status: 404, body: { error: 'That session is gone.' } };
      const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field.value = 'on its way';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      posts = [];
      await click('#list [data-work-item="2"]');
      await click('#list [data-work-item="1"]');
      await click('button.picker');
      await click('.session-row[data-session="s1"]');
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => [post.body['workItemId'], post.body['sessionId']])).toEqual([[1, 's1']]);
      expect(root.textContent).toContain('That session is gone.');
      expect(root.querySelector('textarea.qc-comment')).not.toBeNull();
      expect(location.hash).toBe('#w=1');
    } finally {
      release();
      page.close();
      vi.useRealTimers();
    }
  });

  it('opens an earlier session at once and asks the server for it only after a draft already on its way', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    let release = () => {};
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const earlier = [{ sessionId: 's1', title: 'Task session s1', state: 'ended' as const, startedAt: 1_000, harness: 'claude', spans: [{ from: 1_000, to: 2_000 }] }];
      const listed = { ...scope, workItem: { ...scope.workItem!, sessionTitle: 'Task session s', sessionSpans: [{ from: 2_000 }], sessions: earlier } };
      await hello(source, { scope: listed, items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      const type = async (text: string) => {
        const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        await rendered();
      };
      // The dropdown reads its subagents as it opens, which changes nothing.
      const names = () => posts.map((post) => post.url.split('/').at(-1)).filter((name) => name !== 'composer' && name !== 'subagents');
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => release = done) };
      // The pause has passed, so the draft is on its way and no comment waits.
      await type('sent');
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      posts = [];
      await click('button.picker');
      await click('.session-row[data-session="s1"]');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(names()).toEqual([]);
      // The session chosen is named and opening at once, the card gone with its conversation.
      expect([root.querySelector('button.picker .title')?.textContent, root.querySelector('#panel .opening') !== null, root.querySelector('.question-card')]).toEqual(['Task session s1', true, null]);
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(names()).toEqual(['select']);
      expect(posts.at(-1)!.body).toMatchObject({ workItemId: 1, sessionId: 's1' });
    } finally {
      release();
      page.close();
      vi.useRealTimers();
    }
  });

  it('keeps newer Other text when an older draft the server carried back times out, so Send sends the newer text', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    let release = () => {};
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => release = done) };
      const field = () => root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field().value = 'acknowledged';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': { step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'acknowledged' } } } } });
      await vi.advanceTimersByTimeAsync(19_900);
      await rendered();
      field().value = 'newest still typing';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await vi.advanceTimersByTimeAsync(100);
      await rendered();
      expect(field()?.value).toBe('newest still typing');
      await click('.qc-send');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.filter(post => post.url.endsWith('/send')).at(-1)?.body['answers']).toEqual([{ card: 'reply:r1', slug: 'port-choice', letters: [], other: 'newest still typing' }]);
    } finally {
      release();
      page.close();
      vi.useRealTimers();
    }
  });

  it("fits each fade to its details' lines when drawn, and opens for good, with no fade, details too short to fade", async () => {
    // The page's other observers are left out: only the one that observes the fades' details.
    const observed: Element[] = [];
    let fit: ((entries: Array<{ target: Element }>) => void) | null = null;
    const had = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');

    vi.stubGlobal('ResizeObserver', class {
      constructor(readonly callback: (entries: Array<{ target: Element }>) => void) {}

      observe(target: Element): void {
        if (target.classList.contains('reply-more-text')) {
          observed.push(target);
          fit = this.callback;
        }
      }

      unobserve(target: Element): void {
        if (observed.includes(target)) {
          observed.splice(observed.indexOf(target), 1);
        }
      }

      disconnect(): void {
        if (fit === this.callback) {
          observed.length = 0;
          disconnected = true;
        }
      }
    });
    let disconnected = false;
    // Each paragraph of details is one line, 20 px below the one before.
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value(this: Range) {
        const text = this.startContainer;
        const box = text.parentElement!.closest('.reply-more-text')!;
        const index = [...box.querySelectorAll('p')].indexOf(text.parentElement as HTMLParagraphElement);

        return [{ top: index * 20, bottom: index * 20 + 16, height: 16, width: 100 }];
      },
    });
    onTestFinished(() => {
      vi.unstubAllGlobals();
      if (had === undefined) {
        delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
      } else {
        Object.defineProperty(Range.prototype, 'getClientRects', had);
      }
    });
    const { page, source } = start();
    const paragraphs = (count: number) => Array.from({ length: count }, (_, index) => `Line ${index + 1}.`).join('\n\n');

    // The newest reply shows whole, with no fade to fit, until a newer one comes.
    await hello(source, { items: [reply('r1', 2, { opening: `Short.\n\n${paragraphs(3)}`, primaryResponse: 'Short.' }), reply('r2', 3, { opening: `Long.\n\n${paragraphs(12)}`, primaryResponse: 'Long.' }), reply('n1', 4, { opening: 'Next.' })], settings: { focusMode: true } });
    expect(observed.map((text) => text.closest<HTMLElement>('li.reply')!.dataset['id'])).toEqual(['r1', 'r2']);
    fit!(observed.map((target) => ({ target })));
    await rendered();

    // Three lines hide nothing worth a click: the reply opens, with no fade and nothing to click, and is no longer observed.
    const short = root.querySelector('li[data-id="r1"]')!;
    expect(short.classList.contains('folded')).toBe(false);
    expect(short.querySelector('.reply-fade')).toBeNull();
    expect(short.querySelector('.reply-more .reply-details')!.textContent).toContain('Line 3.');
    // Twelve lines fold after two whole lines and a third fading out.
    const fade = root.querySelector<HTMLElement>('li[data-id="r2"] .reply-fade')!;
    expect(root.querySelector('li[data-id="r2"]')!.classList.contains('folded')).toBe(true);
    expect([fade.style.getPropertyValue('--vc-fade-height'), fade.style.getPropertyValue('--vc-fade-solid')]).toEqual(['56px', '36px']);
    expect(observed.map((text) => text.closest<HTMLElement>('li.reply')!.dataset['id'])).toEqual(['r2']);
    // Opened, it is no longer observed either.
    await click('li[data-id="r2"] .reply-fade');
    expect(observed).toEqual([]);

    // A focused Show more that a wider page makes too short to fade gives the focus to its reply as it opens.
    source.emit('reply', { reply: reply('r3', 5, { opening: `Wide.\n\n${paragraphs(11)}`, primaryResponse: 'Wide.' }) });
    await rendered();
    expect(observed).toEqual([]);
    source.emit('reply', { reply: reply('n2', 6, { opening: 'Next.' }) });
    await rendered();
    const wide = root.querySelector<HTMLElement>('li[data-id="r3"] .reply-fade')!;
    fit!(observed.map((target) => ({ target })));
    await rendered();
    expect(root.querySelector('li[data-id="r3"]')!.classList.contains('folded')).toBe(true);
    root.querySelector<HTMLElement>('li[data-id="r3"] .reply-toggle')!.focus();
    await rendered();
    wide.querySelectorAll('p')[10]!.remove();
    fit!(observed.map((target) => ({ target })));
    await rendered();
    expect(root.querySelector('li[data-id="r3"]')!.classList.contains('folded')).toBe(false);
    expect(document.activeElement).toBe(root.querySelector('li.reply[data-id="r3"]'));

    // Closing the page lets go of the fades still folded.
    source.emit('reply', { reply: reply('r4', 7, { opening: `Last.\n\n${paragraphs(12)}`, primaryResponse: 'Last.' }) });
    await rendered();
    source.emit('reply', { reply: reply('n3', 8, { opening: 'Next.' }) });
    await rendered();
    expect(observed).toHaveLength(1);
    page.close();
    expect(disconnected).toBe(true);
    expect(observed).toEqual([]);
  });

  it('lets go of the fades of a conversation another tab replaced on a narrow page', async () => {
    window.innerWidth = 700;
    // Only the observer of the fades' details is followed.
    const observed: Element[] = [];

    vi.stubGlobal('ResizeObserver', class {
      observe(target: Element): void {
        if (target.classList.contains('reply-more-text')) observed.push(target);
      }

      unobserve(target: Element): void {
        if (observed.includes(target)) observed.splice(observed.indexOf(target), 1);
      }

      disconnect(): void {}
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { page, source } = start();

    await hello(source, { items: [reply('r1', 2, { opening: 'Long.\n\nLine 1.\n\nLine 2.\n\nLine 3.\n\nLine 4.', primaryResponse: 'Long.' }), reply('n1', 3, { opening: 'Next.' })], settings: { focusMode: true } });
    expect(observed.map((text) => text.closest<HTMLElement>('li.reply')!.dataset['id'])).toEqual(['r1']);

    root.querySelector<HTMLElement>('[data-action="diff-tab"]')!.click();
    await flush();
    expect(root.querySelector('#panel .timeline')).toBeNull();
    expect(observed).toEqual([]);
    page.close();
  });

  it('opens a folded reply with Show more, which turns to Show less and keeps the focus, and Show less folds it with its top in view', async () => {
    const { page, source } = start();
    const toggle = () => root.querySelector<HTMLButtonElement>('li[data-id="r1"] > .meta > .reply-toggle')!;

    await hello(source, { items: [reply('r1', 2, { opening: 'Short.\n\nWhole reply.', primaryResponse: 'Short.' }), reply('n1', 3, { opening: 'Next.' })], settings: { focusMode: true } });
    toggle().focus();
    await click('li[data-id="r1"] .reply-toggle');
    expect(root.querySelector('li[data-id="r1"] .reply-details')!.closest('.reply-fade')).toBeNull();
    expect(root.querySelector('li[data-id="r1"]')!.classList.contains('folded')).toBe(false);
    expect([toggle().textContent, toggle().getAttribute('aria-expanded')]).toEqual(['Show less', 'true']);
    expect(document.activeElement).toBe(toggle());
    // The reply stays open as the state changes.
    source.emit('reply', { reply: reply('r2', 4, { opening: 'Next.', primaryResponse: 'Next.' }) });
    await rendered();
    expect(root.querySelector('#panel')!.textContent).toContain('Whole reply.');
    // Scrolled past its top, Show less folds it and scrolls back to its top, the focus staying on the control.
    const panel = root.querySelector<HTMLElement>('#panel')!;
    const li = root.querySelector<HTMLElement>('li[data-id="r1"]')!;
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 800, 600));
    vi.spyOn(li, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 800, 80));
    panel.scrollTop = 500;
    await click('li[data-id="r1"] .reply-toggle');
    expect(root.querySelector('li[data-id="r1"]')!.classList.contains('folded')).toBe(true);
    expect(panel.scrollTop).toBe(440);
    expect([toggle().textContent, toggle().getAttribute('aria-expanded')]).toEqual(['Show more', 'false']);
    expect(document.activeElement).toBe(toggle());
    page.close();
  });

  it('shows the newest reply whole and folds it only once a newer reply comes, leaving a reply opened by a click open', async () => {
    const { page, source } = start();
    const folded = (id: string) => root.querySelector(`li[data-id="${id}"]`)!.classList.contains('folded');

    await hello(source, { items: [reply('r1', 2, { opening: 'First.\n\nDetails of r1.', primaryResponse: 'First.' })], settings: { focusMode: true } });
    expect(folded('r1')).toBe(false);
    expect(shownText()).toContain('Details of r1.');
    source.emit('reply', { reply: reply('r2', 3, { opening: 'Second.\n\nDetails of r2.', primaryResponse: 'Second.' }) });
    await rendered();
    expect(folded('r1')).toBe(true);
    expect(folded('r2')).toBe(false);
    expect(shownText()).not.toContain('Details of r1.');
    expect(shownText()).toContain('Details of r2.');
    // Opened by a click, it stays open as newer replies come, and the one they replace folds.
    await click('li[data-id="r1"] .reply-fade');
    source.emit('reply', { reply: reply('r3', 4, { opening: 'Third.' }) });
    await rendered();
    expect(folded('r1')).toBe(false);
    expect(folded('r2')).toBe(true);
    page.close();
  });

  it("follows a link in a folded reply's faded lines as a link, and opens the reply on a click on the faded text around it", async () => {
    const { page, source } = start();
    const folded = () => root.querySelector('li[data-id="r1"]')!.classList.contains('folded');

    await hello(source, { items: [reply('r1', 2, { opening: 'Fixed it.\n\nSee [the log](https://example.com/log) for more.', primaryResponse: 'Fixed it.' }), reply('n1', 3, { opening: 'Next.' })], settings: { focusMode: true } });
    const link = root.querySelector<HTMLAnchorElement>('li[data-id="r1"] .reply-fade a')!;
    const followed: boolean[] = [];

    link.addEventListener('click', (event) => { followed.push(true); event.preventDefault(); });
    link.click();
    await rendered();
    expect(followed).toEqual([true]);
    expect(folded()).toBe(true);
    await click('li[data-id="r1"] .reply-fade p');
    expect(folded()).toBe(false);
    expect(root.querySelector('li[data-id="r1"] .reply-more a')!.hasAttribute('tabindex')).toBe(false);
    page.close();
  });

  it('opens a folded reply on a click on its text, but not on a click on a link or one that ends a selection', async () => {
    const { page, source } = start();
    const folded = (id: string) => root.querySelector(`li[data-id="${id}"]`)!.classList.contains('folded');
    const items = ['r1', 'r2'].map((id, index) => reply(id, index + 1, { opening: `See [the PR](https://example.com/${id}).\n\nDetails of ${id}.`, primaryResponse: `See [the PR](https://example.com/${id}).` }));

    await hello(source, { items: [...items, reply('n1', 5, { opening: 'Next.' })], settings: { focusMode: true } });
    // A link in the primary response opens as a link and leaves the reply folded.
    const link = root.querySelector<HTMLAnchorElement>('li[data-id="r1"] .reply-primary a')!;
    const opened: boolean[] = [];
    link.addEventListener('click', (event) => { opened.push(true); event.preventDefault(); });
    link.click();
    await rendered();
    expect(opened).toEqual([true]);
    expect(folded('r1')).toBe(true);
    // A click on the primary response's text opens it.
    await click('li[data-id="r1"] .reply-primary p');
    expect(folded('r1')).toBe(false);
    expect(root.querySelector('li[data-id="r1"] .body')!.textContent).toContain('Details of r1.');
    // A click that ends a drag selecting text leaves it folded.
    const text = root.querySelector('li[data-id="r2"] .reply-primary p')!;
    document.getSelection()!.selectAllChildren(text);
    await click('li[data-id="r2"] .reply-primary p');
    expect(folded('r2')).toBe(true);
    document.getSelection()!.removeAllRanges();
    // A click on an opened reply's text leaves it open.
    await click('li[data-id="r1"] .reply-details p');
    expect(folded('r1')).toBe(false);
    page.close();
  });

  it("follows web.focusMode and web.messageTimes from the server's settings on every page, a paired device's too, and reads no choice a device kept (operator decision 2026-11-26)", async () => {
    const items = [message('m1', 1), reply('r1', 2, { opening: 'Short.\n\nWhole reply.', primaryResponse: 'Short.' }), reply('n1', 3, { opening: 'Next.' })];
    const stamps = () => root.querySelectorAll('.timeline .stamp').length;
    const { page, source } = start();

    // Focus mode is on and message times off by default: a reply folds its details, and no item shows its time but while hovered.
    await hello(source, { items });
    expect(shownText()).not.toContain('Whole reply.');
    expect(stamps()).toBe(0);
    source.emit('settings', { settings: { focusMode: false, messageTimes: true } });
    await rendered();
    expect(shownText()).toContain('Whole reply.');
    expect(stamps()).toBe(3);
    source.emit('settings', { settings: { focusMode: true, messageTimes: false } });
    await rendered();
    expect(shownText()).not.toContain('Whole reply.');
    expect(stamps()).toBe(0);
    // The header offers neither, and nothing posts them.
    expect(root.querySelector('button.view-options, [data-action="toggle-brief-replies"], [data-action="toggle-details"]')).toBeNull();
    expect(posts.filter((post) => post.url.endsWith('/brief-replies'))).toEqual([]);
    page.close();

    // A paired device's old choices are ignored: it follows the settings too.
    localStorage.setItem('volant.briefReplies', '1');
    localStorage.setItem('volant.expandReplies', '0');
    localStorage.setItem('volant.messageDetails', '1');
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const paired = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false });

    await hello(FakeSource.last!, { items, settings: { focusMode: false, messageTimes: false } });
    expect(shownText()).toContain('Whole reply.');
    expect(stamps()).toBe(0);
    FakeSource.last!.emit('settings', { settings: { focusMode: true, messageTimes: true } });
    await rendered();
    expect(shownText()).not.toContain('Whole reply.');
    expect(stamps()).toBe(3);
    paired.close();
  });

  it('opens the session dropdown, selects another work item, pages back, and folds a focused reply', async () => {
    const { page, source } = start();

    await hello(source, { items: [reply('r1', 2, { opening: 'Short.\n\nWhole reply.', primaryResponse: 'Short.' }), reply('n1', 3, { opening: 'Next.' })], settings: { focusMode: true } });
    expect(root.querySelector('#panel')!.textContent).toContain('Short.');
    await click('.reply-fade');
    expect(shownText()).toContain('Whole reply.');
    await click('[data-action="picker"]');
    expect([...root.querySelectorAll('.conversation-menu .menu-row')].map((row) => row.textContent)).toEqual(['Fix itIdle', 'New session in this work item…']);
    await click('#list .row[data-work-item="2"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/select'))?.body['workItemId']).toBe(2);
    expect(location.hash).toBe('#w=2');
    await hello(source, { scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    answers['/history'] = { status: 200, body: { items: [message('m0', 0)], more: false } };
    await click('.earlier-items');
    await flush();
    await flush();
    expect(root.querySelector<HTMLElement>('.timeline > li[data-id]')!.dataset['id']).toBe('m0');
    page.close();
  });

  it('closes only the composer list on an Escape in the composer, leaving the maximized column for a later Escape', async () => {
    const width = window.innerWidth;

    window.innerWidth = 1440;

    const { page, source } = start();

    await hello(source);
    await click('#detail .panel-max');
    expect(root.classList.contains('maximized')).toBe(true);

    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    const escape = async (target: HTMLElement) => {
      const result = target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

      await rendered();
      return result;
    };

    answers['/files'] = { status: 200, body: { files: [{ path: 'src/a.ts', dir: false }] } };
    input.value = '@a';
    input.setSelectionRange(2, 2);
    input.dispatchEvent(new Event('input'));
    await rendered();
    await flush();
    await flush();
    expect(root.querySelector<HTMLElement>('.composer-menu')!.hidden).toBe(false);
    // The first Escape closes the list alone: the column stays maximized.
    await escape(input);
    await flush();
    expect(root.querySelector<HTMLElement>('.composer-menu')!.hidden).toBe(true);
    expect(root.classList.contains('maximized')).toBe(true);
    // With nothing left in the composer, Escape restores the column.
    await escape(input);
    expect(root.classList.contains('maximized')).toBe(false);
    window.innerWidth = width;
    page.close();
  });

});
