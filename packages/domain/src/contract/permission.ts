import type { MessageHold } from '@volant/shared/routes/conversationRoutes';
import type { DecisionKind, PermissionCard } from '@volant/shared/conversation/permission';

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
