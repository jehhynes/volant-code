// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { briefLead, CardActionsContext, cardKeyAction, QuestionCard, stepAnnouncement } from '../questionCard.js';
import type { CardActions, CardRender } from '../questionCard.js';
import { AnswersBubble, isAnswerMessage } from '../answersBubble.js';
import { QuestionsChip } from '../cardLinks.js';
import { questionLedger } from '@volant/shared/conversation/questions';
import type { LedgerItem } from '@volant/shared/conversation/questions';
import type { CardDraft, LedgerCard, LedgerQuestion } from '@volant/shared/routes/questionRoutes';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { markdownHandlers } from '../../test/pageFixtures.js';

const NEW = [
  '1. **Source registration.** Register on save, or after its connection check? {#source-registered}',
  '   Today Save registers it at once.',
  "   - A) Register on save (recommended) — keeps today's behavior.",
  '   - B) Register after the connection check — Save takes about 2 s longer.',
  '2. **Phone layout:** How should the list look? {#phone-layout}',
  '   - A) One card per source',
  '   - B) Two-column table',
  '3. **Design first?** Mock it up first? {#design-first}',
  '   - A) Mock up first',
  '   - B) Build directly',
].join('\n');
const reply = (id: string, opening: string): LedgerItem => ({ type: 'reply', id, kind: 'reply', opening, withdrawn: false, at: 10 });
const noActions = (): CardActions => ({ pick: vi.fn(), step: vi.fn(), send: vi.fn(), dismissAll: vi.fn(), reopen: vi.fn(), comment: vi.fn(), dictate: vi.fn(), stopDictation: vi.fn(), typeOver: vi.fn(), key: vi.fn(), gotoCard: vi.fn(), gotoMessage: vi.fn() });
/** A card drawn into a host of its own, with the actions given. */
const drawCard = (card: LedgerCard, draft: CardDraft | undefined, options: CardRender, actions: CardActions = noActions()): HTMLElement => {
  const div = document.createElement('div');

  render(
    <MarkdownLinksContext.Provider value={markdownHandlers()}>
      <CardActionsContext.Provider value={actions}>
        <QuestionCard card={card} draft={draft} render={options} />
      </CardActionsContext.Provider>
    </MarkdownLinksContext.Provider>,
    div,
  );
  return div;
};
const drawBubble = (text: string, answered: readonly LedgerQuestion[], actions: CardActions = noActions()): HTMLElement => {
  const div = document.createElement('div');

  render(
    <CardActionsContext.Provider value={actions}>
      <AnswersBubble text={text} answered={answered} />
    </CardActionsContext.Provider>,
    div,
  );
  return div;
};

