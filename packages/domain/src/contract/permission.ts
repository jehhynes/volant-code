import type { MessageHold } from '@volant/shared/routes/conversationRoutes';
import type { DecisionKind, PermissionCard } from '@volant/shared/routes/sessionRoutes';

export type { DecisionKind, MessageHold };

/**
 * A request an agent made to run one tool call, which waits on a person (design §3). It is open while the agent waits on an answer; only open
 * requests show, as the page's permission cards.
 */
export type PermissionRequest = PermissionCard;

/** The operator's answer to a request: an offered decision's ID and, for a deny that takes them, the operator's words. */
export interface PermissionAnswer {
  decision: string;
  reason?: string;
}

/** One write of a staged terminal answer, and how the screen must look after it before the next. */
export interface AnswerStep {
  /** The bytes to write: a key, or the words as one bracketed paste. */
  data: string;
  /** Whether the screen shows the step took; 'ambiguous' when it cannot tell, such as two options with the same label. */
  took(rows: readonly string[]): boolean | 'ambiguous';
}

/** What became of a staged answer's writes: none written, some written or unknown, or every step confirmed. */
export type StepsOutcome = 'none' | 'partial' | 'confirmed';

/**
 * What the provider did with an answer: a protocol reply it wrote, or the steps the server writes under its screen checks, whose outcome the server
 * reports back through `wrote`; only `confirmed` records the page's answer.
 */
export type AnswerOut =
  | { out: 'written' }
  | { out: 'keys'; promptId: string; steps: AnswerStep[]; wrote(outcome: StepsOutcome): void };

/** How a request ended, from its provider's evidence (design §3.3). */
export type PermissionEnd =
  /** This server's answer reached the agent, sent from the named device. */
  | { how: 'answered'; kind: DecisionKind; from: string }
  /** Another client answered: a key typed in the Console, or another client of the provider's. */
  | { how: 'answered-elsewhere'; where: string }
  /** The call's result arrived without an answer this server saw. */
  | { how: 'result' }
  /** The agent denied it itself, as auto mode's classifier or a hook does. */
  | { how: 'denied'; reason: string | null }
  /** The agent withdrew it, as when its background agent was stopped or its turn interrupted. */
  | { how: 'withdrawn'; why: string }
  /** It is no longer seen and none of the above was observed, as when the prompt left the screen or the launch ended. */
  | { how: 'gone'; why: string };

/** The server's view of a session's screen for a staged answer. */
export interface AnswerScreen {
  rows: string[];
  rev: number;
  /** When a terminal attached to the session last typed a key; null when none has. */
  keyAt: number | null;
  /** The prompt the screen shows, by the ID the provider gives it; null when none. */
  promptId: string | null;
}
