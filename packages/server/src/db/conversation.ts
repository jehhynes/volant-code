import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import type { ConversationMessage, ConversationReply, ConversationState, MessageAnswer, MessageDelivery, MessageQueued, MessageSender, TranscriptCheckpoint } from '@volant/domain/conversation/conversation';
import { flag, json, number, oneOf, optional, optionalNumber, optionalText, readRow, Statements, text, writeRow } from './columns.js';
import type { Columns, StoredRow } from './columns.js';
import type { SessionQueries } from './sessions.js';
import type { ConversationStore, ReplyBlock } from '@volant/domain/contract/conversation';
import type { ChapterCount, StageReport } from '@volant/domain/conversation/chapters';

/** A file a reply or report announced as an artifact of a work item: `path` is its real path, `at` when it was first announced. */
export interface StoredArtifact {
  id: number;
  path: string;
  title: string | null;
  kind: string | null;
  at: number;
  /** When it was last announced. */
  announcedAt: number;
  /** Its `<owner>/<file>` name in the artifact folder, for an artifact listed there before artifacts were announced. */
  legacyName: string | null;
}

/** A question the operator dismissed, with the answer message that told the session, or null while none has. */
export interface QuestionDismissal {
  replyId: string;
  slug: string;
  at: number;
  afterId: string | null;
  reportedIn: string | null;
}

/** A message or a reply, as a session's conversation lists them. */
export type ConversationItem = ({ type: 'message' } & ConversationMessage) | ({ type: 'reply' } & ConversationReply);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((one) => typeof one === 'string');
}

function isAnswers(value: unknown): value is MessageAnswer[] {
  return (
    Array.isArray(value) &&
    value.every(
      (one: unknown) =>
        isRecord(one) &&
        ['replyId', 'slug', 'other', 'via'].every((key) => typeof one[key] === 'string') &&
        isTextList(one['letters']) &&
        (one['dismissed'] === undefined || typeof one['dismissed'] === 'boolean'),
    )
  );
}

function isSender(value: unknown): value is MessageSender {
  if (!isRecord(value)) return false;
  if (value['server'] === true) return Object.keys(value).length === 1;
  const peer = value['peer'];

  return Object.keys(value).length === 1 && isRecord(peer) && ['environment', 'session', 'label'].every((key) => typeof peer[key] === 'string');
}

function isQueued(value: unknown): value is MessageQueued {
  return isRecord(value) && typeof value['command'] === 'boolean' && (value['choice'] === undefined || value['choice'] === true) && (value['guard'] === undefined || value['guard'] === true);
}

function isBlocks(value: unknown): value is ReplyBlock[] {
  return Array.isArray(value) && value.every((one: unknown) => isRecord(one) && (one['uuid'] === null || typeof one['uuid'] === 'string') && typeof one['text'] === 'string');
}

function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** A message as stored: with its answers null when it has none. */
type StoredMessage = Omit<ConversationMessage, 'answers' | 'fromSession' | 'sender' | 'queued'> & { answers: MessageAnswer[] | null; fromSession: string | null; sender: MessageSender | null; queued: MessageQueued | null };

const MESSAGE: Columns<StoredMessage> = {
  ord: number,
  id: text,
  sessionId: text,
  workItemId: optionalNumber,
  at: number,
  origin: oneOf<ConversationMessage['origin']>({ terminal: true, typed: true, voice: true }),
  text,
  transcriptUuid: optionalText,
  provisional: flag,
  withdrawn: flag,
  delivery: optional(oneOf<MessageDelivery>({ open: true, sent: true, 'not-sent': true, uncertain: true, unconfirmed: true, refused: true })),
  error: optionalText,
  opId: optionalText,
  pastedAt: optionalNumber,
  launch: optionalText,
  answers: optional(json(isAnswers, 'a JSON list of answers')),
  fromSession: optionalText,
  sender: optional(json(isSender, 'a JSON message sender')),
  queued: optional(json(isQueued, 'a JSON queue entry')),
};

/** Reads a `messages` row; throws naming the column when the row does not hold a message. */
export function decodeMessage(row: StoredRow): ConversationMessage {
  const { answers, fromSession, sender, queued, ...message } = readRow('messages', MESSAGE, row);

  // Answers are left out for a message stored without them, which is read by its text; the sender for a message no session sent; the queue
  // entry for a message not waiting.
  return { ...message, ...(answers === null ? {} : { answers }), ...(fromSession === null ? {} : { fromSession }), ...(sender === null ? {} : { sender }), ...(queued === null ? {} : { queued }) };
}

const REPLY: Columns<ConversationReply> = {
  ord: number,
  id: text,
  sessionId: text,
  workItemId: optionalNumber,
  at: number,
  kind: oneOf<ConversationReply['kind']>({ reply: true, aside: true, note: true }),
  answers: optionalText,
  opening: text,
  source: oneOf<ConversationReply['source']>({ transcript: true, screen: true, stream: true }),
  withdrawn: flag,
  transcriptUuid: optionalText,
  seenAt: optionalNumber,
  primaryResponse: optionalText,
};

/** Reads a `replies` row; throws naming the column when the row does not hold a reply. */
export function decodeReply(row: StoredRow): ConversationReply {
  return readRow('replies', REPLY, row);
}

const BLOCKS = json(isBlocks, 'a JSON list of reply lines');

const STATE: Columns<ConversationState> = {
  id: text,
  sessionId: optionalText,
  workItemId: optionalNumber,
  replyId: optionalText,
  at: number,
  headline: text,
};

