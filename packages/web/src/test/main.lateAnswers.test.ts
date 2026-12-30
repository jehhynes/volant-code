import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { startPage } from '../main.js';
import { rendered } from './rendered.js';
import { expectWorking } from './working.js';
import { listGroup, listRow, message, pageForm, questionsOf, sendAnswer, reply, session, scope, FakeSource, serverAnswer } from './pageFixtures.js';
import { FakeDictation, importFakeDictation } from './fakeDictation.js';
import { LINK_KINDS } from './linkKinds.js';
import type { MessageView, ReplyView } from '@volant/shared/routes/conversationRoutes';
import type { NativeRequest } from '@volant/shared/routes/sessionRoutes';

describe('the page against late answers', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let pending: Array<{ url: string; resolve: (answer: { status: number; body: unknown }) => void }>;

  beforeEach(() => {
    posts = [];
    pending = [];
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
  });

  /** Gives the page the browser's speech recognition, a fake a test drives. */
  const speech = (): void => {
    FakeDictation.made.length = 0;
    FakeDictation.on = true;
    onTestFinished(() => void (FakeDictation.on = false));
  };
  const start = (held: RegExp) => {
    const fetch = vi.fn((url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const reply = (answer: { status: number; body: unknown }) => ({ status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => '' }) as unknown as Response;

      return held.test(url) ? new Promise<Response>((resolve) => pending.push({ url, resolve: (answer) => resolve(reply(answer)) })) : Promise.resolve(reply({ status: 200, body: serverAnswer(url, init) }));
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000 });

    return { page, source: FakeSource.last! };
  };
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const scopeOf = (workItemId: number, scopeGen: number, sessionId: string) => ({ ...scope, workItemId, scopeGen, sessionId, workItem: { ...scope.workItem!, workItemId, title: `W${workItemId}`, sessionId: `s${workItemId}` } });
  const helloFor = async (source: FakeSource, workItemId: number, scopeGen: number, items: unknown[] = []) => {
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: scopeOf(workItemId, scopeGen, `s${workItemId}`), sessions: [session({ id: `s${workItemId}` })], items, questions: questionsOf(items as Array<MessageView | ReplyView>, { sessionId: `s${workItemId}` }), more: true, state: null, artifacts: [] });
    await rendered();
  };
  const type = async (text: string) => {
    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    input.value = text;
    input.dispatchEvent(new Event('input'));
    await rendered();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await rendered();
  };

  it('sends and empties the box when storage refuses every call', async () => {
    // A browser that blocks site data throws on every call; the page starts, keeps nothing and still sends.
    for (const call of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, call).mockImplementation(() => {
        throw new DOMException('Access is denied.', 'SecurityError');
      });
    }

    onTestFinished(() => void vi.restoreAllMocks());

    const { page, source } = start(/send/);
    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    await helloFor(source, 1, 3);
    await type('first words');
    await flush();
    expect(posts.filter((one) => one.url.includes('/send')).map((one) => one.body['text'])).toEqual(['first words']);
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m1') });
    await flush();
    expect(input.value).toBe('');
    page.close();
  });

  it('keeps a message refused before its send answered, with why in the toast', async () => {
    const { page, source } = start(/send/);

    await helloFor(source, 1, 3);
    await type('first words');
    source.emit('message', { message: message('m1', 9, { workItemId: 1, delivery: 'not-sent', error: 'The holder did not answer.', text: 'first words' }) });
    await rendered();
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m1') });
    await flush();
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('first words');
    expect(root.querySelector('.toast.toast-danger .toast-text')!.textContent).toBe('The holder did not answer.');
    page.close();
  });

  it("drops another conversation's history that answers after the page moved on", async () => {
    const { page, source } = start(/history/);

    await helloFor(source, 1, 3, [message('a1', 1, { workItemId: 1 })]);
    root.querySelector<HTMLElement>('.earlier-items')!.click();
    await rendered();
    await helloFor(source, 2, 4, [message('b1', 1, { workItemId: 2 })]);
    pending.shift()!.resolve({ status: 200, body: { items: [message('a0', 0, { workItemId: 1 })], more: false } });
    await flush();
    expect([...root.querySelectorAll<HTMLElement>('.timeline > li[data-id]')].map((item) => item.dataset['id'])).toEqual(['b1']);
    page.close();
  });

  it('drops earlier messages that answer after the same conversation started again', async () => {
    const { page, source } = start(/history/);

    await helloFor(source, 1, 3, [message('a1', 1, { workItemId: 1 })]);
    root.querySelector<HTMLElement>('.earlier-items')!.click();
    await rendered();
    // As when the server found its transcript gone during the read: the new hello says more remains, the answer that nothing does.
    await helloFor(source, 1, 3, [message('n1', 1, { workItemId: 1 })]);
    pending.shift()!.resolve({ status: 200, body: { items: [], more: false } });
    await flush();
    await rendered();
    expect(root.querySelector('.earlier-items')).not.toBeNull();
    page.close();
  });

  it('says why earlier messages could not be read, and asks again by the cursor the server gave', async () => {
    const { page, source } = start(/history/);
    const asked = () => posts.filter((post) => post.url.endsWith('/history')).map((post) => post.body['before']);
    const press = async (answer: { status: number; body: unknown }) => {
      root.querySelector<HTMLElement>('.earlier-items')!.click();
      await rendered();
      pending.shift()!.resolve(answer);
      await flush();
      await rendered();
    };
    const failure = () => root.querySelector('.earlier-items + .notice')?.textContent ?? null;

    await helloFor(source, 1, 3, [message('a1', 1, { workItemId: 1 })]);
    await press({ status: 409, body: { error: 'Earlier messages could not be read: busy' } });
    expect(failure()).toBe('Earlier messages could not be read: busy');
    await press({ status: 200, body: { items: [message('n0', 0, { workItemId: 1 })], more: true, cursor: 't-u7' } });
    expect(failure()).toBeNull();
    await press({ status: 200, body: { items: [message('t-u6', -2, { workItemId: 1 })], more: false } });
    expect(asked()).toEqual(['a1', 'a1', 't-u7']);
    expect([...root.querySelectorAll<HTMLElement>('.timeline > li[data-id]')].map((item) => item.dataset['id'])).toEqual(['t-u6', 'n0', 'a1']);
    expect(root.querySelector('.earlier-items')).toBeNull();
    page.close();
  });

  it('ends on the work item clicked last, whatever order the selects answer in', async () => {
    const { page, source } = start(/select/);

    await helloFor(source, 1, 3);
    root.querySelector<HTMLElement>('#list .row[data-work-item="2"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('#list .row[data-work-item="1"]')!.click();
    await rendered();
    expect(pending).toHaveLength(1);
    source.emit('scope', { scope: scopeOf(2, 4, 's2') });
    await rendered();
    await helloFor(source, 2, 4);
    pending.shift()!.resolve({ status: 200, body: { scopeGen: 4 } });
    await flush();
    expect(pending.map((one) => one.url)).toEqual(['/v1/conversation/select']);
    expect(posts.at(-1)!.body['workItemId']).toBe(1);
    expect(location.hash).toBe('#w=1');
    page.close();
  });

  it("unlocks a card whose answer was refused after the server took it", async () => {
    const { page, source } = start(/send/);

    await helloFor(source, 1, 3, [reply('r1', 1, { opening: 'Pick: {#pick}\n- A) x\n- B) y' })]);
    root.querySelector<HTMLElement>('.qc-option[data-letter="A"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.qc-send')!.click();
    await rendered();
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();
    source.emit('message', { message: message('m5', 9, { workItemId: 1, delivery: 'not-sent', error: 'The session ended.', text: '[answers]\n- pick: Pick: → A) x' }) });
    await rendered();
    expect(root.querySelector('.qc-error')!.textContent).toBe('The session ended.');
    expect(root.querySelector<HTMLButtonElement>('.qc-send')!.disabled).toBe(false);
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('');
    page.close();
  });

  it("shows a card's answers sent on the press, before the server answers, sends them once, and brings the card back with why when they are refused", async () => {
    const { page, source } = start(/send/);
    const asked = reply('r1', 1, { opening: 'Pick one: {#pick-one}\n- A) Red\n- B) Blue' });
    const sends = () => posts.filter((one) => one.url.endsWith('/send'));
    const card = () => root.querySelector<HTMLElement>('.question-card')!;
    const bubbles = () => [...root.querySelectorAll<HTMLElement>('.timeline li.message')].filter((one) => one.querySelector('.answers-bubble') !== null);

    await helloFor(source, 1, 3, [asked]);
    root.querySelector<HTMLElement>('.qc-option[data-letter="A"]')!.click();
    await rendered();
    // Enter in the Comment field straight after the press, before the card draws again, sends nothing more.
    const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

    root.querySelector<HTMLElement>('.qc-send')!.click();
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await rendered();
    await flush();
    expect(sends()).toHaveLength(1);

    // The server has not answered: the card goes, and the conversation shows the answer message, pending.
    expect(pending).toHaveLength(1);
    expect(card()).toBeNull();
    expect(bubbles()).toHaveLength(1);
    expect(bubbles()[0]!.classList.contains('provisional')).toBe(true);
    expect(bubbles()[0]!.querySelector('.answers-bubble')!.textContent).toContain('Red');

    // Refused: the card comes back with its pick and why, and the message goes.
    pending.shift()!.resolve({ status: 409, body: { error: 'That question was withdrawn.' } });
    await flush();
    await rendered();
    expect(card().querySelector('.qc-error')!.textContent).toBe('That question was withdrawn.');
    expect(card().querySelector('.qc-option[data-letter="A"]')!.getAttribute('aria-checked')).toBe('true');
    expect(card().querySelector<HTMLButtonElement>('.qc-send')!.disabled).toBe(false);
    expect(bubbles()).toHaveLength(0);

    // Sent again and taken: the server's own message, whose event may come after its answer, takes the place of the page's.
    root.querySelector<HTMLElement>('.qc-send')!.click();
    await rendered();
    expect(sends()).toHaveLength(2);
    expect(sends()[1]!.body['opId']).not.toBe(sends()[0]!.body['opId']);
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();
    await rendered();
    expect(bubbles().map((one) => [one.dataset['id'], one.classList.contains('provisional')])).toEqual([['m5', true]]);

    const sent = message('m5', 9, { workItemId: 1, provisional: true, delivery: 'open', text: '[answers]\n- pick-one: Pick one: → A) Red', answers: [{ replyId: 'r1', slug: 'pick-one', letters: ['A'], other: '', via: 'card' }] });

    source.emit('message', { message: sent });
    source.emit('questions', { questions: questionsOf([asked, sent], { sessionId: 's1' }) });
    await rendered();
    expect(bubbles().map((one) => one.dataset['id'])).toEqual(['m5']);
    expect(card()).toBeNull();
    page.close();
  });

  it("brings a card back with why when its answer was reported not sent before its send answered", async () => {
    const { page, source } = start(/send/);

    await helloFor(source, 1, 3, [reply('r1', 1, { opening: 'Pick one: {#pick-one}\n- A) Red\n- B) Blue' })]);
    root.querySelector<HTMLElement>('.qc-option[data-letter="B"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.qc-send')!.click();
    await rendered();
    source.emit('message', { message: message('m5', 9, { workItemId: 1, delivery: 'not-sent', error: 'The session ended.', text: '[answers]\n- pick-one: Pick one: → B) Blue' }) });
    await rendered();
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();
    await rendered();
    expect(root.querySelector('.qc-error')!.textContent).toBe('The session ended.');
    expect(root.querySelector('.qc-option[data-letter="B"]')!.getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('.timeline .answers-bubble')).toBeNull();
    page.close();
  });

  it("brings a card back when the session may not have its answer, though the server said so before the send answered", async () => {
    const { page, source } = start(/send/);
    const asked = reply('r1', 1, { opening: 'Pick one: {#pick-one}\n- A) Red\n- B) Blue' });

    await helloFor(source, 1, 3, [asked]);
    root.querySelector<HTMLElement>('.qc-option[data-letter="A"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.qc-send')!.click();
    await rendered();

    const lost = message('m5', 9, { workItemId: 1, delivery: 'unconfirmed', error: 'Claude did not confirm the message.', text: '[answers]\n- pick-one: Pick one: → A) Red', answers: [{ replyId: 'r1', slug: 'pick-one', letters: ['A'], other: '', via: 'card' }] });

    source.emit('message', { message: lost });
    source.emit('questions', { questions: questionsOf([asked, lost], { sessionId: 's1' }) });
    await rendered();
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();
    await rendered();
    expect(root.querySelector('.question-card .qc-options')).not.toBeNull();
    expect(root.querySelector<HTMLButtonElement>('.qc-send')!.disabled).toBe(false);
    expect(root.querySelector('.qc-option[data-letter="A"]')!.getAttribute('aria-checked')).toBe('true');
    page.close();
  });

  it("brings a card back with why when its answer is not sent after the page showed another work item", async () => {
    const { page, source } = start(/send/);
    const asked = reply('r1', 1, { opening: 'Pick one: {#pick-one}\n- A) Red\n- B) Blue' });

    await helloFor(source, 1, 3, [asked]);
    root.querySelector<HTMLElement>('.qc-option[data-letter="A"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.qc-send')!.click();
    await rendered();
    await helloFor(source, 2, 4);
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5', { sessionId: 's1' }) });
    await flush();
    source.emit('message', { message: message('m5', 9, { sessionId: 's1', workItemId: 1, delivery: 'not-sent', error: 'The session ended.', text: '[answers]\n- pick-one: Pick one: → A) Red' }) });
    await rendered();
    await helloFor(source, 1, 5, [asked]);
    expect(root.querySelector('.qc-error')!.textContent).toBe('The session ended.');
    expect(root.querySelector('.qc-option[data-letter="A"]')!.getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('.timeline .answers-bubble')).toBeNull();
    page.close();
  });

  it('shows a message sent from the box in the conversation on Send, empties the box, and gives it back when not sent', async () => {
    const { page, source } = start(/send/);
    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    const shown = () => [...root.querySelectorAll<HTMLElement>('.timeline li.message')].map((one) => [one.dataset['id'], one.querySelector('.box')!.textContent, one.classList.contains('provisional')]);

    await helloFor(source, 1, 3);
    await type('first words');
    expect(shown()).toEqual([[expect.stringMatching(/^sending:/), 'first words', true]]);
    expect(input.value).toBe('');

    // Another work item's draft shows while this one's message is on its way.
    await helloFor(source, 2, 4);
    await helloFor(source, 1, 5);
    expect(input.value).toBe('');

    // Not sent: the message goes and the box takes its text back, with why.
    pending.shift()!.resolve({ status: 409, body: { error: 'The session ended.' } });
    await flush();
    await rendered();
    expect(shown()).toEqual([]);
    expect(input.value).toBe('first words');

    // Taken: the server's message shows in its place, once, whichever of its event and the answer comes first.
    await type('first words');
    source.emit('message', { message: message('m6', 9, { workItemId: 1, provisional: true, delivery: 'open', text: 'first words' }) });
    await rendered();
    expect(shown()).toEqual([['m6', 'first words', true]]);
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m6', { text: 'first words' }) });
    await flush();
    await rendered();
    expect(shown()).toEqual([['m6', 'first words', true]]);
    expect(input.value).toBe('');
    page.close();
  });

  it("sends the card's words with the decision that takes them, and a plain decision otherwise", async () => {
    const { page, source } = start(/never/);
    const asked = (id: string): NativeRequest => ({ shape: 'request', id, title: 'Bash: npm publish', kind: 'permission', questions: [], decisions: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny', reason: 'Reason for "Deny" (optional)' }] });

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: scopeOf(1, 3, 's1'), sessions: [session({ id: 's1', state: 'waiting', waitingFor: 'permission', interactions: [asked('p1'), asked('p2'), asked('p3')] })], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const type = async (id: string, text: string) => {
      const field = root.querySelector<HTMLInputElement>(`.request-field[data-field="${id}:reason"]`)!;

      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
    };
    const press = async (id: string, decision: string) => {
      root.querySelector<HTMLElement>(`[data-key="request-${id}"] .request-button[data-decision="${decision}"]`)!.click();
      await rendered();
      await flush();
      return posts.filter((post) => post.url.endsWith('/answer')).at(-1)?.body;
    };

    await type('p1', '  Use the staging registry.  ');
    expect(await press('p1', 'deny')).toMatchObject({ requestId: 'p1', answer: { decision: 'deny', reason: 'Use the staging registry.' } });
    await type('p2', 'Never mind.');
    expect(await press('p2', 'allow')).toMatchObject({ requestId: 'p2', answer: 'allow' });
    await type('p3', '   ');
    expect(await press('p3', 'deny')).toMatchObject({ requestId: 'p3', answer: 'deny' });
    page.close();
  });

  it("answers a session's permission under its harness's labels and its questions with the answer command", async () => {
    const { page, source } = start(/never/);
    const interactions: NativeRequest[] = [
      { shape: 'request', id: 'q1', title: 'Codex asks', kind: 'question', questions: [{ id: 'port', question: 'Port?', options: ['8765', '8799'] }, { id: 'key', question: 'Key?', options: [], secret: true }], decisions: [] },
      { shape: 'request', id: 'p1', title: 'Run npm test?', kind: 'permission', questions: [], decisions: [{ id: 'accept', label: 'Run it this once' }, { id: 'decline', label: 'Refuse' }] },
      { shape: 'request', id: 'u1', title: 'Something else', kind: 'unsupported', questions: [], decisions: [] },
    ];

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: scopeOf(1, 3, 's1'), sessions: [session({ id: 's1', harness: 'codex', state: 'waiting', waitingFor: 'question', interactions })], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.querySelector('[data-key="request-u1"] [data-action="open-console"]')!.textContent).toBe('Open console');
    expect([...root.querySelectorAll('.request-button')].map((button) => button.textContent)).toEqual(['Run it this once', 'Refuse']);
    expect(root.querySelector<HTMLInputElement>('.request-field[data-field="q1:key"]')!.type).toBe('password');
    root.querySelector<HTMLElement>('.request-button[data-decision="accept"]')!.click();
    await rendered();
    await flush();
    expect(posts.find((post) => post.url.endsWith('/answer'))?.body).toMatchObject({ sessionId: 's1', requestId: 'p1', answer: 'accept', scopeGen: 3 });

    root.querySelector<HTMLElement>('.request .qc-option[data-value="8799"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.request .qc-primary')!.click();
    await rendered();
    await flush();
    expect(root.querySelector('.toast.toast-default .toast-text')!.textContent).toBe('Answer "Key?" first.');

    const secret = root.querySelector<HTMLInputElement>('.request-field[data-field="q1:key"]')!;

    secret.value = 'abc';
    secret.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    root.querySelector<HTMLElement>('.request .qc-primary')!.click();
    await rendered();
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/answer')).at(-1)?.body).toMatchObject({ requestId: 'q1', answer: { port: '8799', key: 'abc' } });
    page.close();
  });
  it('shows each button pressed as working while its answer is out, and never on the next conversation', async () => {
    const { page, source } = start(/(history|answer|stop|dismiss)$/);
    const interactions: NativeRequest[] = [{ shape: 'request', id: 'p1', title: 'Run npm test?', kind: 'permission', questions: [], decisions: [{ id: 'accept', label: 'Run it this once' }, { id: 'decline', label: 'Refuse' }] }];
    const items = [reply('r1', 1, { opening: 'Pick: {#pick}\n- A) x\n- B) y' })];
    const pressed = ['.earlier-items', '[data-decision="accept"]', '[data-action="stop-earlier"]', '.qc-dismiss'];
    const working = () => [...root.querySelectorAll('button[aria-busy="true"]')].length;

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: { ...scopeOf(1, 3, 's1'), earlier: true }, sessions: [session({ id: 's1', harness: 'codex', state: 'waiting', earlier: 'running', waitingFor: 'permission', interactions })], items, questions: questionsOf(items, { sessionId: 's1' }), more: true, state: null, artifacts: [] });
    await rendered();
    for (const one of pressed) root.querySelector<HTMLElement>(one)!.click();
    await flush();
    expect([pending.length, working()]).toEqual([4, 0]);
    await vi.waitFor(() => expect(pressed.map((one) => root.querySelector(one)!.ariaBusy)).toEqual(['true', 'true', 'true', 'true']), { timeout: 3_000 });
    expect(working()).toBe(4);
    await helloFor(source, 2, 4, [message('b1', 1, { workItemId: 2 })]);
    expect([root.querySelector('.earlier-items')!.ariaBusy, working()]).toEqual([null, 0]);
    page.close();
  });
  it("shows the header's main control and a dialog's action, pressed or by Ctrl+Enter, as working, and never on the next work item's", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());

    const { page, source } = start(/row-action$/);
    const approve = { id: 'approve' as const, label: 'Approve', icon: 'check', group: 'main' as const, form: null };
    const note = { id: 'note' as const, label: 'Add note…', icon: 'edit', group: 'main' as const, form: pageForm('Add a note?', 'Add', { fields: [{ kind: 'text', key: 'text', text: 'Hi' }] }) } as unknown as typeof approve;
    const show = async (workItemId: number, action: typeof approve) => {
      source.emit('hello', { key: 'pk', groups: [listGroup('progress', [1, 2].map((id) => listRow(id, { actions: [action], main: action.label })))], scope: scopeOf(workItemId, 3 + workItemId, `s${workItemId}`), sessions: [session({ id: `s${workItemId}` })], items: [], more: false, state: null, artifacts: [] });
      await rendered();
    };

    await show(1, approve);
    await expectWorking(root, '.header .row-main');
    await show(1, approve);
    expect(root.querySelector('.header .row-main')!.ariaBusy).toBe('true');
    await show(2, approve);
    expect(root.querySelector('.header .row-main')!.ariaBusy).toBeNull();
    pending.shift()!.resolve({ status: 200, body: { done: true } });
    await flush();

    await show(2, note);
    await click('.header .row-main');
    root.querySelector('.dialog-input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await vi.advanceTimersByTimeAsync(1_050);
    expect([pending.length, root.querySelector('[data-action="dialog-go"]')!.ariaBusy]).toEqual([1, 'true']);
    page.close();
  });
  it("takes no other press of a request's decisions until the server answers", async () => {
    const { page, source } = start(/\/answer$/);
    const interactions: NativeRequest[] = [{ shape: 'request', id: 'p1', title: 'Run npm test?', kind: 'permission', questions: [], decisions: [{ id: 'accept', label: 'Run it this once' }, { id: 'decline', label: 'Refuse' }] }];
    const button = (id: string) => root.querySelector<HTMLButtonElement>(`.request-button[data-decision="${id}"]`)!;

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], scope: scopeOf(1, 3, 's1'), sessions: [session({ id: 's1', harness: 'codex', state: 'waiting', waitingFor: 'permission', interactions })], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    button('accept').click();
    await rendered();
    expect([button('accept').disabled, button('decline').disabled]).toEqual([true, true]);
    button('decline').click();
    await flush();
    expect(pending).toHaveLength(1);
    pending.shift()!.resolve({ status: 409, body: { error: 'That request is no longer pending.' } });
    await flush();
    await rendered();
    expect(button('accept').disabled).toBe(false);
    page.close();
  });
  const click = async (selector: string) => {
    root.querySelector<HTMLElement>(selector)!.click();
    await rendered();
  };
  /** Types `text` into the box as the operator does, the caret at its end. */
  const typeIn = async (text: string) => {
    const input = root.querySelector('textarea')!;

    input.value = text;
    input.setSelectionRange(text.length, text.length);
    input.dispatchEvent(new Event('input'));
    await rendered();
  };
  const key = async (name: string, init: KeyboardEventInit = {}) => {
    const result = root.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));

    await rendered();
    return result;
  };

  it("drops the composer list's answer that comes after another work item is chosen in the list, and closes an open list then", async () => {
    const { page, source } = start(/files/);
    const menu = root.querySelector<HTMLElement>('.composer-menu')!;
    const files = { status: 200, body: { files: [{ path: 'src/a.ts', dir: false }] } };

    await helloFor(source, 1, 3);
    await typeIn('see @sr');
    await click('#list .row[data-work-item="2"]');
    pending.shift()!.resolve(files);
    await flush();
    expect(menu.hidden).toBe(true);

    await helloFor(source, 2, 4);
    await typeIn('see @sr');
    pending.shift()!.resolve(files);
    await flush();
    expect(menu.hidden).toBe(false);
    await click('#list .row[data-work-item="1"]');
    expect(menu.hidden).toBe(true);
    page.close();
  });
  it("shows dictation's words that may still change dimmed after the box's text, adds the final words after what was typed, and says why dictation stopped", async () => {
    speech();
    const { page, source } = start(/send/);
    const input = root.querySelector('textarea')!;
    const live = root.querySelector<HTMLElement>('.live-words')!;
    const mic = () => root.querySelector<HTMLElement>('button.mic')!;

    await helloFor(source, 1, 3);
    await typeIn('Please');
    mic().click();
    await rendered();
    const recognition = FakeDictation.last!;

    expect(recognition.options.language).toBe(navigator.language);
    expect(mic().classList.contains('starting')).toBe(true);
    recognition.listen();
    expect(mic().classList.contains('listening')).toBe(true);
    // The caret stays where it was while words join the end.
    input.setSelectionRange(2, 2);
    recognition.hear(['fix the', false]);
    expect([live.hidden, live.textContent, input.value]).toEqual([false, 'fix the', 'Please']);
    recognition.hear(['fix the login', true], ['page', false]);
    expect([live.textContent, input.value, input.selectionStart]).toEqual(['page', 'Please fix the login', 2]);
    recognition.hear(['page', true]);
    expect([live.hidden, input.value]).toEqual([true, 'Please fix the login page']);

    // The mic button's stop lets the words still being heard finish and join the box.
    mic().click();
    await rendered();
    expect([recognition.stopped, recognition.aborted, mic().getAttribute('aria-pressed')]).toEqual([true, false, 'false']);
    recognition.hear(['now', true]);
    expect(input.value).toBe('Please fix the login page now');

    // A microphone the browser refuses says why, and so does silence.
    mic().click();
    await rendered();
    FakeDictation.last!.fail('not-allowed');
    expect(root.querySelector('.toast.toast-danger .toast-text')!.textContent).toBe('Dictation needs the microphone.');
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    mic().click();
    await rendered();
    expect(root.querySelector('.toast.toast-danger')).toBeNull();
    FakeDictation.last!.fail('no-speech');
    expect(root.querySelector('.toast.toast-danger .toast-text')!.textContent).toBe('Dictation stopped: no speech was heard.');
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    page.close();
  });
  it('dictates the next message while one is on its way, and keeps its words once that is taken', async () => {
    speech();
    const { page, source } = start(/send/);
    const input = root.querySelector('textarea')!;
    const mic = () => root.querySelector<HTMLElement>('button.mic')!;

    await helloFor(source, 1, 3);
    mic().click();
    await rendered();
    FakeDictation.last!.hear(['fix it', true]);
    await key('Enter');
    await flush();
    const made = FakeDictation.made.length;

    mic().click();
    await rendered();
    expect(FakeDictation.made).toHaveLength(made + 1);
    FakeDictation.last!.hear(['then test it', true]);
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();
    expect(input.value).toBe('then test it');
    expect(mic().getAttribute('aria-pressed')).toBe('true');
    page.close();
  });
  it('finishes dictation, its words kept, and shows no mic once Settings turns dictation off or its plugin stops, and shows it again once both are back', async () => {
    speech();
    const { page, source } = start(/send/);
    const input = root.querySelector('textarea')!;
    const mic = () => root.querySelector<HTMLElement>('button.mic');

    await helloFor(source, 1, 3);
    mic()!.click();
    await rendered();
    FakeDictation.last!.hear(['fix the login', false]);
    source.emit('settings', { settings: { dictation: 'off' } });
    await rendered();
    expect([FakeDictation.last!.aborted, input.value, mic()]).toEqual([true, 'fix the login', null]);
    source.emit('settings', { settings: { dictation: 'fake-dictation' } });
    await rendered();
    expect(mic()).not.toBeNull();

    source.emit('plugins', { plugins: [{ id: 'fake-dictation', name: 'Fake dictation', native: { hash: null, off: true } }] });
    await rendered();
    expect(mic()).toBeNull();
    source.emit('plugins', { plugins: [{ id: 'fake-dictation', name: 'Fake dictation', native: { hash: 'f2' } }] });
    await rendered();
    expect(mic()).not.toBeNull();
    page.close();
  });
  it('offers no mic button where no dictation plugin runs', async () => {
    const { page, source } = start(/send/);

    await helloFor(source, 1, 3);
    expect(root.querySelector('.composer-mic')!.innerHTML).toBe('');
    page.close();
  });
});
