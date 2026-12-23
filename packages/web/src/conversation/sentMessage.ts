// A message the page sent, shown in the conversation from the press until the server's own message shows, so a send never waits on the
// server to show; and a card's answers on their way, shown on their card the same way.
import { picked } from '@volant/shared/conversation/questions';
import type { ItemView, MessageView } from '@volant/shared/routes/conversationRoutes';
import type { LedgerQuestion, QuestionsView } from '@volant/shared/routes/questionRoutes';
import { isAnswerMessage } from './answersBubble.js';
import type { SentAnswers } from './cardDraft.js';

export interface SentMessage {
  /** The page's own ID for it until the server's shows: `sending:` and a number of its own. */
  readonly id: string;
  readonly sessionId: string;
  readonly workItemId: number | null;
  readonly text: string;
  readonly origin: 'typed' | 'voice';
  readonly at: number;
  /** The server's message, once its answer came; null before. */
  readonly messageId: string | null;
  /** The messages the page held when it was sent, so the server's own, whose event may come before its answer, is told from older ones. */
  readonly known: ReadonlySet<string>;
}

let sends = 0;

/** A message sent now from the items the page holds, with no answer yet. */
export function sentMessage(items: readonly Readonly<ItemView>[], fields: Pick<SentMessage, 'sessionId' | 'workItemId' | 'text' | 'origin' | 'at'>): SentMessage {
  return { id: `sending:${++sends}`, messageId: null, known: new Set(items.flatMap((item) => (item.type === 'message' ? [item.id] : []))), ...fields };
}

/**
 * Whether the server's own message for `sent` is among `items`: by its ID once its answer came, before that a message the page did not hold
 * when it was sent with the same text, or any new answer message for a card's answers, whose text the server writes and may add dismissals to.
 */
export function arrived(sent: SentMessage, items: readonly Readonly<ItemView>[]): boolean {
  return items.some(
    (item) =>
      item.type === 'message' &&
      (sent.messageId !== null ? item.id === sent.messageId : !sent.known.has(item.id) && (item.text === sent.text || (isAnswerMessage(sent.text) && isAnswerMessage(item.text) && sameAnswers(sent.text, item.text)))),
  );
}

/** Whether a message the server wrote answers the questions a page's answer message does: each of their lines starts the same, by slug. */
function sameAnswers(sent: string, written: string): boolean {
  const slugs = (text: string) => new Set(text.split('\n').flatMap((line) => /^-\s*([a-z][a-z0-9-]{2,39}):/i.exec(line.trim())?.[1]?.toLowerCase() ?? []));
  const given = slugs(written);

  return [...slugs(sent)].every((slug) => given.has(slug));
}

/** The items with each message sent whose own the server does not show yet after them, open and provisional as the server stores one; the same array with none. */
export function withSent(items: readonly Readonly<ItemView>[], sent: readonly SentMessage[]): readonly Readonly<ItemView>[] {
  const waiting = sent.filter((one) => !arrived(one, items));

  return waiting.length === 0
    ? items
    : [
        ...items,
        ...waiting.map(
          // The server's ID once its answer named it, so the card's link and the message's own reach the same message before the server's shows.
          (one): MessageView => ({ type: 'message', id: one.messageId ?? one.id, sessionId: one.sessionId, workItemId: one.workItemId, at: one.at, ord: Number.MAX_SAFE_INTEGER, provisional: true, withdrawn: false, origin: one.origin, text: one.text, delivery: 'open', error: null }),
        ),
      ];
}

/**
 * The server's questions with each card's answers on their way shown as the server shows them once it took them: each question they answer that
 * is still open, or was skipped before, answered, or skipped when it was left blank, and being sent, linked to their message. The same view with none.
 */
export function withSentAnswers(questions: QuestionsView | null, sent: readonly SentAnswers[]): QuestionsView | null {
  if (questions === null || sent.length === 0) {
    return questions;
  }

  const answers: Record<string, string[]> = { ...questions.answers };
  let changed = false;
  const cards = questions.cards.map((card) => {
    const given = sent.find((one) => one.card === card.key);

    if (given === undefined) {
      return card;
    }

    const id = given.messageId ?? given.id;
    const questionsNow = card.questions.map((one): LedgerQuestion => {
      const answer = given.answers.find((pick) => pick.slug === one.question.slug);

      if (answer === undefined || (one.state !== 'open' && one.state !== 'dismissed')) {
        return one;
      }

      changed = true;
      answers[id] = [...(answers[id] ?? []), one.key];
      return { ...one, state: picked(answer) ? 'answered' : 'dismissed', answer: { messageId: id, letters: [...answer.letters], other: answer.other, via: 'card', sending: true } };
    });

    return { ...card, questions: questionsNow };
  });

  return changed ? { ...questions, cards, answers } : questions;
}
