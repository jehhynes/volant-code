import type { LogLevel } from '@volant/domain/contract/log';
import type { ConversationMessage, ConversationReply } from '@volant/domain/conversation/conversation';
import { deliveryPatch } from '@volant/domain/conversation/delivery';
import type { DeliveryFact } from '@volant/domain/conversation/delivery';
import type { ConversationChange, ConversationSink, ReplyCopy, SessionLog, Via } from '@volant/domain/contract/conversation';
import type { ConversationQueries } from '../db/conversation.js';
import { parseReply } from '@volant/shared/conversation/replyTags';
import type { ArtifactTag, ReplyState } from '@volant/shared/conversation/replyTags';

/** What the log reaches: the store, a clock, new IDs, the windows to tell, and the server log. */
export interface ConversationDeps {
  store: Pick<ConversationQueries, 'addMessage' | 'addReply' | 'latestMessageId' | 'latestReplies' | 'message' | 'messageByTranscriptUuid' | 'placeLast' | 'reply' | 'replyOfApiMessage' | 'setApiMessage' | 'setState' | 'state' | 'updateMessage' | 'updateReply'>;
  now(): number;
  newId(): string;
  onChange(change: ConversationChange): void;
  log(line: string, level?: LogLevel): void;
}

/**
 * Settles the delivery of messages of one session from one fact (`deliveryPatch`), such as a transcript line that messages typed as one share: stores
 * each change, in order, moving a message after every item before it when its transcript line was just read. The server's one writer of a
 * message's delivery; returns the messages it changed as stored once all are, for its caller to tell the windows.
 */
export function settleDelivery(store: Pick<ConversationQueries, 'message' | 'updateMessage' | 'placeLast'>, sessionId: string, messageIds: readonly string[], fact: DeliveryFact): ConversationMessage[] {
  const changed: string[] = [];

  for (const id of messageIds) {
    const message = store.message(id);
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

/** Shared conversation storage, reply tags, states and rewrites. Native IDs make history replay idempotent. */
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

  reply(nativeId: string, text: string, at: number): void {
    const existing = this.deps.store.replyOfApiMessage(this.sessionId, nativeId);
    if (existing !== null && existing.blocks[0]?.text === text) return;
    const id = this.publish({ text, at, via: 'transcript', replaces: existing?.replyId, answers: this.#lastMessage, transcriptUuid: nativeId, move: false });
    this.deps.store.setApiMessage(id, nativeId, [{ uuid: nativeId, text }]);
  }

  /** Publishes a copy: a new reply, or a later copy of one in place (`replaces`). */
  publish({ text, at, via, replaces, answers, transcriptUuid, move = true, apiMessage, live }: ReplyCopy): string {
    const parsed = parseReply(text);
    // What the reply shows: the copy and the stream's text after it; its state, artifacts and rewrite come from the copy alone.
    const shown = live === undefined || live === '' ? parsed : parseReply(`${text}\n\n${live}`);

    // A reply that is only a state rewrites nothing: the view shows it on the History tab, not in the timeline.
    parsed.rewrite &&= parsed.opening !== '';
    const existing = replaces === undefined ? null : this.deps.store.reply(replaces);

    if (existing !== null) {
      const patch = {
        at: via === 'transcript' ? at : existing.at,
        kind: shown.kind,
        opening: shown.opening,
        primaryResponse: shown.primaryResponse,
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

      // A transcript copy can show a rewrite tag its screen copy had not drawn yet, and, now in its place, rewrites the reply before that place,
      // which may not be the one its screen copy rewrote.
      if (parsed.rewrite && (existing.replaces === null || (via === 'transcript' && move))) {
        if (existing.replaces !== null) {
          this.deps.store.updateReply(existing.replaces, { rewrittenBy: null });
          this.deps.store.updateReply(existing.id, { replaces: null });
          this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(existing.replaces)! });
        }

        this.rewrite(existing.id);
      }

      this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(existing.id)! });
      return existing.id;
    }

    const reply: Omit<ConversationReply, 'ord' | 'seenAt'> = {
      id: `r-${this.deps.newId()}`,
      sessionId: this.sessionId,
      workItemId: this.workItemId,
      at,
      kind: shown.kind,
      answers,
      opening: shown.opening,
      primaryResponse: shown.primaryResponse,
      source: via,
      replaces: null,
      rewrittenBy: null,
      withdrawn: false,
      transcriptUuid,
    };

    if (!this.deps.store.addReply(reply, apiMessage)) {
      return reply.id;
    }

    this.state(reply.id, via, parsed.state, at);
    this.artifacts(reply.id, via, parsed.artifacts);

    if (parsed.rewrite) {
      this.rewrite(reply.id);
    }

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
  protected state(replyId: string, via: Via, state: ReplyState | null, at: number): void {
    if (via !== 'transcript' || state === null) {
      return;
    }

    const id = `st-${replyId}`;
    const stored = this.deps.store.state(id);

    if (stored?.headline === state.headline && stored.body === state.body) {
      return;
    }

    if (!this.deps.store.setState({ id, sessionId: this.sessionId, workItemId: this.workItemId, replyId, at: stored?.at ?? at, headline: state.headline, body: state.body })) {
      return;
    }

    this.deps.onChange({ type: 'state', state: this.deps.store.state(id)! });
  }

  /** A rewrite: it replaces the newest earlier reply that is not an aside, only a state, withdrawn, rewritten already or itself. */
  protected rewrite(id: string): void {
    const target = this.deps.store
      .latestReplies(this.sessionId, 200, id)
      .find((reply) => reply.id !== id && reply.kind === 'reply' && reply.opening !== '' && !reply.withdrawn && reply.rewrittenBy === null && reply.replaces !== id);

    if (target === undefined) {
      return;
    }

    this.deps.store.updateReply(target.id, { rewrittenBy: id });
    this.deps.store.updateReply(id, { replaces: target.id });
    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(target.id)! });
  }

  /** A screen copy that was never a reply; a rewrite that was not one frees the reply it replaced. */
  withdraw(id: string): void {
    const reply = this.deps.store.reply(id);

    if (reply === null) {
      return;
    }

    this.deps.store.updateReply(id, { withdrawn: true, replaces: null });
    this.deps.log(`session ${this.sessionId}: removed a reply read from the ${reply.source}, because its transcript did not confirm it`, 'debug');
    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(id)! });

    if (reply.replaces !== null) {
      this.deps.store.updateReply(reply.replaces, { rewrittenBy: null });
      this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(reply.replaces)! });
    }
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
    if (!this.deps.store.addReply({ id, sessionId: this.sessionId, workItemId: this.workItemId, at: this.deps.now(), kind: 'note', answers: null, opening: text, source: transcriptUuid === null ? 'transcript' : 'stream', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid })) {
      return id;
    }

    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(id)! });
    return id;
  }
}
