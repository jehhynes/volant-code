/**
 * The question card: one question at a time, with progress dots, the topic, question and
 * context, full-width options with their descriptions and no letters, a Comment field, Back and Next or Send; its closed
 * questions as one line under it, or alone once none is open. Its controls call the card's actions (`CardActions`). It never scrolls or handles touch itself, so a pan over it scrolls the
 * conversation.
 */
import type { ComponentChild } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { grow, GrowingText } from '../dialogs/grow.js';
import { handlersContext } from '../shell/handlersContext.js';
import { MenuButton, MenuRow } from '../shell/menu.js';
import { menuPlace } from '../shell/menuPlace.js';
import { commentFieldId } from './cardDictation.js';
import type { CardDictationState } from './cardDictation.js';
import { composerMax } from './composer.js';
import { cardLater, draftAnswers, sendLabel, withoutMultiAsk } from './questionDisplay.js';
import { cardSteps, currentStep, picked, plain } from '@volant/shared/conversation/questions';
import type { CardDraft, LedgerCard, LedgerQuestion } from '@volant/shared/routes/questionRoutes';
import { renderCardText, renderInline } from '../markdown/markdown.js';
import { trusted } from '../markdown/trusted.js';
import { MarkdownBody } from '../markdown/markdownLinks.js';
import { CARD_MIC_TIPS, LiveWords, MicButton, useLiveWords } from './voiceControls.js';

/** What a card's controls do, given by the conversation that draws it. */
export interface CardActions {
  /** Picks or drops an option's letter of a question. */
  pick(card: string, slug: string, letter: string): void;
  /** Moves to the step before or after, or to a question by its slug. */
  step(card: string, to: 'back' | 'next' | string): void;
  send(card: string): void;
  /** Skips a question; the session is told with the next answers. */
  dismiss(card: string, slug: string): void;
  /** The Comment field of a question was typed in. */
  comment(card: string, slug: string, text: string, field: HTMLTextAreaElement): void;
  /** The Comment field's mic: starts dictation into the question's comment, or stops it (cardDictation.ts). */
  dictate(card: string, slug: string): void;
  stopDictation(card: string, slug: string): void;
  /** A key pressed while the card has the focus (`cardKeyAction`). */
  key(card: string, event: KeyboardEvent): void;
  /** Shows a card, or the message that answered one. */
  gotoCard(card: string): void;
  gotoMessage(id: string): void;
}

/** The card actions of the conversation that draws the cards. */
export const CardActionsContext = handlersContext<CardActions>('A question card');

/** What a card needs besides its ledger entry and draft. */
export interface CardRender {
  /** Whether the card takes answers: the composer could send. */
  canAnswer: boolean;
  /** Why it cannot, shown under it, such as an ended session; null for none. */
  note?: string | null;
  /** A Send is under way. */
  sending?: boolean;
  /** Why the last Send was refused; null for none. */
  error?: string | null;
  /** The cards' mic (`CARD_MIC_OFF` for a card it does not take dictation for); null or left out where the browser has no speech recognition. */
  mic?: CardDictationState | null;
}

/**
 * Opens a card's menu above its button where the visible room below it in the box that scrolls the card is short and the room above is longer
 * (`menuPlace`, measured in that box as far as the viewport shows it, since the box clips the card). The card never scrolls, so its menu, a row
 * or two, keeps its height.
 */
function placeCardMenu(anchor: HTMLElement): void {
  const menu = anchor.querySelector<HTMLElement>('.qc-menu');
  const scroller = anchor.closest<HTMLElement>('.scroll');

  if (menu === null || scroller === null) return;
  menu.classList.remove('flip-y');

  const box = scroller.getBoundingClientRect();
  const top = Math.max(box.top, 0);
  const bottom = Math.min(box.bottom, document.documentElement.clientHeight);

  if (bottom <= top) return;

  const inBox = (rect: DOMRect) => ({ left: rect.left - box.left, right: rect.right - box.left, top: rect.top - top, bottom: rect.bottom - top, width: rect.width, height: rect.height });

  menu.classList.toggle('flip-y', menuPlace(inBox(anchor.getBoundingClientRect()), inBox(menu.getBoundingClientRect()), { width: box.width, height: bottom - top }).flipY);
}

