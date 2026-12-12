// The server's questions as the page looks them up, shared by the timeline that draws the cards and the interactions that answer them.
import type { LedgerCard, LedgerQuestion, QuestionsView } from '@volant/shared/routes/questionRoutes';

/** The server's questions as the page looks them up: each card by key, and the questions each message answered, by message ID. */
export interface PageQuestions {
  cards: Map<string, LedgerCard>;
  answers: Map<string, LedgerQuestion[]>;
}

/** Each view's lookups, kept while the view is: the timeline's, with the answers on their way, and the server's are both in use. */
const looked = new WeakMap<QuestionsView, PageQuestions>();
const NONE: PageQuestions = { cards: new Map(), answers: new Map() };

/** The page's questions, looked up again only when the server sends new ones. */
export function pageQuestions(state: { readonly questions: QuestionsView | null }): PageQuestions {
  const view = state.questions;

  if (view === null) {
    return NONE;
  }

  let questions = looked.get(view);

  if (questions === undefined) {
    const cards = new Map((view.cards ?? []).map((card) => [card.key, card]));
    const byKey = new Map([...cards.values()].flatMap((card) => card.questions.map((one) => [one.key, one] as const)));
    const answers = new Map(Object.entries(view.answers ?? {}).map(([messageId, keys]) => [messageId, keys.flatMap((key) => byKey.get(key) ?? [])]));

    questions = { cards, answers };
    looked.set(view, questions);
  }

  return questions;
}