describe('the question card (design § 6)', () => {
  const ledger = questionLedger([reply('r1', NEW)]);
  const card = ledger.cards.get('reply:r1')!;

  it("follows a path link in an option on Enter without the card taking the Enter as going on", () => {
    const linked = questionLedger([reply('r3', '1. Which file? {#which-file}\n   - A) [notes](docs/notes.md)\n   - B) None')]).cards.get('reply:r3')!;
    const actions = noActions();
    const links = markdownHandlers();
    const div = document.createElement('div');

    render(
      <MarkdownLinksContext.Provider value={links}>
        <CardActionsContext.Provider value={actions}>
          <QuestionCard card={linked} draft={undefined} render={{ canAnswer: true }} />
        </CardActionsContext.Provider>
      </MarkdownLinksContext.Provider>,
      div,
    );
    div.querySelector<HTMLElement>('.qc-label a.path-link')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(vi.mocked(links.openFile).mock.calls).toEqual([['docs/notes.md']]);
    expect(actions.key).not.toHaveBeenCalled();
  });

  it('draws the context and the descriptions as Markdown blocks, and the question and the labels inline', () => {
    const listed = questionLedger([reply('r2', '1. Merge **it**? {#merge-it}\n   It also confirms:\n   - one;\n   - two.\n   - A) Merge — the server restarts:\n     - data moves\n   - B) Wait')]).cards.get('reply:r2')!;
    const drawn = drawCard(listed, undefined, { canAnswer: true });

    expect(drawn.querySelector('.qc-context > p')?.textContent).toBe('It also confirms:');
    expect([...drawn.querySelectorAll('.qc-context > ul > li')].map((one) => one.textContent)).toEqual(['one;', 'two.']);
    expect([...drawn.querySelectorAll('.qc-desc li')].map((one) => one.textContent)).toEqual(['data moves']);
    expect(drawn.querySelector('.qc-question strong')?.textContent).toBe('it');
    expect(drawn.querySelector('.qc-question p, .qc-label p')).toBeNull();
  });

  it('shows one question at a time with a tab for each, its context, options without letters and a Comment field, no slug, and Next disabled until a pick', () => {
    const view = drawCard(card, undefined, { canAnswer: true });

    expect([...view.querySelectorAll('.qc-tab')].map((tab) => [tab.textContent, tab.getAttribute('aria-current')])).toEqual([['Source registration', 'step'], ['Phone layout', null], ['Design first?', null]]);
    expect(view.textContent).not.toContain('source-registered');
    expect(view.querySelector('.qc-question')?.textContent).toBe('Register on save, or after its connection check?');
    expect(view.querySelector('.qc-context')?.textContent).toBe('Today Save registers it at once.');
    expect([...view.querySelectorAll('.qc-option')].map((one) => one.textContent)).toEqual(["Register on saveRecommendedKeeps today's behavior.", 'Register after the connection checkSave takes about 2 s longer.']);
    expect([...view.querySelectorAll('.qc-option')].map((one) => [one.getAttribute('role'), one.querySelector('.qc-mark')?.className, one.querySelector('.qc-mark')?.getAttribute('aria-hidden')])).toEqual(Array(2).fill(['radio', 'qc-mark qc-mark-radio', 'true']));
    expect(view.querySelector('.qc-letter, .qc-summary, .qc-chip')).toBeNull();
    expect(view.querySelector('.qc-options')?.getAttribute('role')).toBe('radiogroup');
    expect(view.querySelector('.qc-hint')).toBeNull();
    // The Comment field is always there, empty, one line tall, and named.
    const comment = view.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

    expect(comment.value).toBe('');
    expect([comment.rows, comment.getAttribute('aria-label')]).toEqual([1, 'Comment, or your own answer']);
    expect(view.querySelector('.qc-next')?.hasAttribute('disabled')).toBe(true);
    expect(view.querySelector('.qc-sr')?.textContent).toBe('Question 1 of 3: Register on save, or after its connection check?');
  });

  it('marks the pick, checks its tab and enables Next', () => {
    const view = drawCard(card, { step: 'source-registered', picks: { 'source-registered': { letters: ['A'], other: null } } }, { canAnswer: true });

    expect(view.querySelector('.qc-option.qc-selected')?.getAttribute('data-letter')).toBe('A');
    expect(view.querySelector('.qc-option[data-letter="A"]')?.getAttribute('aria-checked')).toBe('true');
    expect([...view.querySelectorAll('.qc-tab')].map((tab) => [tab.getAttribute('aria-label'), tab.querySelector('.codicon-pass-filled') !== null])).toEqual([['Source registration, answered', true], ['Phone layout', false], ['Design first?', false]]);
    expect(view.querySelector('.qc-next')?.hasAttribute('disabled')).toBe(false);
  });

  it('shows a comment beside a pick, and offers Send 2, skip 1 on the last step when one question is left blank', () => {
    const view = drawCard(card, { step: 'design-first', picks: { 'source-registered': { letters: ['A'], other: null }, 'design-first': { letters: ['B'], other: 'only the list' } } }, { canAnswer: true });

    expect(view.querySelector<HTMLTextAreaElement>('textarea.qc-comment')?.value).toBe('only the list');
    expect(view.querySelector('.qc-option.qc-selected')?.getAttribute('data-letter')).toBe('B');
    expect(view.querySelector('.qc-send')?.textContent).toBe('Send 2, skip 1');
    expect(view.querySelector('.qc-send')?.hasAttribute('disabled')).toBe(false);
    expect(view.querySelector('.qc-next')).toBeNull();
  });

  it('offers Skip question on a blank question before the last, and Send to skip them all on the last', () => {
    const skip = (step: string, picks: CardDraft['picks']) => drawCard(card, { step, picks }, { canAnswer: true }).querySelector('.qc-skip');

    expect(skip('source-registered', {})).not.toBeNull();
    expect(skip('source-registered', { 'source-registered': { letters: ['A'], other: null } })).toBeNull();
    expect(skip('design-first', {})).toBeNull();

    const send = drawCard(card, { step: 'design-first', picks: {} }, { canAnswer: true }).querySelector<HTMLButtonElement>('.qc-send')!;

    expect([send.textContent, send.disabled]).toEqual(['Skip all 3', false]);
  });

  it('disables Send on a lone question with nothing picked, and everything while a Send is under way', () => {
    const lone = questionLedger([reply('r1', '1. Which? {#lone-one}\n   - A) x\n   - B) y')]).cards.get('reply:r1')!;

    expect(drawCard(lone, undefined, { canAnswer: true }).querySelector('.qc-send')?.hasAttribute('disabled')).toBe(true);

    const sending = drawCard(card, { step: 'design-first', picks: { 'design-first': { letters: ['A'], other: null } } }, { canAnswer: true, sending: true });

    expect(sending.querySelector('.qc-send')?.textContent).toBe('Send 1, skip 2');
    expect([...sending.querySelectorAll('.qc-option')].every((one) => one.hasAttribute('disabled'))).toBe(true);
  });

  it('is read-only with a note and no footer or X when it cannot be answered, and shows a refusal', () => {
    const ended = drawCard(card, undefined, { canAnswer: false, note: 'Session ended — open in terminal to continue.' });

    expect(ended.querySelector('.qc-footer')).toBeNull();
    expect(ended.querySelector('.qc-dismiss')).toBeNull();
    expect(ended.querySelector('.qc-note')?.textContent).toBe('Session ended — open in terminal to continue.');
    expect(drawCard(card, undefined, { canAnswer: true, error: 'That question was withdrawn.' }).querySelector('.qc-error')?.textContent).toBe('That question was withdrawn.');
  });

  it('offers Send on an earlier question once every question has its answer', () => {
    const picks = { 'source-registered': { letters: ['A'], other: null }, 'phone-layout': { letters: ['A'], other: null }, 'design-first': { letters: [], other: 'later' } };
    const view = drawCard(card, { step: 'source-registered', picks }, { canAnswer: true });

    expect([view.querySelector('.qc-send')?.textContent, view.querySelector('.qc-next')]).toEqual(['Send 3 answers', null]);
  });

  it('folds closed questions into one line under the open ones, which opens to how each closed, the newer version linked', () => {
    const again = '1. **Design first?** Only the list? {#design-first}\n   - A) Only the list\n   - B) Both';
    const changed = questionLedger([reply('r1', NEW), reply('r2', 'Ok.\n[withdraw: source-registered — your message settled it]'), reply('r3', again)]);
    const view = drawCard(changed.cards.get('reply:r1')!, undefined, { canAnswer: true });

    expect([view.querySelector('.qc-head'), view.querySelector('.qc-skip'), view.querySelector('.qc-ask')?.textContent, view.querySelectorAll('.qc-ask > .qc-dismiss').length]).toEqual([null, null, 'How should the list look?', 1]);
    expect(view.querySelector('.qc > details.closed-questions:not([open]) > summary')?.textContent).toBe('2 questions closed · 1 replaced, 1 withdrawn');
    expect([...view.querySelectorAll('.closed-topic')].map((topic) => topic.textContent)).toEqual(['Source registration · withdrawn by the session: "your message settled it"', expect.stringMatching(/replaced by a newer version$/)]);
    expect([view.querySelector('.qc-link')?.textContent, view.querySelector('.qc-link')?.getAttribute('data-target-card')]).toEqual(['newer version', 'reply:r3']);
    expect(view.querySelector('.qc-send')?.textContent).toBe('Send answer');
  });

  it('turns into one line once every question is answered, also while the answer is being sent, which links to no message yet', () => {
    const answered = questionLedger([
      reply('r1', NEW),
      { type: 'message', id: 'm1', text: '[answers]', withdrawn: false, delivery: 'sent', at: 20, answers: ['source-registered', 'phone-layout', 'design-first'].map((slug) => ({ replyId: 'r1', slug, letters: ['A'], other: '', via: 'card' as const })) },
    ]);
    const card = answered.cards.get('reply:r1')!;
    const sending = { ...card, questions: card.questions.map((one) => ({ ...one, answer: { ...one.answer!, sending: true } })) };

    for (const [one, links] of [[card, 3], [sending, 0]] as const) {
      const view = drawCard(one, undefined, { canAnswer: true });

      expect(view.querySelector('.question-card')).toBeNull();
      expect(view.querySelector('summary')?.textContent).toBe('3 questions answered');
      expect(view.querySelectorAll('.qc-link')).toHaveLength(links);
    }
  });

  it('opens to each question whole, the chosen options marked, with the comment and a link to the message', () => {
    const ask = ['1. **Port.** Which port? {#port-choice}', '   The default is taken.', '   - A) 8765 (recommended): nothing changes', '   - B) 8799', '2. Keep the old route for now? {#keep-route}', '   - A) Keep it', '   - B) Remove it'].join('\n');
    const mixed = questionLedger([reply('r1', ask), { type: 'message', id: 'm1', text: '[answers]', withdrawn: false, delivery: 'sent', at: 20, answers: [{ replyId: 'r1', slug: 'port-choice', letters: ['A'], other: 'and log it', via: 'card' }, { replyId: 'r1', slug: 'keep-route', letters: [], other: '', via: 'card', dismissed: true }] }]);
    const view = drawCard(mixed.cards.get('reply:r1')!, undefined, { canAnswer: true });

    expect(view.querySelector('summary')?.textContent).toBe('2 questions closed · 1 answered, 1 skipped');
    expect([...view.querySelectorAll('.closed-question')].map((one) => [one.querySelector('.closed-topic')!.textContent, one.querySelector('.closed-text')!.textContent!.trim(), [...one.querySelectorAll('.closed-options > li')].map((option) => `${option.classList.contains('chosen') ? '✓ ' : ''}${option.textContent!.trim()}`), one.querySelector('.closed-comment')?.textContent])).toEqual([
      ['Port · answered in your message', 'Which port?', ['✓ 8765RecommendedNothing changes', '8799'], 'Your comment: and log it'],
      ['skipped', 'Keep the old route for now?', ['Keep it', 'Remove it'], undefined],
    ]);
    expect(view.querySelector('.closed-context')?.textContent?.trim()).toBe('The default is taken.');
    expect(view.querySelector('.qc-link')?.getAttribute('data-target')).toBe('m1');
  });

  it('offers Answer after the line of a closed card with a skipped question, which opens the skipped ones alone', () => {
    const ask = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove\n3. Which color? {#color-choice}\n   - A) Red\n   - B) Blue';
    const answer = (dismissed: string[], delivery: 'sent' | 'open' = 'sent') => questionLedger([reply('r1', ask), { type: 'message', id: 'm1', text: '[answers]', withdrawn: false, delivery, at: 20, answers: ['port-choice', 'keep-route', 'color-choice'].map((slug) => (dismissed.includes(slug) ? { replyId: 'r1', slug, letters: [], other: '', via: 'card' as const, dismissed: true } : { replyId: 'r1', slug, letters: ['A'], other: '', via: 'card' as const })) }]).cards.get('reply:r1')!;
    const skipped = answer(['keep-route', 'color-choice']);
    const actions = noActions();
    const button = (card: LedgerCard, canAnswer = true) => drawCard(card, undefined, { canAnswer }, actions).querySelector<HTMLButtonElement>('.qc-reopen');

    button(skipped)!.click();
    expect(vi.mocked(actions.reopen).mock.calls).toEqual([['reply:r1']]);
    // None skipped, the session takes no answer, or the answers are still on their way.
    expect([button(answer([])), button(skipped, false), button(answer(['keep-route'], 'open'))]).toEqual([null, null, null]);

    const view = drawCard(skipped, { step: 'color-choice', picks: {}, reopened: true }, { canAnswer: true }, actions);

    expect([...view.querySelectorAll('.qc-tab')].map((tab) => tab.getAttribute('data-slug'))).toEqual(['keep-route', 'color-choice']);
    expect(view.querySelector('.closed-questions > summary')?.textContent).toBe('1 question answered');
    // Left blank they are skipped already, so Send needs an answer.
    expect([view.querySelector('.qc-send')?.textContent, view.querySelector<HTMLButtonElement>('.qc-send')?.disabled]).toEqual(['Send answer', true]);
    expect(view.querySelector('.qc-dismiss')?.getAttribute('aria-label')).toBe('Close');
  });

  it('says how many more questions wait after the first four', () => {
    const six = Array.from({ length: 6 }, (_, index) => `${index + 1}. Question ${index + 1}? {#question-${index + 1}}\n   - A) x\n   - B) y`).join('\n');
    const view = drawCard(questionLedger([reply('r9', six)]).cards.get('reply:r9')!, undefined, { canAnswer: true });

    expect([...view.querySelectorAll('.qc-tab')].map((tab) => tab.textContent)).toEqual(['Question 1', 'Question 2', 'Question 3', 'Question 4']);
    expect(view.querySelector('.qc-later')?.textContent).toBe('2 more questions after these');
  });

  it('escapes what the session wrote in the slug-free parts it does not render as Markdown', () => {
    const tricky = questionLedger([reply('r1', '1. **<b>Topic</b>.** Which? {#tricky-one}\n   - A) x\n   - B) y\n2. And? {#second-one}\n   - A) x\n   - B) y')]);

    expect(drawCard(tricky.cards.get('reply:r1')!, undefined, { canAnswer: true }).innerHTML).toContain('&lt;b&gt;Topic&lt;/b&gt;');
  });

  it("calls the card's actions from its controls with the card, the question and the option", () => {
    const actions = noActions();
    const view = drawCard(card, { step: 'phone-layout', picks: { 'phone-layout': { letters: ['B'], other: null } } }, { canAnswer: true }, actions);

    view.querySelector<HTMLButtonElement>('.qc-option[data-letter="A"]')!.click();
    view.querySelector<HTMLButtonElement>('.qc-next')!.click();
    view.querySelector<HTMLButtonElement>('.qc-tab[data-slug="design-first"]')!.click();
    const comment = view.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

    comment.value = 'both';
    comment.dispatchEvent(new Event('input', { bubbles: true }));
    view.querySelector('.qc-option')!.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    view.querySelector<HTMLButtonElement>('.qc-dismiss')!.click();

    expect(vi.mocked(actions.pick).mock.calls).toEqual([['reply:r1', 'phone-layout', 'A']]);
    expect(vi.mocked(actions.step).mock.calls).toEqual([['reply:r1', 'next'], ['reply:r1', 'design-first']]);

    drawCard(card, { step: 'phone-layout', picks: {} }, { canAnswer: true }, actions).querySelector<HTMLButtonElement>('.qc-skip')!.click();
    expect(vi.mocked(actions.step).mock.lastCall).toEqual(['reply:r1', 'next']);
    expect(vi.mocked(actions.dismissAll).mock.calls).toEqual([['reply:r1']]);
    expect(vi.mocked(actions.comment).mock.calls).toEqual([['reply:r1', 'phone-layout', 'both', comment]]);
    expect(vi.mocked(actions.key).mock.calls.map(([key, event]) => [key, event.key])).toEqual([['reply:r1', '2']]);

    const last = drawCard(card, { step: 'design-first', picks: { 'design-first': { letters: ['A'], other: null } } }, { canAnswer: true }, actions);

    last.querySelector<HTMLButtonElement>('.qc-send')!.click();
    expect(vi.mocked(actions.send).mock.calls).toEqual([['reply:r1']]);
  });

  it('keeps the Comment field and its caret while the card draws again with what was typed', () => {
    const div = document.createElement('div');
    const draw = (other: string | null) =>
      render(
        <MarkdownLinksContext.Provider value={markdownHandlers()}>
          <CardActionsContext.Provider value={noActions()}>
            <QuestionCard card={card} draft={{ step: 'source-registered', picks: { 'source-registered': { letters: ['A'], other } } }} render={{ canAnswer: true }} />
          </CardActionsContext.Provider>
        </MarkdownLinksContext.Provider>,
        div,
      );

    document.body.append(div);
    draw(null);
    const field = div.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

    field.focus();
    field.value = 'abcd';
    field.setSelectionRange(2, 2);
    draw('abcd');
    expect(div.querySelector('textarea.qc-comment')).toBe(field);
    expect(document.activeElement).toBe(field);
    expect([field.value, field.selectionStart, field.selectionEnd]).toEqual(['abcd', 2, 2]);
    div.remove();
  });

  it('sizes the Comment field to its text as it is drawn, typed in and drawn for another question, up to a third of the visible height', () => {
    // jsdom lays nothing out: a line of text is 20 px of scroll height, with 10 px of padding.
    const scroll = vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLTextAreaElement) {
      return 10 + 20 * this.value.split('\n').length;
    });
    const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(420);
    const div = document.createElement('div');
    const draw = (step: string, other: string) =>
      act(() =>
        render(
          <MarkdownLinksContext.Provider value={markdownHandlers()}>
            <CardActionsContext.Provider value={noActions()}>
              <QuestionCard card={card} draft={{ step, picks: { [step]: { letters: [], other } } }} render={{ canAnswer: true }} />
            </CardActionsContext.Provider>
          </MarkdownLinksContext.Provider>,
          div,
        ),
      );
    const field = () => div.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
    const type = (text: string) => {
      field().value = text;
      field().dispatchEvent(new Event('input', { bubbles: true }));
    };

    try {
      draw('source-registered', 'one\ntwo\nthree');
      expect([field().style.height, field().style.maxHeight]).toEqual(['70px', '140px']);
      type('one\ntwo\nthree\nfour');
      expect(field().style.height).toBe('90px');
      type('one');
      expect(field().style.height).toBe('30px');
      draw('phone-layout', 'a\nb');
      expect(field().style.height).toBe('50px');
      // A phone's keyboard opening shrinks the visible height without a draw.
      height.mockReturnValue(300);
      window.dispatchEvent(new Event('resize'));
      expect(field().style.maxHeight).toBe('100px');
      const gone = field();

      act(() => render(null, div));
      height.mockReturnValue(900);
      window.dispatchEvent(new Event('resize'));
      expect(gone.style.maxHeight).toBe('100px');
    } finally {
      scroll.mockRestore();
      height.mockRestore();
    }
  });

  it('announces the step for assistive readers', () => {
    expect(stepAnnouncement(card, { step: 'phone-layout', picks: {} })).toBe('Question 2 of 3: How should the list look?');
  });
});