/** A description as a sentence: its first letter in capitals, as the card shows it on a line of its own. */
function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A question's short form as an answer line starts it: "Port:", "The page has no menu:", or "Design first?" as it is. */
export function briefLead(brief: string): string {
  return /[?!:]$/.test(brief) ? brief : `${brief.replace(/\.$/, '')}:`;
}

/** How a question closed, after its topic: "answered in your message", "replaced by a newer version", withdrawn with its reason, or "skipped". */
function HowClosed({ one }: { one: LedgerQuestion }) {
  const actions = CardActionsContext.use();
  const { answer } = one;

  if (one.state === 'withdrawn') {
    return <>{one.reason === null ? 'withdrawn by the session' : `withdrawn by the session: "${one.reason}"`}</>;
  }

  if (one.state === 'dismissed') {
    return <span data-tip={answer === null ? 'The session is told with your next answers.' : 'The session was told.'}>skipped</span>;
  }

  if (one.state === 'replaced') {
    const to = one.replacedBy?.split('#')[0];

    return (
      <>
        {'replaced by a '}
        {to === undefined ? 'newer version' : (
          <button type="button" class="qc-link" data-target-card={to} onClick={() => actions.gotoCard(to)}>
            newer version
          </button>
        )}
      </>
    );
  }

  return answer === null || answer.sending ? (
    <>answered</>
  ) : (
    <>
      {'answered in '}
      <button type="button" class="qc-link" data-target={answer.messageId} onClick={() => actions.gotoMessage(answer.messageId)}>
        your message
      </button>
    </>
  );
}

/** Whether no question of a card is open, so it shows as one line that opens to its questions (`ClosedQuestions`). */
export function allClosed(card: LedgerCard): boolean {
  return card.questions.every((one) => one.state !== 'open');
}

/** A card's text drawn as Markdown blocks. */
const block = (text: string): ComponentChild => trusted(renderCardText(text));

/** An option's text: its name, whether it is recommended, and what choosing it does. */
function OptionText({ option }: { option: LedgerQuestion['question']['options'][number] }) {
  return (
    <span class="qc-option-body">
      <MarkdownBody tag="span" class="qc-label" webLinks={false}>{trusted(renderInline(option.label))}</MarkdownBody>
      {option.recommended ? <span class="qc-recommended">Recommended</span> : null}
      {option.description === '' ? null : <MarkdownBody tag="span" class="qc-desc" webLinks={false}>{block(sentenceCase(option.description))}</MarkdownBody>}
    </span>
  );
}

/** One closed question in an opened fold: its topic and how it closed, the question whole, its options with the chosen ones marked, and the comment. */
function ClosedQuestion({ one }: { one: LedgerQuestion }) {
  const { question, answer } = one;
  const text = withoutMultiAsk(question);
  const chosen = one.state === 'answered' ? (answer?.letters ?? []) : [];

  return (
    <li class="closed-question">
      <div class="closed-topic">
        {question.topic === null ? null : <span>{question.topic} · </span>}
        <HowClosed one={one} />
      </div>
      <MarkdownBody class="closed-text" webLinks={false}>{trusted(renderInline(text))}</MarkdownBody>
      {question.context === '' ? null : <MarkdownBody class="closed-context" webLinks={false}>{block(question.context)}</MarkdownBody>}
      <ul class="closed-options">
        {question.options.map((option) => {
          const on = chosen.includes(option.letter);

          return (
            <li class={on ? 'chosen' : undefined}>
              <span class={`codicon codicon-${on ? 'check' : 'circle-small'}`} role={on ? 'img' : undefined} aria-label={on ? 'Chosen' : undefined} aria-hidden={on ? undefined : 'true'}></span>
              <OptionText option={option} />
            </li>
          );
        })}
      </ul>
      {one.state === 'answered' && answer !== null && answer.other !== '' ? <div class="closed-comment">Your comment: {answer.other}</div> : null}
    </li>
  );
}

