import type { LogLevel } from '@volant/domain/contract/log';
import type { ConversationMessage, ConversationReply } from '@volant/domain/conversation/conversation';
import { deliveryPatch } from '@volant/domain/conversation/delivery';
import type { DeliveryFact } from '@volant/domain/conversation/delivery';
import type { ConversationChange, ConversationSink, ReplyCopy, SessionLog, Via } from '@volant/domain/contract/conversation';
import type { ConversationQueries } from '../db/conversation.js';
import { parseReply } from '@volant/shared/conversation/replyTags';
import { questionLines, withdrawals, withoutTagged } from '@volant/shared/conversation/questions';
import type { ArtifactTag } from '@volant/shared/conversation/replyTags';

/** What the log reaches: the store, a clock, new IDs, the windows to tell, and the server log. */
export interface ConversationDeps {
  store: Pick<ConversationQueries, 'addMessage' | 'addReply' | 'addReplyGrant' | 'latestMessageId' | 'message' | 'messageByTranscriptUuid' | 'placeLast' | 'reply' | 'replyOfApiMessage' | 'setApiMessage' | 'setState' | 'state' | 'updateMessage' | 'updateReply'>;
  now(): number;
  newId(): string;
  onChange(change: ConversationChange): void;
  log(line: string, level?: LogLevel): void;
  /** The session is a child, which asks its parent in its reply and never on a card. */
  child?: boolean;
}

/**
 * Settles the delivery of messages of one session from one fact (`deliveryPatch`), such as a transcript line that messages typed as one share: stores
 * each change, in order, moving a message after every item before it when its transcript line was just read. The server's one writer of a
 * message's delivery; returns the messages it changed as stored once all are, for its caller to tell the windows.
 */
export function settleDelivery(store: Pick<ConversationQueries, 'message' | 'updateMessage' | 'placeLast' | 'addReplyGrant'>, sessionId: string, messageIds: readonly string[], fact: DeliveryFact): ConversationMessage[] {
  const changed: string[] = [];

  for (const id of messageIds) {
    const message = store.message(id);

    // The session received a paired environment's session's message only once its harness took it or its transcript holds it, though its
    // delivery may already read sent: only then may it message that session back without the operator's approval.
    if (message !== null && message.sessionId === sessionId && message.sender !== undefined && 'peer' in message.sender && (fact.kind === 'accepted' || fact.kind === 'transcript')) {
      store.addReplyGrant(sessionId, message.sender.peer.environment, message.sender.peer.session, fact.kind === 'transcript' ? fact.at : (message.pastedAt ?? message.at));
    }

    const settled = message === null ? null : deliveryPatch(message, sessionId, fact);

    if (settled === null) {
      continue;
    }

    store.updateMessage(id, settled.patch);

    if (settled.place) {
      store.placeLast(id);
    }

    changed.push(id);
  }

  return changed.flatMap((id) => store.message(id) ?? []);
}

/** Shared conversation storage, reply tags and states. Native IDs make history replay idempotent. */
export class ConversationLog implements ConversationSink, SessionLog {
  /** The session's latest message, which a reply the sink reads answers. */
  #lastMessage: string | null;

  constructor(readonly sessionId: string, readonly workItemId: number | null, protected readonly deps: ConversationDeps) {
    this.#lastMessage = deps.store.latestMessageId(sessionId);
  }

