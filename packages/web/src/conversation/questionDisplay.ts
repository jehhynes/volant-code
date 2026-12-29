import { t } from '../language/pageTexts.js';
import { BATCH, FENCE, TICK_SLUG, WITHDRAW, cardSteps, currentStep, parseBlocks, picked, plain, taggedLines } from '@volant/shared/conversation/questions';
import type { CardDraft, CardPick, LedgerCard, LedgerQuestion, Question } from '@volant/shared/routes/questionRoutes';

/** The Markdown's lines, each outside fenced code passed through `change`, which drops a line by returning null; code is left as it is. */
function outsideCode(markdown: string, change: (line: string, at: number) => string | null): string {
  let fence: string | null = null;
  const kept: string[] = [];

  for (const [at, line] of markdown.replace(/\r/g, '').split('\n').entries()) {
    const fenced = FENCE.exec(line);

    if (fence !== null || fenced !== null) {
      fence = fence === null ? fenced![1]! : fenced !== null && fenced[1]!.startsWith(fence) ? null : fence;
      kept.push(line);
      continue;
    }

    const changed = change(line, at);

    if (changed !== null) {
      kept.push(changed);
    }
  }

  return kept.join('\n');
}

/**
 * A reply's Markdown as its view draws it: without its `[withdraw: …]` and `[questions]` lines, the `{#slug}` ids and the backticked slugs that
 * lead question lines, which are for the session, not the operator. `carded`: its card shows its questions, so they are left out. `tagged`:
 * the reply marks its questions with the tag, though this part of it may not hold them.
 */