/** Closed questions in words: "1 question answered", or "3 questions closed · 2 answered, 1 withdrawn" where they closed differently. */
function closedLabel(questions: readonly LedgerQuestion[]): string {
  const total = `${questions.length} question${questions.length === 1 ? '' : 's'}`;
  const counts = ([['answered', 'answered'], ['replaced', 'replaced'], ['withdrawn', 'withdrawn'], ['dismissed', 'skipped']] as const)
    .map(([state, word]) => ({ count: questions.filter((one) => one.state === state).length, word }))
    .filter(({ count }) => count > 0);

  return counts.length === 1 ? `${total} ${counts[0]!.word}` : `${total} closed · ${counts.map(({ count, word }) => `${count} ${word}`).join(', ')}`;
}

/** Closed questions, however each closed: one muted line, which opens to them; alone once a card has no question open, else under its open ones. */
function ClosedQuestions({ questions }: { questions: readonly LedgerQuestion[] }) {
  return (
    <details class="fold closed-questions">
      <summary>
        <span class="codicon codicon-chevron-right fold-chevron" aria-hidden="true"></span>
        <span>{closedLabel(questions)}</span>
      </summary>
      <ul class="closed-list">
        {questions.map((one) => (
          <ClosedQuestion one={one} />
        ))}
      </ul>
    </details>
  );
}

/** What a multi-choice question's card says under it. */
const MULTI_HINT = 'Select all that apply';