describe('the card keys (design § 6)', () => {
  it('picks by place with 1–8, moves with Down and Up, goes on with Enter and back with Backspace, takes no letters, and leaves a field\'s typing alone', () => {
    expect(cardKeyAction('2', false)).toEqual({ type: 'pick', index: 1 });
    expect(cardKeyAction('8', false)).toEqual({ type: 'pick', index: 7 });
    expect(cardKeyAction('9', false)).toBeNull();
    expect(cardKeyAction('ArrowDown', false)).toEqual({ type: 'move', by: 1 });
    expect(cardKeyAction('ArrowUp', false)).toEqual({ type: 'move', by: -1 });
    expect(cardKeyAction('b', false)).toBeNull();
    expect(cardKeyAction('O', false)).toBeNull();
    expect(cardKeyAction('2', true)).toBeNull();
    expect(cardKeyAction('ArrowDown', true)).toBeNull();
    expect(cardKeyAction('Enter', false)).toEqual({ type: 'forward' });
    expect(cardKeyAction('Backspace', false)).toEqual({ type: 'back' });
    expect(cardKeyAction('z', false)).toBeNull();
  });
});

describe('an answer message (design § 4)', () => {
  it('hides the tag and the slugs, shows each line as "Short question: Choice", with no header', () => {
    const ledger = questionLedger([reply('r1', NEW), { type: 'message', id: 'm1', text: 'x', withdrawn: false, delivery: 'sent', at: 20, answers: [{ replyId: 'r1', slug: 'source-registered', letters: ['A'], other: '', via: 'card' }] }]);
    const text = '[voice] [answers]\n- source-registered: Register on save, or after its connection check? → A) Register on save\n- design-first: Mock it up first? → Comment: a → b\n- phone-layout: How should the list look? → No answer (dismissed)\n- old-one: Which? → B) Two; C) Three';
    const view = drawBubble(text, ledger.answers.get('m1')!);

    expect(isAnswerMessage(text)).toBe(true);
    expect(isAnswerMessage('source-registered A')).toBe(false);
    expect([...view.querySelectorAll('.answers-line')].map((line) => [line.querySelector('.answers-question')?.textContent, line.querySelector('.answers-answer, .answers-dismissed')?.textContent])).toEqual([
      ['Source registration:', 'Register on save'],
      ['Mock it up first?', 'Comment: a → b'],
      ['How should the list look?', 'Skipped'],
      ['Which?', 'Two; Three'],
    ]);
    // An unknown question's comment keeps what looks like a letter, and an older Other line reads as a comment.
    expect(drawBubble('[answers]\n- gone-one: Which? → B) Two; Comment: Step A; B) keep it', []).querySelector('.answers-answer')?.textContent).toBe('Two; Comment: Step A; B) keep it');
    expect(drawBubble('[answers]\n- gone-one: Which? → B) Two; Comment: Step A', []).querySelector('.answers-answer')?.textContent).toBe('Two; Comment: Step A');
    expect(drawBubble('[answers]\n- gone-one: Which? → Comment: mine', []).querySelector('.answers-answer')?.textContent).toBe('Comment: mine');
    expect(view.querySelector('.answers-line')?.getAttribute('data-tip')).toBe('Register on save, or after its connection check?');
    // A line that shows its whole question repeats it in no tooltip.
    expect([...view.querySelectorAll('.answers-line')].map((line) => line.getAttribute('data-tip'))).toEqual(['Register on save, or after its connection check?', null, null, null]);
    expect(view.querySelectorAll('.answers-bubble > :not(.answers-line), button')).toHaveLength(0);
    expect(view.textContent).not.toMatch(/source-registered|design-first|phone-layout|old-one/);
    expect(view.textContent).not.toContain('[answers]');
  });
});

