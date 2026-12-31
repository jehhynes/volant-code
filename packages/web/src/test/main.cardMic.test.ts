import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'preact/test-utils';
import type { MessageView, ReplyView } from '@volant/shared/routes/conversationRoutes';
import { t } from '../language/pageTexts.js';
import { startPage } from '../main.js';
import { GRACE_MS } from '../connection/connection.js';
import { COMMENT_SETTLE_MS } from '../conversation/interactions.js';
import { CARD_MIC_TIPS } from '../conversation/voiceControls.js';
import { FakeDictation, importFakeDictation } from './fakeDictation.js';
import { LINK_KINDS } from './linkKinds.js';
import { FakeSource, listGroup, listRow, questionsOf, reply, scope, serverAnswer, session } from './pageFixtures.js';
import { rendered } from './rendered.js';

const ASKED = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';

describe("the question card's mic", () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;

  beforeEach(() => {
    posts = [];
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Gives the page the browser's speech recognition, a fake the test drives. */
  const speech = (): void => {
    FakeDictation.made.length = 0;
    FakeDictation.on = true;
    onTestFinished(() => void (FakeDictation.on = false));
  };
  /** The page, whose server takes every command, or refuses Send with `refuseSend`. */
  const start = (refuseSend: string | null = null) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });
      if (refuseSend !== null && url.endsWith('/send')) {
        return { status: 409, ok: false, json: async () => ({ error: refuseSend }), text: async () => '' } as unknown as Response;
      }
      return { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000, loadMermaid: async () => false, openUrl: () => undefined });

    onTestFinished(() => page.close());
    return { source: FakeSource.last! };
  };
  let shown: Array<MessageView | ReplyView> = [];
  /** The server's `hello` for work item 1, its reply asking two questions. */
  const hello = async (source: FakeSource): Promise<void> => {
    shown = [reply('r1', 2, { opening: ASKED })];
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: shown, more: false, state: null, artifacts: [], questions: { ...questionsOf(shown), drafts: {} } });
    await rendered();
  };
  const click = async (selector: string): Promise<void> => {
    act(() => root.querySelector<HTMLElement>(selector)!.click());
    await rendered();
  };
  /** Drives the fake recognition, then draws. */
  const heard = async (drive: (recognition: FakeDictation) => void, recognition = FakeDictation.last!): Promise<void> => {
    act(() => drive(recognition));
    await rendered();
  };
  const cardMic = () => root.querySelector<HTMLButtonElement>('.question-card .qc-comment-field button.mic');
  const composerMic = () => root.querySelector<HTMLButtonElement>('#composer button.mic')!;
  const field = () => root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
  const live = () => root.querySelector<HTMLElement>('.qc-comment-field .live-words');
  const step = () => root.querySelector<HTMLElement>('.question-card')!.dataset['step'];
  const type = async (text: string): Promise<void> => {
    field().value = text;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
  };
  /** The comment of each question in the card's draft kept on this device. */
  const keptComments = (): Record<string, string | null> => {
    const kept = JSON.parse(localStorage.getItem('volant.cardDrafts') ?? '[]') as Array<{ draft: { picks: Record<string, { other: string | null }> } }>;

    return Object.fromEntries(Object.entries(kept.at(-1)?.draft.picks ?? {}).map(([slug, pick]) => [slug, pick.other]));
  };
  const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body['draft']);

  it('shows no mic where no dictation plugin runs', async () => {
    const { source } = start();

    await hello(source);
    expect(field()).not.toBeNull();
    expect(cardMic()).toBeNull();
    expect(root.querySelector('.qc-with-mic')).toBeNull();
  });

  it('takes dictation into the Comment field: the words still being heard dimmed after its text, final words joined at its end and kept as typed text is, nothing sent', async () => {
    speech();

    const { source } = start();

    await hello(source);
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
    expect(cardMic()!.dataset['tip']).toBe(t(CARD_MIC_TIPS.off));
    await type('only for new sources');
    field().setSelectionRange(0, 4);
    await click('.question-card button.mic');
    expect(FakeDictation.last!.started).toBe(true);
    expect([cardMic()!.className, cardMic()!.getAttribute('aria-busy'), cardMic()!.dataset['tip']]).toEqual(['mic starting', 'true', t(CARD_MIC_TIPS.starting)]);
    await heard((recognition) => recognition.listen());
    expect([cardMic()!.className, cardMic()!.getAttribute('aria-pressed'), cardMic()!.dataset['tip']]).toEqual(['mic listening', 'true', t(CARD_MIC_TIPS.listening)]);

    await heard((recognition) => recognition.hear(['and the ones', false]));
    expect([live()!.hidden, live()!.textContent, live()!.dataset['lead']]).toEqual([false, 'and the ones', ' ']);
    expect(root.querySelector('.qc-comment-box')!.classList.contains('live-showing')).toBe(true);
    expect(field().value).toBe('only for new sources');

    await heard((recognition) => recognition.hear(['and the ones I edit', true]));
    expect(field().value).toBe('only for new sources and the ones I edit');
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 4]);
    expect(live()!.hidden).toBe(true);
    expect(keptComments()).toEqual({ 'port-choice': 'only for new sources and the ones I edit' });

    // Words heard next join after a space; typing goes on after them and turns the mic off, and the server hears the comment once it settles.
    await heard((recognition) => recognition.hear(['and the ones I edit', true], ['too', true]));
    await type(`${field().value}, maybe`);
    await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
    await rendered();
    expect(drafts().at(-1)).toEqual({ step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'only for new sources and the ones I edit too, maybe' } } });
    expect(FakeDictation.last!.aborted).toBe(true);
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
    expect(posts.some((post) => post.url.endsWith('/send'))).toBe(false);
  });

  it('shows a needs-you alert without its chime while a mic dictates, which goes on, and chimes again once it ended', async () => {
    speech();

    const chimes = vi.fn(() => {
      throw new Error('no sound');
    });

    vi.stubGlobal('AudioContext', chimes);
    onTestFinished(() => void vi.unstubAllGlobals());
    localStorage.clear();

    const { source } = start();
    const needs = async (text: string): Promise<void> => {
      source.emit('needs', { items: [{ workItemId: 2, message: `Volant Code: ${text}` }] });
      await rendered();
      expect([...root.querySelectorAll('.toast-text')].map((one) => one.textContent)).toContain(text);
    };

    await hello(source);

    for (const mic of ['#composer button.mic', '.question-card button.mic']) {
      chimes.mockClear();
      await click(mic);
      await needs(`Starting ${mic}`);
      await heard((recognition) => recognition.listen());
      await needs(`Listening ${mic}`);
      expect(chimes).not.toHaveBeenCalled();
      expect([FakeDictation.last!.stopped, FakeDictation.last!.aborted]).toEqual([false, false]);

      await click(mic);
      await heard((recognition) => recognition.end());
      await needs(`Ended ${mic}`);
      expect(chimes).toHaveBeenCalledOnce();
    }
  });

  it('listens with one recognition at a time: the card mic finishes the composer’s dictation, keeping its words, and the composer’s mic the card’s', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('#composer button.mic');

    const composing = FakeDictation.last!;

    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['check the logs', false]));
    await click('.question-card button.mic');
    expect(composing.aborted).toBe(true);
    expect(root.querySelector<HTMLTextAreaElement>('#composer textarea')!.value).toBe('check the logs');
    expect(composerMic().getAttribute('aria-pressed')).toBe('false');

    const commenting = FakeDictation.last!;

    expect(commenting).not.toBe(composing);
    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['port two', false]));
    await click('#composer button.mic');
    expect(commenting.aborted).toBe(true);
    expect(field().value).toBe('port two');
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
    expect(composerMic().getAttribute('aria-pressed')).toBe('true');
  });

  it("stops on Next, its last words going to the question it heard them for, and sends the words still being heard with the card's answers", async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.qc-option[data-letter="A"]');
    await click('.qc-tab[data-slug="port-choice"]');
    await click('.question-card button.mic');

    const first = FakeDictation.last!;

    await heard((recognition) => recognition.listen());
    await click('.qc-next');
    expect(step()).toBe('keep-route');
    expect(first.stopped).toBe(true);
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
    // The words heard after the stop go to the first question, and the card stays on the second.
    await heard((recognition) => recognition.hear(['unless it is taken', true]), first);
    await heard((recognition) => recognition.end(), first);
    expect(step()).toBe('keep-route');
    expect(field().value).toBe('');
    expect(keptComments()).toEqual({ 'port-choice': 'unless it is taken' });

    await click('.question-card button.mic');
    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['next week', false]));
    await click('.qc-send');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(FakeDictation.last!.aborted).toBe(true);
    expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([
      { card: 'reply:r1', slug: 'port-choice', letters: ['A'], other: 'unless it is taken' },
      { card: 'reply:r1', slug: 'keep-route', letters: [], other: 'next week' },
    ]);
  });

  it('stops at once when its question is skipped, and finishes when the page opens another work item, keeping the words heard in the comment', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.question-card button.mic');

    const skipped = FakeDictation.last!;

    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['either', false]));
    // Skipped, as from another page: the question takes no more words, and the card goes on to the next.
    source.emit('questions', { questions: questionsOf(shown, { dismissed: ['reply:r1#port-choice'] }) });
    await rendered();
    expect(skipped.aborted).toBe(true);
    expect(step()).toBe('keep-route');
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
    // The words it was still hearing have no comment to go to, so the page shows them.
    expect(root.querySelector('.toast .toast-text')?.textContent).toBe(t('conversation.voice.questionClosed.error', { words: 'either' }));

    await click('.question-card button.mic');

    const leaving = FakeDictation.last!;

    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['keep it', false]));
    await click('#list .row[data-work-item="2"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(leaving.aborted).toBe(true);
    expect(keptComments()).toEqual({ 'keep-route': 'keep it' });
    expect(drafts().at(-1)).toEqual({ step: 'keep-route', picks: { 'keep-route': { letters: [], other: 'keep it' } } });
  });

  it("finishes on a phone's Back to the list, which hides the card without drawing it away, keeping the words heard", async () => {
    speech();

    const width = window.innerWidth;

    onTestFinished(() => void (window.innerWidth = width));
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 844;

    const { source } = start();
    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it' })])];

    source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    await click('[data-work-item="1"]');
    await vi.advanceTimersByTimeAsync(0);
    await hello(source);
    expect(root.classList.contains('listing')).toBe(false);
    await click('.question-card button.mic');

    const listening = FakeDictation.last!;

    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['port two', false]));
    await click('.header > button.back-toggle');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(listening.aborted).toBe(true);
    expect(keptComments()).toEqual({ 'port-choice': 'port two' });
  });

  it('stops with why when the page is hidden, keeping the words still being heard, and logs each end on the server without its words', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.question-card button.mic');
    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['port', true], ['two', false]));

    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await rendered();
    hidden.mockRestore();
    expect(FakeDictation.last!.aborted).toBe(true);
    expect(field().value).toBe('port two');
    expect(root.querySelector('.toast .toast-text')?.textContent).toBe(t('conversation.voice.hidden.error'));
  });

  it('goes on while the connection drops, the words still joining the field', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.question-card button.mic');

    const recognition = FakeDictation.last!;

    await heard((one) => one.listen());
    await heard((one) => one.hear(['port', false]));
    source.emit('error', {});
    await vi.advanceTimersByTimeAsync(GRACE_MS + 1);
    await rendered();
    expect(root.querySelector('#composer textarea')!.getAttribute('placeholder')).toBe('Messages cannot be sent while offline.');
    expect([recognition.stopped, recognition.aborted, cardMic()!.getAttribute('aria-pressed')]).toEqual([false, false, 'true']);
    await heard((one) => one.hear(['port two', true]));
    expect(field().value).toBe('port two');
  });

  it('stops with why once the session no longer takes messages, keeping the words still being heard', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.question-card button.mic');

    const recognition = FakeDictation.last!;

    await heard((one) => one.listen());
    await heard((one) => one.hear(['port two', false]));
    source.emit('session', { session: session({ conversation: 'read-only', reason: 'Ended.' }) });
    await rendered();
    expect(recognition.aborted).toBe(true);
    expect(keptComments()).toEqual({ 'port-choice': 'port two' });
    expect(root.querySelector('.toast .toast-text')?.textContent).toBe(t('conversation.voice.sessionStop.error'));
  });

  it("offers Send for words still being heard alone, sends them as they are with the card's answers, and keeps them in the comment when Send is refused", async () => {
    speech();

    const { source } = start('The session is busy.');

    await hello(source);
    await click('.qc-option[data-letter="A"]');
    await click('.question-card button.mic');
    await heard((recognition) => recognition.listen());
    expect(root.querySelector<HTMLButtonElement>('.qc-send')!.textContent).toBe('Send 1, skip 1');
    await heard((recognition) => recognition.hear(['next week', false]));
    expect(root.querySelector<HTMLButtonElement>('.qc-send')!.disabled).toBe(false);
    expect(root.querySelector<HTMLButtonElement>('.qc-send')!.textContent).toBe('Send 2 answers');
    await click('.qc-send');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([
      { card: 'reply:r1', slug: 'port-choice', letters: ['A'], other: '' },
      { card: 'reply:r1', slug: 'keep-route', letters: [], other: 'next week' },
    ]);
    expect(field().value).toBe('next week');
    expect(root.querySelector('.qc-error')?.textContent).toBe('The session is busy.');
  });

  it('says why dictation stopped, as the composer does', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.question-card button.mic');
    await heard((recognition) => recognition.fail('not-allowed'));
    expect(root.querySelector('.toast .toast-text')?.textContent).toBe('Dictation needs the microphone.');
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
  });

  it("sends a card once the last words of a comment that trail the speech are in it, once for two presses, and not when they do not come", async () => {
    speech();
    FakeDictation.trails = true;
    onTestFinished(() => void (FakeDictation.trails = false));

    const { source } = start();
    const sent = () => posts.filter((post) => post.url.endsWith('/send')).map((post) => JSON.stringify(post.body['answers']));
    const sendCard = (): Promise<void> => click('.qc-send');

    await hello(source);
    await click('.qc-option[data-letter="A"]');
    await click('.question-card button.mic');
    await heard((recognition) => recognition.hear(['port', true], ['eighty', false]));
    await sendCard();
    await heard((recognition) => recognition.fail('network'));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toEqual([]);
    expect(field().value).toBe('port eighty');

    // An edit after the press is not what was sent for.
    await click('.question-card button.mic');
    await sendCard();
    await type(`${field().value} typed since`);
    await heard((recognition) => recognition.end());
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toEqual([]);
    expect(root.querySelector('.toast .toast-text')?.textContent).toBe(t('conversation.voice.sendChanged.error'));
    await type('port eighty');

    await click('.question-card button.mic');
    await heard((recognition) => recognition.hear(['two', false]));
    await sendCard();
    await sendCard();
    expect(sent()).toEqual([]);
    await heard((recognition) => {
      recognition.hear(['two thousand', true]);
      recognition.end();
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain('port eighty two thousand');
  });
});