/** The words an assistive reader hears for a step: "Question 2 of 3: How should the source list look on a phone?" */
export function stepAnnouncement(card: LedgerCard, draft: CardDraft | undefined): string {
  const steps = cardSteps(card);
  const current = currentStep(card, draft);

  return current === null ? '' : `Question ${steps.indexOf(current) + 1} of ${steps.length}: ${withoutMultiAsk(current.question).replace(/[*_`]/g, '')}${current.question.multi ? ` ${MULTI_HINT}.` : ''}`;
}

/** The width of a box's scrollbar gutter, which its stylesheet keeps while it does not scroll; 0 where scrollbars overlay the text. */
export function gutterOf(box: HTMLElement): number {
  const style = getComputedStyle(box);

  return Math.max(0, box.offsetWidth - box.clientWidth - (parseFloat(style.borderLeftWidth) || 0) - (parseFloat(style.borderRightWidth) || 0));
}

/** Sizes a Comment field to its text, up to the composer's tallest. */
function sizeComment(box: HTMLTextAreaElement): void {
  box.style.maxHeight = `${composerMax(window)}px`;
  grow(box);
}

/**
 * A question's Comment field, which grows with its text from two rows up to the composer's tallest, then scrolls; with the mic at its bottom right
 * where the browser has speech recognition and the card takes answers, and while it takes dictation, the words that may still change dimmed after
 * the text, as in the composer. The mic stops, its last words added, once the field shows another question, takes no answers or goes.
 */
function CommentField({ card, slug, value, locked, mic }: { card: string; slug: string; value: string; locked: boolean; mic: CardDictationState | null }) {
  const actions = CardActionsContext.use();
  const box = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLDivElement>(null);
  // A field taking dictation keeps its mic while the card is locked only by the connection dropping, since the words go into the field;
  // dictation stops by itself when the question or the session no longer takes them (cardDictation.ts).
  const dictating = mic !== null && mic.card === card && mic.slug === slug && (mic.mic !== 'off' || mic.live !== '');
  const shows = mic !== null && (!locked || dictating);
  const mine = shows && mic.card === card && mic.slug === slug ? mic : null;
  const live = mine?.live ?? '';

  useLiveWords(box, mirror, live, sizeComment);
  // The mic keeps left of the field's scrollbar.
  useLayoutEffect(() => {
    if (box.current !== null && field.current !== null) field.current.style.setProperty('--qc-gutter', `${gutterOf(box.current)}px`);
  });
  useLayoutEffect(() => (shows ? () => actions.stopDictation(card, slug) : undefined), [shows, card, slug]);

  return (
    <div class={`qc-comment-field${shows ? ' qc-with-mic' : ''}${live === '' ? '' : ' live-showing'}`} ref={field}>
      <GrowingText
        boxRef={box}
        id={commentFieldId(card, slug)}
        class="qc-comment"
        data-slug={slug}
        rows={2}
        max={() => composerMax(window)}
        placeholder="Add to your choice, or answer in your own words"
        disabled={locked && !dictating}
        value={value}
        onInput={(event) => actions.comment(card, slug, event.currentTarget.value, event.currentTarget)}
        onScroll={(event) => {
          if (mirror.current !== null) mirror.current.scrollTop = event.currentTarget.scrollTop;
        }}
      />
      {shows ? <LiveWords text={value} live={live} mirror={mirror} /> : null}
      {shows ? <MicButton state={mine?.mic ?? 'off'} tips={CARD_MIC_TIPS} start={() => actions.dictate(card, slug)} stop={() => actions.stopDictation(card, slug)} /> : null}
    </div>
  );
}

/** A question card: the open stepper over its closed questions, or one line that opens to the questions once none is open (`ClosedQuestions`). */
export function QuestionCard({ card, draft, render }: { card: LedgerCard; draft: CardDraft | undefined; render: CardRender }) {
  const actions = CardActionsContext.use();
  const key = card.key;
  const steps = cardSteps(card);
  const closed = card.questions.filter((one) => one.state !== 'open');
  const later = cardLater(card);
  const note = render.note == null ? null : <p class="qc-note">{render.note}</p>;

  if (allClosed(card)) {
    return <ClosedQuestions questions={card.questions} />;
  }

  const current = currentStep(card, draft)!;
  const at = steps.indexOf(current);
  const question = current.question;
  const slug = question.slug;
  const pick = draft?.picks[slug];
  const locked = !render.canAnswer || render.sending === true;
  const dots = steps.map((one, index) => {
    const done = picked(draft?.picks[one.question.slug]);

    return (
      <button
        type="button"
        class={`qc-dot${index === at ? ' qc-current' : ''}${done ? ' qc-filled' : ''}`}
        data-slug={one.question.slug}
        aria-label={`Question ${index + 1}${done ? ', answered' : ''}`}
        aria-current={index === at ? 'step' : undefined}
        onClick={() => actions.step(key, one.question.slug)}
      ></button>
    );
  });
  const menu = render.canAnswer ? (
    <MenuButton as="span" anchor="qc-menu-anchor" place={placeCardMenu} look="icon" class="qc-menu-button" data={{ 'data-card': key }} name="More actions" title="More actions" icon="ellipsis">
      {(close) => (
        <span class="qc-menu" role="menu">
          <MenuRow
            class="qc-dismiss"
            data={{ 'data-slug': slug }}
            title="Skip this question; the session is told with your next answers"
            label="Skip this question"
            onClick={() => {
              close();
              actions.dismiss(key, slug);
            }}
          />
        </span>
      )}
    </MenuButton>
  ) : null;
  const shown = withoutMultiAsk(question);
  const hintId = `qc-hint-${key}-${slug}`;
  const role = question.multi ? 'checkbox' : 'radio';
  const commentId = commentFieldId(key, slug);
  // A comment's dictated words that may still change answer its question too: Send adds them as they are (`beforeSend`).
  const heard = render.mic?.card === key && render.mic.live.trim() !== '' ? render.mic.slug : null;
  const count = draftAnswers(card, draft).length + (heard !== null && !picked(draft?.picks[heard]) ? 1 : 0);
  const last = at === steps.length - 1;

  return (
    <div
      class="question-card qc"
      data-card={key}
      data-card-key={key}
      data-step={slug}
      role="group"
      aria-label={`Questions: question ${at + 1} of ${steps.length}`}
      tabIndex={-1}
      onKeyDown={(event) => (event.target as Element).closest('.qc-menu-anchor') === null && actions.key(key, event)}
    >
      <div class="qc-head">
        <span class="qc-progress">
          {`Question ${at + 1} of ${steps.length}`}
        </span>
        {steps.length > 1 ? <span class="qc-dots">{dots}</span> : null}
        {menu}
      </div>
      <span class="qc-sr" aria-live="polite">
        {stepAnnouncement(card, draft)}
      </span>
      {question.topic === null ? null : <div class="qc-topic">{question.topic}</div>}
      <MarkdownBody class="qc-question" webLinks={false}>{trusted(renderInline(shown))}</MarkdownBody>
      {question.context === '' ? null : <MarkdownBody class="qc-context" webLinks={false}>{block(question.context)}</MarkdownBody>}
      {question.multi ? (
        <div class="qc-hint" id={hintId}>
          {MULTI_HINT}
        </div>
      ) : null}
      <div class="qc-options" role={question.multi ? 'group' : 'radiogroup'} aria-label={plain(shown)} aria-describedby={question.multi ? hintId : undefined}>
        {/* The letters stay in the data only: an option shows a radio or check mark, and the keys 1 to 8 pick by position. */}
        {question.options.map((option) => {
          const on = pick?.letters.includes(option.letter) === true;

          return (
            <button type="button" class={`qc-option${on ? ' qc-selected' : ''}`} role={role} aria-checked={on ? 'true' : 'false'} data-slug={slug} data-letter={option.letter} disabled={locked} onClick={() => actions.pick(key, slug, option.letter)}>
              <span class={`qc-mark qc-mark-${role}`} aria-hidden="true"></span>
              <OptionText option={option} />
            </button>
          );
        })}
      </div>
      <div class="qc-comment-box">
        <label class="qc-comment-label" for={commentId}>
          Comment
        </label>
        <CommentField card={key} slug={slug} value={pick?.other ?? ''} locked={locked} mic={render.mic ?? null} />
      </div>
      {later === 0 ? null : (
        <p class="qc-later">
          {`${later} more question${later === 1 ? '' : 's'} after these`}
        </p>
      )}
      {render.canAnswer ? (
        <div class="qc-footer">
          <button type="button" class="qc-secondary qc-back" disabled={locked || at === 0} onClick={() => actions.step(key, 'back')}>
            Back
          </button>
          {render.error == null ? null : (
            <span class="qc-error" role="alert">
              {render.error}
            </span>
          )}
          {last ? (
            <button type="button" class="qc-primary qc-send" disabled={locked || count === 0} onClick={() => actions.send(key)}>
              {render.sending === true ? 'Sending…' : sendLabel(count, steps.length)}
            </button>
          ) : (
            <button type="button" class="qc-primary qc-next" disabled={locked || (!picked(pick) && heard !== slug)} onClick={() => actions.step(key, 'next')}>
              Next
            </button>
          )}
        </div>
      ) : null}
      {note}
      {closed.length === 0 ? null : <ClosedQuestions questions={closed} />}
    </div>
  );
}

/**
 * What a key pressed while a card has the focus does (design § 6): 1–8 pick the option at that place, since the card shows no letters, Down and
 * Up move the focus between its options, Enter goes on or sends, Backspace goes back.
 */
export function cardKeyAction(key: string, inField: boolean): { type: 'pick'; index: number } | { type: 'move'; by: 1 | -1 } | { type: 'forward' } | { type: 'back' } | null {
  if (inField) {
    return null;
  }

  if (key === 'ArrowDown' || key === 'ArrowUp') {
    return { type: 'move', by: key === 'ArrowDown' ? 1 : -1 };
  }

  if (/^[1-8]$/.test(key)) {
    return { type: 'pick', index: Number(key) - 1 };
  }

  return key === 'Enter' ? { type: 'forward' } : key === 'Backspace' ? { type: 'back' } : null;
}