describe('a multi-choice question', () => {
  it('says that several can be chosen, with check marks, a hint the group names, and the closing request said once', () => {
    const multi = questionLedger([reply('r1', '1. Which pages need the header? Select all that apply. {#header-pages}\n   - A) List\n   - B) Settings\n   - C) Voice')]);
    const view = drawCard(multi.cards.get('reply:r1')!, { step: 'header-pages', picks: { 'header-pages': { letters: ['A', 'C'], other: 'and the phone' } } }, { canAnswer: true });
    const hint = view.querySelector('.qc-hint')!;

    expect(view.querySelector('.qc-question')?.textContent).toBe('Which pages need the header?');
    expect(hint.textContent).toBe('Select all that apply');
    expect(view.querySelector('.qc-options')?.getAttribute('role')).toBe('group');
    expect(view.querySelector('.qc-options')?.getAttribute('aria-describedby')).toBe(hint.id);
    expect([...view.querySelectorAll('.qc-option')].map((one) => [one.getAttribute('role'), one.getAttribute('aria-checked'), one.querySelector('.qc-mark')?.className])).toEqual([
      ['checkbox', 'true', 'qc-mark qc-mark-checkbox'],
      ['checkbox', 'false', 'qc-mark qc-mark-checkbox'],
      ['checkbox', 'true', 'qc-mark qc-mark-checkbox'],
    ]);
    expect(view.querySelector<HTMLTextAreaElement>('textarea.qc-comment')?.value).toBe('and the phone');
    expect(view.querySelector('.qc-sr')?.textContent).toBe('Question 1 of 1: Which pages need the header? Select all that apply.');
  });

  it('counts a quick second click on a question that takes several, but not one that lands on it from another question', () => {
    const several = questionLedger([reply('r1', '1. Port? Select all that apply. {#port}\n   - A) 1\n   - B) 2\n2. Pages? Select all that apply. {#pages}\n   - A) List\n   - B) Settings')]).cards.get('reply:r1')!;
    const div = document.createElement('div');
    const actions = noActions();
    const draw = (step: string): void =>
      render(
        <MarkdownLinksContext.Provider value={markdownHandlers()}>
          <CardActionsContext.Provider value={actions}>
            <QuestionCard card={several} draft={{ step, picks: {} }} render={{ canAnswer: true }} />
          </CardActionsContext.Provider>
        </MarkdownLinksContext.Provider>,
        div,
      );
    const click = (detail: number): boolean => div.querySelector('.qc-option')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));

    draw('port');
    click(1);
    click(2);
    expect(actions.pick).toHaveBeenCalledTimes(2);
    draw('pages');
    click(2);
    expect(actions.pick).toHaveBeenCalledTimes(2);
    click(1);
    click(2);
    expect(actions.pick).toHaveBeenCalledTimes(4);
  });

  it('shows the hint for a question an older phrase made multi-choice, keeping its text', () => {
    const multi = questionLedger([reply('r1', '1. Where? Pick one or more. {#where-shown}\n   - A) Web\n   - B) Dock')]);
    const view = drawCard(multi.cards.get('reply:r1')!, undefined, { canAnswer: true });

    expect(view.querySelector('.qc-question')?.textContent).toBe('Where? Pick one or more.');
    expect(view.querySelector('.qc-hint')?.textContent).toBe('Select all that apply');
  });
});

