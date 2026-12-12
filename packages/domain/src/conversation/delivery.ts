import type { ConversationMessage } from './conversation.js';

/**
 * What a provider saw of a message the server sent, which the server settles the message's delivery from (`ConversationPorts.delivery`):
 * - `accepted`: the agent took it, as a structured stream's acknowledgement shows, so no wait for its transcript line makes it `unconfirmed`;
 * - `queued`: a transcript's queue line has it, so it is sent and waits last until the agent receives it;
 * - `transcript`: the transcript line where the agent received it, at `at` under `transcriptUuid`, which confirms it and places it there;
 * - `unconfirmed`: counted as sent, but no transcript line showed it in time, for `error`'s reason; a later line still confirms it. `moved`: its
 *   session moved to another transcript, so its paste time no longer matches it to a line.
 */
export type DeliveryEvidence =
  | { kind: 'accepted' }
  | { kind: 'queued' }
  | { kind: 'transcript'; at: number; transcriptUuid: string | null }
  | { kind: 'unconfirmed'; error: string; moved?: true };

/** What settles a message's delivery: a provider's evidence, or the outcome of the server's send (`sent`, `uncertain`). */
export type DeliveryFact = DeliveryEvidence | { kind: 'sent' } | { kind: 'uncertain'; error: string };

/** The fields of a message its delivery settles. */
export type DeliveryPatch = Partial<Pick<ConversationMessage, 'at' | 'transcriptUuid' | 'provisional' | 'delivery' | 'error' | 'pastedAt'>>;

/**
 * How a message of `sessionId` changes for `fact`: its patch, and whether it moves after every item before it (`place`), as its transcript line
 * was just read; null when the fact changes nothing, such as acceptance of a message already sent, a transcript line that already confirmed it,
 * or a message of another session.
 */
export function deliveryPatch(message: ConversationMessage, sessionId: string, fact: DeliveryFact): { patch: DeliveryPatch; place: boolean } | null {
  if (message.sessionId !== sessionId) {
    return null;
  }

  switch (fact.kind) {
    case 'accepted':
    case 'sent':
      return message.delivery === 'sent' || message.transcriptUuid !== null ? null : { patch: { delivery: 'sent', error: null }, place: false };
    case 'uncertain':
      return message.delivery === 'sent' ? null : { patch: { delivery: 'uncertain', error: fact.error }, place: false };
    case 'queued':
      return message.delivery === 'sent' ? null : { patch: { delivery: 'sent', error: null, provisional: true }, place: false };
    case 'transcript':
      return fact.transcriptUuid !== null && message.transcriptUuid === fact.transcriptUuid && message.at === fact.at && message.delivery === 'sent' && !message.provisional
        ? null
        : { patch: { at: fact.at, transcriptUuid: fact.transcriptUuid, provisional: false, delivery: 'sent', error: null }, place: true };
    case 'unconfirmed':
      return message.delivery === 'sent' ? { patch: { delivery: 'unconfirmed', error: fact.error, provisional: false, ...(fact.moved === true ? { pastedAt: null } : {}) }, place: false } : null;
  }
}