/** A state's session is not a child session, whose state is its own and never its work item's. */
/** The current session of the work item `ids.value`, last in `CURRENT_ORDER` (sessions.ts). */
const CURRENT_SESSION = "(SELECT id FROM sessions WHERE workItemId = ids.value AND kind <> 'child' ORDER BY currentAt DESC, rowid DESC LIMIT 1)";
const NOT_A_CHILD = "(sessionId IS NULL OR sessionId NOT IN (SELECT id FROM sessions WHERE kind = 'child'))";

/** Reads a `states` row; throws naming the column when the row does not hold a state. */
export function decodeState(row: StoredRow): ConversationState {
  return readRow('states', STATE, row);
}

const CHECKPOINT: Columns<TranscriptCheckpoint> = {
  sessionId: text,
  transcript: text,
  offset: number,
  lastUuid: optionalText,
  lastAt: optionalNumber,
};

/** Reads a `checkpoints` row; throws naming the column when the row does not hold a checkpoint. */
export function decodeCheckpoint(row: StoredRow): TranscriptCheckpoint {
  return readRow('checkpoints', CHECKPOINT, row);
}

const DISMISSAL: Columns<QuestionDismissal> = {
  replyId: text,
  slug: text,
  at: number,
  afterId: optionalText,
  reportedIn: optionalText,
};

/** Reads a `questionDismissals` row; throws naming the column when the row does not hold a dismissal. */
export function decodeDismissal(row: StoredRow): QuestionDismissal {
  return readRow('questionDismissals', DISMISSAL, row);
}

const CARRIED = json(isList, 'a JSON list');

const ARTIFACT: Columns<StoredArtifact> = {
  id: number,
  path: text,
  title: optionalText,
  kind: optionalText,
  at: number,
  announcedAt: number,
  legacyName: optionalText,
};

/** A counted turn's chapter counts, as `turnCalls` stores them. */
const CHAPTER_COUNTS = json(
  (value): value is ChapterCount[] => Array.isArray(value) && value.every((one) => isRecord(one) && typeof one['id'] === 'string' && typeof one['count'] === 'number' && typeof one['lastAt'] === 'number'),
  'a JSON list of chapter counts',
);

/** Reads an `artifacts` row; throws naming the column when the row does not hold an artifact. */
export function decodeArtifact(row: StoredRow): StoredArtifact {
  return readRow('artifacts', ARTIFACT, row);
}

/** The fields given, without those given as undefined, which change nothing. */
function given<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/**
 * An item's place in a session's conversation (`inTranscript`): 0 once its transcript line was read, then `ord`. A withdrawn item, which no
 * view shows, counts as read, so it is pruned in turn and never holds the items after it.
 */
const MESSAGE_PLACE = '(provisional = 1 AND withdrawn = 0)';
const REPLY_PLACE = "(source <> 'transcript' AND withdrawn = 0)";
/** Leaves out the notes kept past retention (`keptNotes`), which are not among the newest items. */
const NOT_KEPT = 'follows IS NULL';
/** A reply that counts as unread (`countsUnread`) and was not seen. */
const UNREAD_REPLY = "seenAt IS NULL AND withdrawn = 0 AND kind <> 'note' AND opening <> ''";

/** The native IDs a stored item holds: its transcript entry, its API message and its lines' entries. */
function nativeIdsOf(row: StoredRow): string[] {
  const blocks = optional(BLOCKS).read(row['blocks'] ?? null, 'replies', 'blocks') ?? [];

  return [...new Set([row['transcriptUuid'], row['apiMessageId'], ...blocks.map((block) => block.uuid)].filter((id): id is string => typeof id === 'string'))];
}

/** An item's place, as `MESSAGE_PLACE` and `REPLY_PLACE` compute it. */
function placeOf(item: ConversationItem): number {
  return item.withdrawn ? 0 : item.type === 'message' ? (item.provisional ? 1 : 0) : item.source !== 'transcript' ? 1 : 0;
}

/**
 * A Code Mode session's conversation, written outside the activity log: its messages and replies, its states,
 * its transcript reader's checkpoint, its dismissed and carried questions, and its work item's external artifacts, each row read through its
 * decode function.
 */
export class ConversationQueries implements ConversationStore {
  readonly #statements: Statements;
  readonly #sessions: Pick<SessionQueries, 'session'>;
  /** Each session's conversation revision, which every write to its messages, replies, dismissals or carried questions advances. */
  readonly #revisions = new Map<string, number>();
  /** Advances every session's revision, for a write that names no session. */
  #revisionEpoch = 0;
  /**
   * Called with a session's items, oldest first, just before retention deletes them, so the server can keep what they hold that must outlive them
   * (its unresolved questions).
   */
  beforePrune: ((sessionId: string, items: ConversationItem[]) => void) | null = null;
  /**
   * For each item retention took since the server started, which a page may still show, the native ID of the last entry before it; null for none.
   */
  readonly prunedAfter = new Map<string, string | null>();

  /** `sessions` tells whether a new state's session is still stored. */
  constructor(db: DatabaseSync, sessions: Pick<SessionQueries, 'session'>) {
    this.#statements = new Statements(db);
    this.#sessions = sessions;
  }

