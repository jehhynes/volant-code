import type { CardDraft as SharedDraft } from '@volant/shared/routes/questionRoutes';
import type { SentMessage } from './sentMessage.js';

/**
 * What the page draws of a question card beside the server's draft: a draft it changed whose `card-draft` the server has not echoed
 * yet, a Send under way, the answers it sent until the server shows them, and why the last Send was refused.
 */
export interface CardDraft {
  /** The draft as this page changed it, shown until the server's `questions` event follows; null once it has. */
  readonly local: SharedDraft | null;
  readonly sending: boolean;
  /** The answers sent, shown from the press until the server's questions and message show them; null or left out with none. */
  readonly sent?: SentAnswers | null;
  readonly error: string | null;
}

/** A card's answers on their way: the message the page shows for them, and what each question was given. */
export interface SentAnswers extends SentMessage {
  readonly card: string;
  readonly answers: ReadonlyArray<{ readonly slug: string; readonly letters: readonly string[]; readonly other: string }>;
}