describe('an answer line\'s question', () => {
  it('ends in a colon, which replaces a full stop and gives way to a question or exclamation mark', () => {
    expect(briefLead('Port')).toBe('Port:');
    expect(briefLead('The page has no menu.')).toBe('The page has no menu:');
    expect(briefLead('Design first?')).toBe('Design first?');
  });
});

describe('the waiting chip', () => {
  it('counts every open question, and goes to them on a click', () => {
    const div = document.createElement('div');
    const go = vi.fn();

    render(<QuestionsChip count={1} hidden={false} go={go} />, div);
    expect(div.textContent).toBe('1 question waiting');
    div.querySelector('button')!.click();
    expect(go).toHaveBeenCalledTimes(1);
    render(<QuestionsChip count={5} hidden={false} go={go} />, div);
    expect(div.textContent).toBe('5 questions waiting');
  });
});

describe('the card\'s styles', () => {
  it('never scroll or take touch gestures, so a vertical pan over a card scrolls the conversation', () => {
    const css = readFileSync(join(__dirname, '../questionCard.css'), 'utf8');

    expect(css).not.toMatch(/overflow(?:-[xy])?\s*:\s*(?:auto|scroll)/);
    expect(css).not.toMatch(/touch-action\s*:\s*(?:none|pan-x|pinch-zoom)/);
    // Only the Comment field sets it, back to auto, over the page's own rule for text fields.
    expect(css.match(/overscroll-behavior[^;]*/g)).toEqual(['overscroll-behavior: auto']);
  });
});