export function replyText(markdown: string, carded: boolean, tagged: boolean): string {
  const blocks = parseBlocks(markdown, tagged);
  const marks = taggedLines(markdown.replace(/\r/g, '').split('\n'));

  return outsideCode(markdown, (line, at) => {
    const block = blocks.find((one) => one.first <= at && at <= one.last);

    if (WITHDRAW.test(line)) {
      return null;
    }

    // An empty line keeps the text before a question a paragraph apart from the text after it.
    if (marks[at] === 'tag' || (carded && block !== undefined)) {
      return '';
    }

    return (block?.first === at ? withoutTickSlug(line) : line).replace(/\s*\{#[a-z][a-z0-9-]{2,39}\}(\s*(?:\*\*|__)?)\s*$/, '$1');
  });
}

/** A question's line without the backticked slug that leads it. */
function withoutTickSlug(line: string): string {
  const parts = /^(\s{0,3}(?:[-*+]\s+)?(?:(?:\*\*|__)?\d{1,2}[.)](?:\*\*|__)?\s+)?(?:#{1,6}\s+)?)(.*)$/.exec(line)!;
  const tick = TICK_SLUG.exec(parts[2]!);

  return tick === null ? line : `${parts[1]}${tick[2]}`;
}

/** The request for several options at the end of a question, as "Select all that apply." or "(select all that apply)". */
const MULTI_ASK = /\s*\(?(?:select|choose|pick) (?:all|any) that apply[.!]?\)?[.]?\s*$/i;

/** A question's text as the card shows it: without a closing "Select all that apply.", which the card says in its own hint. */
export function withoutMultiAsk(question: Question): string {
  const text = question.multi ? question.text.replace(MULTI_ASK, '').trim() : question.text;

  return text === '' ? question.text : text;
}

/**
 * A question as the answered rows and the Answers bubble name it: its topic, or else its sentence that asks, without the context. Markdown,
 * as the question wrote it.
 */
export function questionBrief(question: Question): string {
  if (question.topic !== null) {
    return question.topic.replace(/[.:]$/, '');
  }

  const sentences = question.text.split(/(?<=[.?!])\s+(?=[A-Z0-9"'`*_(])/);

  return sentences.length < 2 ? question.text : (sentences.filter((one) => /\?["'`*_)]*$/.test(one)).at(-1) ?? question.text);
}

/**
 * The whole question for the tooltip of a row that names it by `questionBrief`, in plain text; null when the brief already says all of it,
 * apart from its closing punctuation, which `briefLead` may turn into a colon.
 */
export function questionLeftOut(question: Question): string | null {
  const words = (text: string): string => plain(text).replace(/\s+/g, ' ').trim();
  const bare = (text: string): string => text.replace(/[.:?!]+$/, '');
  const whole = words(question.text);

  return bare(words(questionBrief(question))) === bare(whole) ? null : whole;
}

/** What an answer chose, as the answered rows and the Answers bubble show it: the chosen labels without their letters, then "Comment: text". */
export function answerBrief(question: Question, letters: readonly string[], other: string, dismissed = false): string {
  if (dismissed) {
    return t('conversation.questions.noAnswer.status');
  }

  const picked = question.options.filter((option) => letters.includes(option.letter)).map((option) => plain(option.label));
  const free = other.replace(/\s+/g, ' ').trim();

  return [...picked, ...(free === '' ? [] : [t('conversation.questions.comment.label', { comment: free })])].join('; ');
}

/** How many open questions wait after the stepper's batch. */
export function cardLater(card: LedgerCard): number {
  return Math.max(0, card.questions.filter((one) => one.state === 'open').length - BATCH);
}

/**
 * A draft after a letter is picked, keeping the comment: a multi-choice question toggles the letter; a single-choice question takes it, or
 * drops it when it was already picked and `toggle` is on, as a click on the picked option does, so a comment can stand alone.
 */
export function pickLetter(card: LedgerCard, draft: CardDraft | undefined, slug: string, letter: string, toggle = true): CardDraft {
  const one = cardSteps(card, draft).find((step) => step.question.slug === slug);
  const base: CardDraft = { ...draft, step: slug, picks: { ...(draft?.picks ?? {}) } };

  if (one === undefined || !one.question.options.some((option) => option.letter === letter)) {
    return draft ?? base;
  }

  const pick = base.picks[slug] ?? { letters: [], other: null };
  const had = pick.letters.includes(letter);

  base.picks[slug] = {
    ...pick,
    letters: one.question.multi ? (had ? pick.letters.filter((one) => one !== letter) : [...pick.letters, letter].sort()) : had && toggle ? [] : [letter],
  };

  return base;
}

/** A draft with a question's comment set, keeping its letters. */
export function setComment(card: LedgerCard, draft: CardDraft | undefined, slug: string, text: string): CardDraft {
  const pick = draft?.picks[slug] ?? { letters: [], other: null };

  return { ...draft, step: slug, picks: { ...(draft?.picks ?? {}), [slug]: { letters: pick.letters, other: text } } };
}

/** A draft moved to the step before or after the current one, or to a step by slug; unchanged at either end. */
export function moveStep(card: LedgerCard, draft: CardDraft | undefined, to: 'back' | 'next' | string): CardDraft {
  const steps = cardSteps(card, draft);
  const at = Math.max(0, steps.indexOf(currentStep(card, draft)!));
  const target = to === 'back' ? steps[Math.max(0, at - 1)] : to === 'next' ? steps[Math.min(steps.length - 1, at + 1)] : steps.find((one) => one.question.slug === to);

  return { ...draft, step: target?.question.slug ?? draft?.step ?? null, picks: { ...(draft?.picks ?? {}) } };
}

/** Whether Send needs an answer: a lone question is answered or dismissed, and skipped questions opened again are skipped already. */
export const needsAnswer = (steps: readonly LedgerQuestion[]): boolean => steps.length === 1 || steps.every((one) => one.state === 'dismissed');

/** The questions the card's Send answers: the stepper's questions with a pick, in order. */
export function draftAnswers(card: LedgerCard, draft: CardDraft | undefined): Array<{ one: LedgerQuestion; pick: CardPick }> {
  return cardSteps(card, draft).flatMap((one) => {
    const pick = draft?.picks[one.question.slug];

    return picked(pick) ? [{ one, pick: pick! }] : [];
  });
}

/** Send's label: "Send answer" for one question, "Send 3 answers" when all are answered, "Send 2, skip 1" when some are left blank, "Skip all 3" when all are. */
export function sendLabel(answered: number, total: number): string {
  return total <= 1 ? t('conversation.card.sendAnswer.label') : answered >= total ? t('conversation.card.sendAnswers.label', { answers: total }) : answered === 0 ? t('conversation.card.skipAll.label', { questions: total }) : t('conversation.card.sendSome.label', { answered, skipped: total - answered });
}