  #get(sql: string, ...params: Array<SQLInputValue | Record<string, SQLInputValue>>): StoredRow | undefined {
    return this.#statements.prepared(sql).get(...(params as SQLInputValue[]));
  }

  #all(sql: string, ...params: Array<SQLInputValue | Record<string, SQLInputValue>>): StoredRow[] {
    return this.#statements.prepared(sql).all(...(params as SQLInputValue[]));
  }

  #run(sql: string, ...params: Array<SQLInputValue | Record<string, SQLInputValue>>): void {
    this.#statements.prepared(sql).run(...(params as SQLInputValue[]));
  }

  #messages(sql: string, ...params: Array<SQLInputValue | Record<string, SQLInputValue>>): ConversationMessage[] {
    return this.#all(sql, ...params).map(decodeMessage);
  }

  #replies(sql: string, ...params: Array<SQLInputValue | Record<string, SQLInputValue>>): ConversationReply[] {
    return this.#all(sql, ...params).map(decodeReply);
  }

  #states(sql: string, ...params: SQLInputValue[]): ConversationState[] {
    return this.#all(sql, ...params).map(decodeState);
  }

  /** Adds a message to a session's conversation, keeping the newest `CONVERSATION_RETENTION` items; false, storing nothing, for a session no longer stored. */
  addMessage(message: Omit<ConversationMessage, 'ord'>): boolean {
    const { id, sessionId, workItemId, at, origin, text, transcriptUuid, provisional, withdrawn, delivery, error, opId, pastedAt } = message;

    if (!this.#sessionStored(sessionId)) {
      return false;
    }

    this.#statements.insert(
      'messages',
      writeRow('messages', MESSAGE, { ord: this.#nextOrd(), id, sessionId, workItemId, at, origin, text, transcriptUuid, provisional, withdrawn, delivery, error, opId, pastedAt, launch: message.launch ?? null, answers: message.answers ?? null, fromSession: message.fromSession ?? null, sender: message.sender ?? null, queued: message.queued ?? null }),
    );
    this.#changed(sessionId);
    this.#prune(sessionId);
    return true;
  }

  updateMessage(id: string, patch: Partial<Pick<ConversationMessage, 'at' | 'transcriptUuid' | 'provisional' | 'withdrawn' | 'delivery' | 'error' | 'pastedAt' | 'launch' | 'queued'>>): void {
    const params = writeRow('messages', MESSAGE, given(patch));

    if (Object.keys(params).length > 0) {
      this.#statements.update('messages', params, id);
      this.#changedItem(id);
    }
  }

  /** Records that the operator dismissed a question; a second dismissal of it, or one of a session no longer stored, changes nothing. */
  addDismissal(sessionId: string, replyId: string, slug: string, at: number, afterId: string | null = null): void {
    if (!this.#sessionStored(sessionId)) {
      return;
    }

    this.#run('INSERT INTO questionDismissals (sessionId, replyId, slug, at, afterId) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', sessionId, replyId, slug, at, afterId);
    this.#changed(sessionId);
  }

  /** A session's dismissed questions, oldest first. */
  dismissals(sessionId: string): QuestionDismissal[] {
    return this.#all('SELECT replyId, slug, at, afterId, reportedIn FROM questionDismissals WHERE sessionId = ? ORDER BY at, rowid', sessionId).map(decodeDismissal);
  }

  /** Marks dismissals as told to the session by an answer message. */
  reportDismissals(sessionId: string, keys: ReadonlyArray<{ replyId: string; slug: string }>, messageId: string): void {
    for (const key of keys) {
      this.#run('UPDATE questionDismissals SET reportedIn = ? WHERE sessionId = ? AND replyId = ? AND slug = ?', messageId, sessionId, key.replyId, key.slug);
    }

    this.#changed(sessionId);
  }

  /** Marks the dismissals a message told as untold again, as when the message was not sent. */
  unreportDismissals(sessionId: string, messageId: string): void {
    this.#run('UPDATE questionDismissals SET reportedIn = NULL WHERE sessionId = ? AND reportedIn = ?', sessionId, messageId);
    this.#changed(sessionId);
  }

  /** A session's carried questions (`setQuestionCarry`); empty for none. */
  questionCarry(sessionId: string): unknown[] {
    const row = this.#get('SELECT records FROM questionCarry WHERE sessionId = ?', sessionId);

    return row === undefined ? [] : CARRIED.read(row['records'], 'questionCarry', 'records');
  }

  /** Replaces a session's carried questions: the unresolved questions of items retention deleted, which no conversation read finds any more. */
  setQuestionCarry(sessionId: string, records: readonly unknown[]): void {
    if (records.length === 0) {
      this.#run('DELETE FROM questionCarry WHERE sessionId = ?', sessionId);
    } else if (this.#sessionStored(sessionId)) {
      this.#run('INSERT INTO questionCarry (sessionId, records) VALUES (?, ?) ON CONFLICT (sessionId) DO UPDATE SET records = excluded.records', sessionId, CARRIED.write([...records]));
    }

    this.#changed(sessionId);
  }

  /** A session's conversation revision: the same value until its messages, replies, dismissals or carried questions change. */
  conversationRevision(sessionId: string): string {
    return `${this.#revisionEpoch}:${this.#revisions.get(sessionId) ?? 0}`;
  }

  /** Whether the session is stored; a write for one Delete removed is dropped, as its rows went with it. */
  #sessionStored(sessionId: string): boolean {
    return this.#get('SELECT 1 FROM sessions WHERE id = ?', sessionId) !== undefined;
  }

  #changed(sessionId: string): void {
    this.#revisions.set(sessionId, (this.#revisions.get(sessionId) ?? 0) + 1);
  }

  /** Advances the revision of the session a message or reply belongs to. */
  #changedItem(id: string): void {
    const row = this.#get('SELECT sessionId FROM messages WHERE id = :id UNION ALL SELECT sessionId FROM replies WHERE id = :id', { id });

    if (row === undefined) {
      this.#revisionEpoch++;
    } else {
      this.#changed(text.read(row['sessionId'], 'messages', 'sessionId'));
    }
  }

  /** Removes a message, as a typed message that was not sent leaves the conversation. */
  deleteMessage(id: string): void {
    this.#changedItem(id);
    this.#run('DELETE FROM messages WHERE id = ?', id);
  }

  message(id: string): ConversationMessage | null {
    return this.#messages('SELECT * FROM messages WHERE id = ?', id)[0] ?? null;
  }

  /** The message a transcript line added; of messages typed as one, which share the line, the last. */
  messageByTranscriptUuid(sessionId: string, uuid: string): ConversationMessage | null {
    return this.#messages('SELECT * FROM messages WHERE sessionId = ? AND transcriptUuid = ? ORDER BY ord DESC LIMIT 1', sessionId, uuid)[0] ?? null;
  }

  /** The reply read from an API message, with the UUIDs and texts of its lines, in order. */
  replyOfApiMessage(sessionId: string, apiMessageId: string): { replyId: string; blocks: ReplyBlock[] } | null {
    const row = this.#get('SELECT id, blocks FROM replies WHERE sessionId = ? AND apiMessageId = ? ORDER BY ord DESC LIMIT 1', sessionId, apiMessageId);

    return row === undefined ? null : { replyId: text.read(row['id'], 'replies', 'id'), blocks: optional(BLOCKS).read(row['blocks'], 'replies', 'blocks') ?? [] };
  }

  /** The line texts of a session's newest `limit` replies joined from API messages, newest first. */
  replyBlocks(sessionId: string, limit: number): string[] {
    return this.#all('SELECT blocks FROM replies WHERE sessionId = ? AND blocks IS NOT NULL ORDER BY ord DESC LIMIT ?', sessionId, limit).flatMap((row) =>
      BLOCKS.read(row['blocks'], 'replies', 'blocks').map((block) => block.text),
    );
  }

  setApiMessage(replyId: string, apiMessageId: string, blocks: ReplyBlock[]): void {
    this.#run('UPDATE replies SET apiMessageId = ?, blocks = ? WHERE id = ?', apiMessageId, BLOCKS.write(blocks), replyId);
  }

  /** A session's sent messages not yet received, oldest first. */
  provisionalMessages(sessionId: string): ConversationMessage[] {
    return this.#messages('SELECT * FROM messages WHERE sessionId = ? AND provisional = 1 AND withdrawn = 0 ORDER BY ord', sessionId);
  }

  /** Moves a message or reply after every item before it, because its transcript line was just read (`inTranscript`). */
  placeLast(id: string): void {
    const ord = this.#nextOrd();

    this.#run('UPDATE messages SET ord = ? WHERE id = ?', ord, id);
    this.#run('UPDATE replies SET ord = ? WHERE id = ?', ord, id);
    this.#changedItem(id);
  }

  /** The message a `send` command with this `opId` added to the session. */
  messageByOpId(sessionId: string, opId: string): ConversationMessage | null {
    return this.#messages('SELECT * FROM messages WHERE sessionId = ? AND opId = ? ORDER BY ord LIMIT 1', sessionId, opId)[0] ?? null;
  }

  /** A session's typed messages that may still reach its transcript, oldest first: pasted, not `not-sent`, and not yet matched to an entry. */
  typedAwaitingTranscript(sessionId: string): ConversationMessage[] {
    return this.#messages("SELECT * FROM messages WHERE sessionId = ? AND origin IN ('typed', 'voice') AND transcriptUuid IS NULL AND pastedAt IS NOT NULL AND delivery <> 'not-sent' ORDER BY at, ord", sessionId);
  }

  /** Typed messages a stopped server left `open`, which the server settles from the transcript and the screen. */
  openMessages(): ConversationMessage[] {
    return this.#messages("SELECT * FROM messages WHERE delivery IN ('open', 'uncertain') ORDER BY ord");
  }

  /** Adds a reply to a session's conversation, keeping the newest `CONVERSATION_RETENTION` items; false, storing nothing, for a session no longer stored. */
  addReply(reply: Omit<ConversationReply, 'ord' | 'seenAt'>, apiMessage?: { id: string; blocks: ReplyBlock[] }): boolean {
    const { id, sessionId, workItemId, at, kind, answers, opening, source, withdrawn, transcriptUuid } = reply;
    if (this.#get('SELECT 1 FROM sessions WHERE id = :sessionId', { sessionId }) === undefined) {
      return false;
    }

    this.#statements.insert(
      'replies',
      {
        ...writeRow('replies', REPLY, { ord: this.#nextOrd(), id, sessionId, workItemId, at, kind, answers, opening, source, withdrawn, transcriptUuid, primaryResponse: reply.primaryResponse ?? null }),
        ...(apiMessage === undefined ? {} : { apiMessageId: apiMessage.id, blocks: BLOCKS.write(apiMessage.blocks) }),
      },
    );
    this.#changed(sessionId);
    this.#prune(sessionId);
    return true;
  }

  updateReply(id: string, patch: Partial<Omit<ConversationReply, 'id' | 'sessionId' | 'workItemId' | 'ord'>>): void {
    const params = writeRow('replies', REPLY, given(patch));

    if (Object.keys(params).length > 0) {
      this.#statements.update('replies', params, id);
      this.#changedItem(id);
    }
  }

  /** The newest message of a session that Claude received, which a reply read after a restart answers. */
  latestMessageId(sessionId: string): string | null {
    const row = this.#get('SELECT id FROM messages WHERE sessionId = ? AND provisional = 0 AND withdrawn = 0 ORDER BY ord DESC LIMIT 1', sessionId);

    return row === undefined ? null : text.read(row['id'], 'messages', 'id');
  }

  /**
   * The text of a session's first message that was not withdrawn, the operator's or the prompt it started with, or null before it has one;
   * another session's messages and Volant Code's do not count.
   */
  firstMessageText(sessionId: string): string | null {
    const row = this.#get('SELECT text FROM messages WHERE sessionId = ? AND withdrawn = 0 AND fromSession IS NULL AND sender IS NULL ORDER BY ord LIMIT 1', sessionId);

    return row === undefined ? null : text.read(row['text'], 'messages', 'text');
  }

  /** Whether a transcript entry is already in the session's conversation. */
  hasTranscriptEntry(sessionId: string, uuid: string): boolean {
    return this.#get('SELECT 1 FROM messages WHERE sessionId = :id AND transcriptUuid = :uuid UNION ALL SELECT 1 FROM replies WHERE sessionId = :id AND transcriptUuid = :uuid', { id: sessionId, uuid }) !== undefined;
  }

  reply(id: string): ConversationReply | null {
    return this.#replies('SELECT * FROM replies WHERE id = ?', id)[0] ?? null;
  }

  /** The messages session `from` sent the session from the place `ord` on, in order. */
  messagesFrom(sessionId: string, from: string, ord: number): ConversationMessage[] {
    return this.#messages('SELECT * FROM messages WHERE sessionId = ? AND fromSession = ? AND ord >= ? ORDER BY ord', sessionId, from, ord);
  }

  /**
   * Records that session `sessionId` received a message from session `peerSession` of the paired environment `environment`, sent it one, or was
   * made by it or made it, which lets it message that session without the operator's approval. Kept apart from the conversation, so pruning its messages keeps it. The first record stays, so `started`,
   * whether `sessionId` messaged first, does not change when it replies.
   */
  addReplyGrant(sessionId: string, environment: string, peerSession: string, at: number, started = false): void {
    this.#run('INSERT OR IGNORE INTO messageReplies (sessionId, environment, peerSession, at, started) VALUES (?, ?, ?, ?, ?)', sessionId, environment, peerSession, at, started ? 1 : 0);
  }

  /** Whether session `sessionId` messaged session `peerSession` of the paired environment `environment` before that one messaged it. */
  startedWith(sessionId: string, environment: string, peerSession: string): boolean {
    return this.#get('SELECT 1 FROM messageReplies WHERE sessionId = ? AND environment = ? AND peerSession = ? AND started = 1', sessionId, environment, peerSession) !== undefined;
  }

  /** Whether `addReplyGrant` recorded session `sessionId` with session `peerSession` of the paired environment `environment`. */
  mayReply(sessionId: string, environment: string, peerSession: string): boolean {
    return this.#get('SELECT 1 FROM messageReplies WHERE sessionId = ? AND environment = ? AND peerSession = ?', sessionId, environment, peerSession) !== undefined;
  }

  /** The session's last reply that shows, after the place `ord` and before the place `before` when given; null with none. */
  lastReplyAfter(sessionId: string, ord: number, before: number | null = null): ConversationReply | null {
    return (
      this.#replies(
        `SELECT * FROM replies WHERE sessionId = :id AND ord > :ord AND (:before IS NULL OR ord < :before) AND kind = 'reply' AND withdrawn = 0 AND opening <> '' ORDER BY ${REPLY_PLACE} DESC, ord DESC LIMIT 1`,
        { id: sessionId, ord, before },
      )[0] ?? null
    );
  }

  /**
   * The session's first message after the place `ord`, typed (else written) at `at` or later, that session `except` did not send; null with none.
   * The typing time comes first, since a transcript's time can be rounded down to the second.
   */
  firstMessageSince(sessionId: string, ord: number, at: number, except: string): ConversationMessage | null {
    return this.#messages('SELECT * FROM messages WHERE sessionId = ? AND ord > ? AND COALESCE(pastedAt, at) >= ? AND (fromSession IS NULL OR fromSession <> ?) ORDER BY ord LIMIT 1', sessionId, ord, at, except)[0] ?? null;
  }

  /** Whether the session's agent wrote a reply or an aside that stands; Volant Code's notes and withdrawn copies do not count. */
  answered(sessionId: string): boolean {
    return this.#get("SELECT 1 AS found FROM replies WHERE sessionId = ? AND kind IN ('reply', 'aside') AND withdrawn = 0 LIMIT 1", sessionId) !== undefined;
  }

  /** A session's newest replies, newest first. */
  latestReplies(sessionId: string, limit: number): ConversationReply[] {
    return this.#replies(`SELECT * FROM replies WHERE sessionId = :id ORDER BY ${REPLY_PLACE} DESC, ord DESC LIMIT :limit`, { id: sessionId, limit });
  }

  /**
   * A session's messages and replies in order (`inTranscript`), at most `limit` of the newest before the item `before`, and whether there are
   * older ones.
   */
  conversation(sessionId: string, before: string | null, limit: number, withdrawn = true): { items: ConversationItem[]; more: boolean } {
    // The cursor is the oldest item the reader has, by its place.
    const found =
      before === null
        ? null
        : this.#get(`SELECT ${MESSAGE_PLACE} AS place, ord FROM messages WHERE id = :item AND sessionId = :id UNION ALL SELECT ${REPLY_PLACE} AS place, ord FROM replies WHERE id = :item AND sessionId = :id`, {
            item: before,
            id: sessionId,
          });

    // A cursor of another session, or one retention deleted, has nothing before it.
    if (found === undefined) {
      return { items: [], more: false };
    }

    const cursor = found === null ? { place: 2, ord: Number.MAX_SAFE_INTEGER } : { place: number.read(found['place'], 'messages', 'place'), ord: number.read(found['ord'], 'messages', 'ord') };
    // A view leaves withdrawn items out before the limit, so a page of them never stops it paging back.
    const shown = withdrawn ? '' : 'AND withdrawn = 0';
    const older = (place: string) => `sessionId = :id ${shown} AND (${place} < :place OR (${place} = :place AND ord < :ord)) ORDER BY ${place} DESC, ord DESC LIMIT :limit`;
    const bind = { id: sessionId, place: cursor.place, ord: cursor.ord, limit: limit + 1 };
    const merged = [
      ...this.#messages(`SELECT * FROM messages WHERE ${older(MESSAGE_PLACE)}`, bind).map((message) => ({ type: 'message' as const, ...message })),
      ...this.#replies(`SELECT * FROM replies WHERE ${NOT_KEPT} AND ${older(REPLY_PLACE)}`, bind).map((reply) => ({ type: 'reply' as const, ...reply })),
    ].sort((a, b) => placeOf(b) - placeOf(a) || b.ord - a.ord);

    return { items: merged.slice(0, limit).reverse(), more: merged.length > limit };
  }

  /** The session's items no harness record holds, as `conversation` gives them: the messages its harness never received and Volant Code's notes. */
  ownItems(sessionId: string, before: string | null, limit: number): { items: ConversationItem[]; more: boolean } {
    const items: ConversationItem[] = [
      ...this.#messages('SELECT * FROM messages WHERE sessionId = ? AND transcriptUuid IS NULL AND withdrawn = 0', sessionId).map((message) => ({ type: 'message' as const, ...message })),
      ...this.#replies("SELECT * FROM replies WHERE sessionId = ? AND kind = 'note' AND withdrawn = 0", sessionId).map((reply) => ({ type: 'reply' as const, ...reply })),
    ].sort((a, b) => placeOf(a) - placeOf(b) || a.ord - b.ord);
    const end = before === null ? items.length : Math.max(0, items.findIndex((item) => item.id === before));
    const start = Math.max(0, end - limit);

    return { items: items.slice(start, end), more: start > 0 };
  }

  checkpoint(sessionId: string): TranscriptCheckpoint | null {
    const row = this.#get('SELECT * FROM checkpoints WHERE sessionId = ?', sessionId);

    return row === undefined ? null : decodeCheckpoint(row);
  }

  /** Keeps a session's transcript checkpoint; none for a session no longer stored. */
  setCheckpoint(checkpoint: TranscriptCheckpoint): void {
    const { sessionId, transcript, offset, lastUuid, lastAt } = checkpoint;

    if (!this.#sessionStored(sessionId)) {
      return;
    }

    this.#run(
      'INSERT INTO checkpoints (sessionId, transcript, offset, lastUuid, lastAt) VALUES (:sessionId, :transcript, :offset, :lastUuid, :lastAt) ON CONFLICT (sessionId) DO UPDATE SET transcript = excluded.transcript, offset = excluded.offset, lastUuid = excluded.lastUuid, lastAt = excluded.lastAt',
      writeRow('checkpoints', CHECKPOINT, { sessionId, transcript, offset, lastUuid, lastAt }),
    );
  }

  /**
   * Adds a state, or updates the one with its ID in place, keeping its place; keeps the newest `CONVERSATION_RETENTION` states of the session.
   * A new state of a session or work item no longer stored is not kept, and the result is false.
   */
  setState(state: ConversationState): boolean {
    const { id, sessionId, workItemId, replyId, at, headline } = state;

    if (this.state(id) !== null) {
      this.#statements.update('states', writeRow('states', STATE, { at, headline }), id);
      return true;
    }

    if ((sessionId !== null && this.#sessions.session(sessionId) === null) || (workItemId !== null && this.#get('SELECT 1 FROM workItems WHERE id = ?', workItemId) === undefined)) {
      return false;
    }

    this.#statements.insert('states', writeRow('states', STATE, { id, sessionId, workItemId, replyId, at, headline }));

    if (sessionId !== null) {
      this.#run('DELETE FROM states WHERE sessionId = :id AND seq < (SELECT MIN(seq) FROM (SELECT seq FROM states WHERE sessionId = :id ORDER BY seq DESC LIMIT :keep))', { id: sessionId, keep: CONVERSATION_RETENTION });
    }

    return true;
  }

  state(id: string): ConversationState | null {
    return this.#states('SELECT * FROM states WHERE id = ?', id)[0] ?? null;
  }

  /** A session's newest state; null before its first. */
  latestState(sessionId: string): ConversationState | null {
    return this.#states('SELECT * FROM states WHERE sessionId = ? ORDER BY seq DESC LIMIT 1', sessionId)[0] ?? null;
  }

  /**
   * A work item's state: its current session's newest, else the newest from any of its sessions but a child session, or the migration; null with
   * none. A replaced session that writes a state later does not take it over.
   */
  workItemState(workItemId: number): ConversationState | null {
    return this.workItemStatesAmong([workItemId])[0] ?? null;
  }

  /** The state (`workItemState`) of each of `workItemIds` that has one, in one read. */
  workItemStatesAmong(workItemIds: readonly number[]): ConversationState[] {
    return this.#states(`SELECT * FROM states WHERE seq IN (SELECT (SELECT seq FROM states WHERE workItemId = ids.value AND ${NOT_A_CHILD} ORDER BY sessionId IS ${CURRENT_SESSION} DESC, seq DESC LIMIT 1) FROM json_each(?) AS ids)`, JSON.stringify(workItemIds));
  }

  /** A work item's kept states, oldest first. */
  workItemStates(workItemId: number): ConversationState[] {
    return this.#states('SELECT * FROM states WHERE workItemId = ? ORDER BY seq', workItemId);
  }

  /** How many replies of a session are unread: those that `countsUnread` and that were not seen. */
  unreadCount(sessionId: string): number {
    const row = this.#get(`SELECT COUNT(*) AS unread FROM replies WHERE sessionId = :id AND ${UNREAD_REPLY}`, { id: sessionId })!;

    return number.read(row['unread'], 'replies', 'unread');
  }

  /**
   * Marks a session's replies seen at `at`, each on its own; one already seen keeps its time. Returns the IDs it marked, or null, marking
   * nothing, when an ID is not a reply of the session.
   */
  markSeen(sessionId: string, ids: readonly string[], at: number): string[] | null {
    const wanted = [...new Set(ids)];
    const replies =
      wanted.length === 0
        ? []
        : this.#all(`SELECT id, seenAt FROM replies WHERE sessionId = ? AND id IN (${wanted.map(() => '?').join(', ')})`, sessionId, ...wanted).map((row) => ({
            id: text.read(row['id'], 'replies', 'id'),
            seenAt: optionalNumber.read(row['seenAt'], 'replies', 'seenAt'),
          }));

    if (replies.length !== wanted.length) {
      return null;
    }

    const marked = replies.filter((one) => one.seenAt === null).map((one) => one.id);

    for (const id of marked) {
      this.#run('UPDATE replies SET seenAt = ? WHERE id = ? AND seenAt IS NULL', at, id);
    }

    return marked;
  }

  /** A work item's artifacts, in the order they were first announced. */
  artifacts(workItemId: number): StoredArtifact[] {
    return this.#all('SELECT id, path, title, kind, at, announcedAt, legacyName FROM artifacts WHERE workItemId = ? ORDER BY id', workItemId).map(decodeArtifact);
  }

  /**
   * Keeps a file a reply or report announced for a work item, by its real path: once, with its first ID and time, and the time, title and kind
   * of its latest announcement, which an earlier one read again does not move back. Whether that changed what was kept; nothing
   * is kept for a work item no longer stored.
   */
  announceArtifact(workItemId: number, path: string, title: string | null, kind: string | null, at: number): boolean {
    if (this.#get('SELECT 1 FROM workItems WHERE id = ?', workItemId) === undefined) {
      return false;
    }

    const before = this.#get('SELECT title, kind, announcedAt FROM artifacts WHERE workItemId = ? AND path = ?', workItemId, path);

    const latest = before === undefined ? null : number.read(before['announcedAt'], 'artifacts', 'announcedAt');

    // The same announcement read again, or an earlier one, changes nothing.
    if (latest !== null && (latest > at || (latest === at && optionalText.read(before!['title'], 'artifacts', 'title') === title && optionalText.read(before!['kind'], 'artifacts', 'kind') === kind))) {
      return false;
    }

    this.#run(
      // An earlier announcement read again after a later one keeps the later one's title and kind.
      'INSERT INTO artifacts (workItemId, path, title, kind, at, announcedAt) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (workItemId, path) DO UPDATE SET title = CASE WHEN excluded.announcedAt >= announcedAt THEN excluded.title ELSE title END, kind = CASE WHEN excluded.announcedAt >= announcedAt THEN excluded.kind ELSE kind END, announcedAt = MAX(announcedAt, excluded.announcedAt)',
      workItemId,
      path,
      title,
      kind,
      at,
      at,
    );
    return true;
  }

  /** The chapter counts of each of a session's counted turns, by turn ID; a turn counted with no calls has none. */
  turnCalls(sessionId: string): Map<string, ChapterCount[]> {
    return new Map(this.#all('SELECT turnId, chapters FROM turnCalls WHERE sessionId = ?', sessionId).map((row) => [text.read(row['turnId'], 'turnCalls', 'turnId'), CHAPTER_COUNTS.read(row['chapters'], 'turnCalls', 'chapters')]));
  }

  /** Stores a finished turn's chapter counts, read once from its harness's record; nothing for a session no longer stored. */
  setTurnCalls(sessionId: string, turnId: string, chapters: readonly ChapterCount[]): void {
    if (this.#sessionStored(sessionId)) {
      this.#run('INSERT OR REPLACE INTO turnCalls (sessionId, turnId, chapters) VALUES (?, ?, ?)', sessionId, turnId, JSON.stringify(chapters));
    }
  }

  /** A session's `stage` reports, oldest first; a review report's state starts no chapter. */
  stageReports(sessionId: string): StageReport[] {
    return this.#states('SELECT * FROM states WHERE sessionId = ? AND replyId IS NULL AND id NOT LIKE \'review-%\' ORDER BY seq', sessionId).map(({ id, at, headline }) => ({ id, at, headline }));
  }

  /** The native IDs of each of a session's items, by item ID: its transcript entry, its API message and its lines' entries. */
  nativeIds(sessionId: string): Map<string, string[]> {
    const rows = this.#all('SELECT id, transcriptUuid, NULL AS apiMessageId, NULL AS blocks FROM messages WHERE sessionId = :id UNION ALL SELECT id, transcriptUuid, apiMessageId, blocks FROM replies WHERE sessionId = :id', { id: sessionId });

    return new Map(rows.map((row) => [text.read(row['id'], 'replies', 'id'), nativeIdsOf(row)]));
  }

  /** Advances every session's revision after a deleted work item took its sessions' conversations with it. */
  forgetDeleted(): void {
    this.#revisionEpoch++;
  }

  #nextOrd(): number {
    const row = this.#get('SELECT MAX(COALESCE((SELECT MAX(ord) FROM messages), 0), COALESCE((SELECT MAX(ord) FROM replies), 0)) AS ord')!;

    return number.read(row['ord'], 'messages', 'ord') + 1;
  }

  /**
   * The native ID of the newest entry retention deleted from the session's conversation, so its record holds older items than the store; empty
   * when not known, and null when retention deleted none.
   */
  prunedTo(sessionId: string): string | null {
    return optionalText.read(this.#get('SELECT prunedTo FROM sessions WHERE id = ?', sessionId)?.['prunedTo'] ?? null, 'sessions', 'prunedTo');
  }

  /** Whether there are items older than the stored pages: entries retention deleted, which the record holds, or notes it kept. */
  hasEarlier(sessionId: string): boolean {
    return this.prunedTo(sessionId) !== null || this.#get(`SELECT 1 FROM replies WHERE sessionId = ? AND NOT (${NOT_KEPT}) LIMIT 1`, sessionId) !== undefined;
  }

  prunedEntries(sessionId: string, ids: readonly string[]): number {
    const to = this.prunedTo(sessionId);
    const pruned = to === null ? 0 : ids.lastIndexOf(to) + 1;

    if (to === null || pruned > 0) {
      return pruned;
    }

    const stored = new Set([...this.nativeIds(sessionId).values()].flat());

    return Math.max(0, ids.findIndex((id) => stored.has(id)));
  }

  /** The session's notes older than its newest items, oldest first, each with the native ID of the entry it follows; empty when not known. */
  keptNotes(sessionId: string): Array<{ follows: string; note: ConversationReply }> {
    return this.#all(`SELECT * FROM replies WHERE sessionId = ? AND NOT (${NOT_KEPT}) ORDER BY ord`, sessionId).map((row) => ({ follows: text.read(row['follows'], 'replies', 'follows'), note: decodeReply(row) }));
  }

  /**
   * Deletes a session's items beyond the newest `CONVERSATION_RETENTION`, counting messages and replies together. A note stays, set apart with
   * the entry it follows (`keptNotes`), since no transcript holds it.
   */
  #prune(sessionId: string): void {
    // The oldest item kept; everything before it, by place, goes.
    const kept = this.#get(
      `SELECT place, ord FROM (SELECT ${MESSAGE_PLACE} AS place, ord FROM messages WHERE sessionId = :id UNION ALL SELECT ${REPLY_PLACE} AS place, ord FROM replies WHERE sessionId = :id AND ${NOT_KEPT}) ORDER BY place DESC, ord DESC LIMIT 1 OFFSET :offset`,
      { id: sessionId, offset: CONVERSATION_RETENTION - 1 },
    );

    if (kept === undefined) {
      return;
    }

    const bind = { id: sessionId, place: number.read(kept['place'], 'messages', 'place'), ord: number.read(kept['ord'], 'messages', 'ord') };
    // A message not yet written stays: the server's queue still holds it, and sends it only while its row is there.
    const older = (place: string): string => `sessionId = :id AND (${place} < :place OR (${place} = :place AND ord < :ord))${place === MESSAGE_PLACE ? " AND delivery IS NOT 'open'" : ''}`;

    const items: ConversationItem[] = [
      ...this.#messages(`SELECT * FROM messages WHERE ${older(MESSAGE_PLACE)}`, bind).map((message) => ({ type: 'message' as const, ...message })),
      ...this.#replies(`SELECT * FROM replies WHERE ${NOT_KEPT} AND ${older(REPLY_PLACE)}`, bind).map((reply) => ({ type: 'reply' as const, ...reply })),
    ].sort((a, b) => placeOf(a) - placeOf(b) || a.ord - b.ord);

    if (items.length === 0) {
      return;
    }

    this.beforePrune?.(sessionId, items);
    this.#changed(sessionId);

    let to = this.prunedTo(sessionId);

    for (const item of items) {
      this.prunedAfter.set(item.id, to);

      if (item.type === 'reply' && item.kind === 'note') {
        this.#run('UPDATE replies SET follows = ? WHERE id = ?', to ?? '', item.id);
      } else {
        to = item.transcriptUuid ?? to ?? '';
        this.#run(`DELETE FROM ${item.type === 'message' ? 'messages' : 'replies'} WHERE id = ?`, item.id);
      }
    }

    this.#run('UPDATE sessions SET prunedTo = ? WHERE id = ?', to, sessionId);

    // A turn's counts go with its message.
    this.#run('DELETE FROM turnCalls WHERE sessionId = ? AND turnId NOT IN (SELECT id FROM messages WHERE sessionId = ?)', sessionId, sessionId);
  }
}