  message(nativeId: string, text: string, at: number, clientId: string | null): void {
    const existing = this.deps.store.messageByTranscriptUuid(this.sessionId, nativeId);
    if (existing !== null) { this.#lastMessage = existing.id; return; }
    const sent = clientId === null ? null : this.deps.store.message(clientId);
    if (sent !== null && sent.sessionId === this.sessionId) {
      settleDelivery(this.deps.store, this.sessionId, [sent.id], { kind: 'transcript', at, transcriptUuid: nativeId });
      this.#lastMessage = sent.id;
    } else {
      this.#lastMessage = `m-${this.deps.newId()}`;
      // A read that ends after Delete removed the session stores nothing, so it shows nothing.
      if (!this.deps.store.addMessage({ id: this.#lastMessage, sessionId: this.sessionId, workItemId: this.workItemId, at, origin: 'terminal', text, transcriptUuid: nativeId, provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null })) return;
    }
    this.deps.onChange({ type: 'message', message: this.deps.store.message(this.#lastMessage)! });
  }

  reply(nativeId: string, text: string, at: number, aside = false, partial = false): void {
    const existing = this.deps.store.replyOfApiMessage(this.sessionId, nativeId);
    if (partial) {
      // A reply with lines is whole.
      if (existing !== null && existing.blocks.length > 0) return;
      this.publish({ text, at, via: 'stream', replaces: existing?.replyId, answers: this.#lastMessage, transcriptUuid: null, apiMessage: { id: nativeId, blocks: [] }, ...(aside ? { aside: true as const } : {}) });
      return;
    }
    if (existing !== null && existing.blocks[0]?.text === text) return;
    // A reply read again answers the message it did: the one before it may be deleted by retention and so not read again.
    const answers = (existing === null ? null : this.deps.store.reply(existing.replyId)?.answers) ?? this.#lastMessage;
    // A new reply is stored with its native ID, and with its text only once all of it is published, so an entry read again after a failed write is
    // neither added twice nor left without its state.
    const id = this.publish({ text, at, via: 'transcript', replaces: existing?.replyId, answers, transcriptUuid: nativeId, move: false, ...(existing === null ? { apiMessage: { id: nativeId, blocks: [] } } : {}), ...(aside ? { aside: true as const } : {}) });
    this.deps.store.setApiMessage(id, nativeId, [{ uuid: nativeId, text }]);
  }

  settle(nativeId: string): void {
    const id = this.deps.store.replyOfApiMessage(this.sessionId, nativeId)?.replyId;
    const reply = id === undefined ? null : this.deps.store.reply(id);
    if (reply?.source !== 'stream') return;
    // Among the transcript's items it stays above later messages. As an aside it is no child's result and withdraws no question.
    this.deps.store.updateReply(reply.id, { source: 'transcript', kind: 'aside', primaryResponse: null });
    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(reply.id)! });
  }

  /** Publishes a copy: a new reply, or a later copy of one in place (`replaces`). */
  publish({ text, at, via, replaces, answers, transcriptUuid, move = true, apiMessage, live, aside }: ReplyCopy): string {
    const parsed = parseReply(text);
    // What the reply shows: the copy and the stream's text after it; its state and artifacts come from the copy alone.
    const whole = live === undefined || live === '' ? parsed : parseReply(`${text}\n\n${live}`);
    // Text not in the transcript yet is still being written: its questions are held until it is, so a card never shows above text to come.
    const held = (part: string): string => (this.deps.child === true ? part : withoutTagged(part));
    const shown = live !== undefined ? parseReply(`${text}\n\n${held(live)}`) : via === 'transcript' ? parsed : parseReply(held(text));
    const existing = replaces === undefined ? null : this.deps.store.reply(replaces);
    // Progress by its place is an aside, unless it asks or withdraws a question, which only a reply's card shows; a child has no cards.
    const asks = this.deps.child !== true && (questionLines(whole.opening) !== null || withdrawals(whole.opening).length > 0);
    const placed = (aside === true || (via !== 'transcript' && existing?.kind === 'aside')) && !asks;
    const kind = placed ? 'aside' : shown.kind;
    const primaryResponse = placed ? null : shown.primaryResponse;

    if (existing !== null) {
      const patch = {
        at: via === 'transcript' ? at : existing.at,
        kind,
        opening: shown.opening,
        primaryResponse,
        // A stream copy of a reply whose transcript copy replaced it shows its later blocks as Claude writes them; the reply keeps its place.
        source: via === 'stream' && existing.source === 'transcript' ? existing.source : via,
        transcriptUuid: transcriptUuid ?? existing.transcriptUuid,
        // A screen copy answered the latest message when it was seen; its transcript line says which message it answers.
        answers: via === 'transcript' ? answers : existing.answers,
      };

      // Its API message and lines are stored, and it takes its transcript line's place, before its line is: a stop between these writes reads the
      // line again, so the reply is found, placed and updated again rather than left in a copy's place or added twice.
      if (apiMessage !== undefined) {
        this.deps.store.setApiMessage(existing.id, apiMessage.id, apiMessage.blocks);
      }

      if (via === 'transcript' && move) {
        this.deps.store.placeLast(existing.id);
      }

      this.deps.store.updateReply(existing.id, patch);
      this.state(existing.id, via, parsed.state, patch.at);
      this.artifacts(existing.id, via, parsed.artifacts);
      this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(existing.id)! });
      return existing.id;
    }

    const reply: Omit<ConversationReply, 'ord' | 'seenAt'> = {
      id: `r-${this.deps.newId()}`,
      sessionId: this.sessionId,
      workItemId: this.workItemId,
      at,
      kind,
      answers,
      opening: shown.opening,
      primaryResponse,
      source: via,
      withdrawn: false,
      transcriptUuid,
    };

    if (!this.deps.store.addReply(reply, apiMessage)) {
      return reply.id;
    }

    this.state(reply.id, via, parsed.state, at);
    this.artifacts(reply.id, via, parsed.artifacts);
    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(reply.id)! });
    return reply.id;
  }

  /** The artifact tags already passed on, by reply and tag, so a reply read again or a later line of it passes each on once. */
  readonly #artifactsSent = new Set<string>();

  /** Passes on the artifact tags of a reply's transcript copy that were not passed on before; a screen copy's are not, since it may be withdrawn. */
  protected artifacts(replyId: string, via: Via, artifacts: ArtifactTag[]): void {
    const key = (tag: ArtifactTag): string => JSON.stringify([replyId, tag.path, tag.title, tag.kind]);
    const fresh = via === 'transcript' ? artifacts.filter((tag) => !this.#artifactsSent.has(key(tag))) : [];

    if (fresh.length > 0) {
      fresh.forEach((tag) => this.#artifactsSent.add(key(tag)));
      this.deps.onChange({ type: 'artifacts', replyId, artifacts: fresh });
    }
  }

  /**
   * The state a reply's transcript copy carries, stored as the reply's own, so a later line of the same reply updates it in place. A screen copy's
   * state is never published: it may be withdrawn, and is still being drawn.
   */
  protected state(replyId: string, via: Via, headline: string | null, at: number): void {
    if (via !== 'transcript' || headline === null) {
      return;
    }

    const id = `st-${replyId}`;
    const stored = this.deps.store.state(id);

    if (stored?.headline === headline) {
      return;
    }

    if (!this.deps.store.setState({ id, sessionId: this.sessionId, workItemId: this.workItemId, replyId, at: stored?.at ?? at, headline })) {
      return;
    }

    this.deps.onChange({ type: 'state', state: this.deps.store.state(id)! });
  }

  /** A screen copy that was never a reply. */
  withdraw(id: string): void {
    const reply = this.deps.store.reply(id);

    if (reply === null) {
      return;
    }

    this.deps.store.updateReply(id, { withdrawn: true });
    this.deps.log(`session ${this.sessionId}: removed a reply read from the ${reply.source}, because its transcript did not confirm it`, 'debug');
    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(id)! });
  }

  /**
   * A note of Volant Code's own in the conversation, such as a change it found in the session's settings. With `key`, its ID comes from the key,
   * and a note already written under it is not written again.
   */
  note(text: string, transcriptUuid: string | null = null, key?: string): string {
    const id = `r-${key ?? this.deps.newId()}`;

    if (key !== undefined && this.deps.store.reply(id) !== null) {
      return id;
    }

    // A note that waits for its line sorts with the items not in the transcript yet, so it never shows above a reply still being written.
    if (!this.deps.store.addReply({ id, sessionId: this.sessionId, workItemId: this.workItemId, at: this.deps.now(), kind: 'note', answers: null, opening: text, source: transcriptUuid === null ? 'transcript' : 'stream', withdrawn: false, transcriptUuid })) {
      return id;
    }

    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(id)! });
    return id;
  }
}
