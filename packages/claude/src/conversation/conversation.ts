import { t } from '@volant/shared/language/serverTexts';
import { createHash } from 'node:crypto';
import { auditShape } from '@volant/core/shapes';
import type { ConversationMessage, TranscriptCheckpoint } from '@volant/domain/conversation/conversation';
import type { LogLevel } from '@volant/domain/contract/log';
import type { ConversationChange, ConversationStore, ReplyBlock, SessionLog, Via } from '@volant/domain/contract/conversation';
import type { DeliveryEvidence } from '@volant/domain/conversation/delivery';
import { hostPlatform } from '@volant/domain/git/pathCase';
import { parseReply, stripAside } from '@volant/shared/conversation/replyTags';
import { stripMessageTags } from '@volant/shared/conversation/messageTags';
import { ScreenHold } from './screenHold.js';
import type { HoldOptions } from './screenHold.js';
import { drawnKeysOf, keyOf } from './replyMatching.js';
import { ScreenReader } from '../terminal/screenReader.js';
import { holdsPrompt, pasteText } from '../terminal/input.js';
import type { InputScreen } from '../terminal/input.js';
import type { ScreenRead } from '../terminal/screen.js';
import { imageLines, imagePasted, parseLine } from '../transcript/transcript.js';
import type { TranscriptEntry } from '../transcript/transcript.js';
import { callLabels } from '../transcript/tools.js';
import { TRANSCRIPT_IGNORED, TRANSCRIPT_READ, transcriptShape } from '../transcript/shapes.js';
import type { TranscriptCursor, TranscriptFile, TranscriptLine } from '../transcript/file.js';

/** What a Code Mode session's conversation reaches: the store, the server's log of the session, which publishes its replies, and how long a screen copy is held. */
export interface SessionConversationDeps {
  store: ConversationStore;
  sessionLog: SessionLog;
  now(): number;
  newId(): string;
  onChange(change: ConversationChange): void;
  /** What the reader saw of a message the server sent to this session, from which the server settles its delivery and tells the windows. */
  delivery(messageIds: readonly string[], evidence: DeliveryEvidence): void;
  log(line: string, level?: LogLevel): void;
  /** The session's current launch, whose failures are noted once each. */
  launch?(): string | null;
  /** Whether the session is a structured leg, which only the server sends messages to. */
  structured?(): boolean;
  hold?: HoldOptions;
  /** The platform whose file names the transcript paths are, which decides whether case tells two apart; this one's by default. */
  platform?: string;
}

/** After a resize, the screen is read again only after this long, and then whatever it shows counts as read. */
export const RESIZE_SETTLE_MS = 1_000;
/** A typed message's transcript entry may carry a time a little before the server's record of its paste. */
const TYPED_SLACK_MS = 2_000;
/**
 * How long after its paste an entry still confirms a message the transcript did not confirm in time. A sent one has no limit: the transcript
 * already showed it, as a queued message Claude takes later.
 */
export const TYPED_LATE_MS = 120_000;

/** Whether a transcript entry written at `at` can be this typed message's. */
function confirms(at: number, message: ConversationMessage): boolean {
  return message.pastedAt !== null && at >= message.pastedAt - TYPED_SLACK_MS && (message.delivery === 'sent' || message.delivery === 'unconfirmed' || at <= message.pastedAt + TYPED_LATE_MS);
}

/** The operator's prompt the transcript ends with: nothing on the main thread, such as a reply, follows its line yet. */
interface OpenPrompt {
  /** The line's `parentUuid`, null for a conversation's first. */
  parent: string | null;
  text: string;
  /** The messages the line stands for: several typed as one share it. */
  messages: string[];
  launch: string | null;
  /** Whether the screen showed a turn since the line was read. */
  ran: boolean;
}

/**
 * Whether `text` is these messages typed as one (`joinMessages`): each pasted alone, in order, a blank line between, a message after the first
 * with its tags at the start of its paragraph; the transcript's reading already took the first message's tags off.
 */
export function typedTogether(text: string, messages: readonly ConversationMessage[]): boolean {
  let rest = text.trim();

  for (const [index, message] of messages.entries()) {
    if (index > 0) {
      if (!rest.startsWith('\n\n')) {
        return false;
      }

      rest = stripMessageTags(rest.slice(2));
    }

    const own = pasteText(message.text);

    if (own === '' || !rest.startsWith(own)) {
      return false;
    }

    rest = rest.slice(own.length);
  }

  return rest === '';
}

/** A typed `/clear`, which moves the session to a new transcript file that records it. */
const CLEAR = /^\/clear(?:\s|$)/;

/**
 * How much of a transcript before the point a reader starts at is indexed for `#answered`, and how much of a new transcript's start is checked
 * for copied history. A transcript can grow to hundreds of megabytes, and reading it all would hold up the server.
 */
export const INDEX_TAIL_BYTES = 8 * 1024 * 1024;
export const COPIED_HEAD_BYTES = 1024 * 1024;

/** How many stored replies seed the screen reader, so the screen's old replies, redrawn, are never published again. */
const SEED_REPLIES = 200;

/**
 * Whether two paths name the same transcript, whichever separators built them, as the server's lookups and a stored checkpoint may differ, and on
 * Windows whatever their case: Claude Code may spell its project folder's drive `D--` where a checkpoint has `d--`. A macOS volume may be
 * case-sensitive, where two such paths are two transcripts.
 */
function sameFile(a: string, b: string, platform: string | undefined = hostPlatform()): boolean {
  const key = (path: string): string => (platform === 'win32' ? path.replaceAll('\\', '/').toLowerCase() : path.replaceAll('\\', '/'));

  return key(a) === key(b);
}

/** How many lines a reply's walk up its chain passes at most before it gives up, which also ends a chain that loops. */
const CHAIN_STEPS = 100_000;

/** The message a line's chain reaches, null for none, and how many lines lie between. */
type Reach = { message: string | null; steps: number };

/**
 * The stream's text blocks of an API message after the last one its transcript lines hold, whole or, as a block the throttle has not caught up on
 * yet, its start; all of them when no line holds one, as when the only line is one of thinking.
 */
export function liveBlocks(confirmed: readonly ReplyBlock[], blocks: readonly string[]): string[] {
  const held = (block: string): boolean => confirmed.some((line) => line.text.trim().startsWith(block.trim()));
  const last = blocks.reduce((found, block, index) => (block.trim() !== '' && held(block) ? index : found), -1);

  return blocks.slice(last + 1);
}

/** The key of a note written once per launch about `subject`, such as a hook or an MCP server that failed. */
export function launchKey(sessionId: string, launch: string | null, subject: string): string {
  return `${sessionId}-${launch ?? ''}-${createHash('sha256').update(subject).digest('hex').slice(0, 16)}`;
}

/** Where the session's transcript is now: its file, or null while it has none. */
export interface TranscriptState {
  path: string | null;
}

/**
 * One Code Mode session's conversation: its messages and replies from its transcript, the authority, with the
 * screen as an early copy held `TRANSCRIPT_WAIT_MS` for the transcript's, and withdrawn when no transcript copy comes.
 */
export class SessionConversation {
  readonly #log: SessionLog;
  readonly #reader: ScreenReader;
  readonly #hold: ScreenHold;
  #lastAssistantAt = 0;
  /** Whether the last main-thread line read was Claude Code's retry after an API error. */
  #retrying = false;
  #screenSize: string | null = null;
  #resizedAt: number | null = null;
  readonly #seen = new Set<string>();
  /** The transcript file the conversation reads, its cursor there, and the checkpoint past what it read. */
  #file: TranscriptFile | null = null;
  #cursor: TranscriptCursor | null = null;
  #checkpoint: TranscriptCheckpoint | null = null;
  /** The session's latest message, which the reply published next answers unless `#answers` names one. */
  #lastMessage: string | null;
  /** The message the transcript says the reply published next answers; null to answer `#lastMessage`. */
  #answers: string | null = null;
  /** The prompt the transcript ends with, which Claude Code can still rewind (`rewound`); null once anything answers it. */
  #open: OpenPrompt | null = null;
  /** Whether the transcript still ends with a prompt the screen showed rewound, whose turn is over though no line says so. */
  #rewound = false;
  /** The messages the transcript line imported last stands for. */
  #received: string[] = [];
  /** The transcript line of the reply published next; null when it has none. */
  #transcriptUuid: string | null = null;

  constructor(
    readonly sessionId: string,
    readonly workItemId: number | null,
    private readonly deps: SessionConversationDeps,
  ) {
    this.#log = deps.sessionLog;
    this.#hold = new ScreenHold(
      (text, at, aside, via, replaces) =>
        this.#log.publish({ text, at, via, replaces, answers: this.#answers ?? this.#lastMessage, transcriptUuid: this.#transcriptUuid, ...(via === 'transcript' && this.#apiMessage !== undefined ? { apiMessage: this.#apiMessage } : {}), ...(aside ? { aside: true as const } : {}) }),
      deps.hold,
    );
    this.#reader = new ScreenReader((text, aside, replaces) => this.#hold.screen(text, aside, replaces), deps.now);

    // A reply read after a server restart answers the last message stored before it.
    this.#lastMessage = deps.store.latestMessageId(sessionId);

    let newest = true;

    // Newest first.
    for (const reply of deps.store.latestReplies(sessionId, SEED_REPLIES)) {
      const key = keyOf(reply.opening);

      // A note still waiting for its transcript line when the server stopped.
      if (reply.kind === 'note' && reply.transcriptUuid !== null) {
        this.#placeAfter.set(reply.transcriptUuid, reply.id);
      }

      this.#reader.saw(reply.opening);

      // A screen copy still waiting when the server stopped waits again, so it is replaced or withdrawn rather than left as a reply.
      if (reply.source === 'screen' && !reply.withdrawn) {
        this.#reader.adopt(key, this.#hold.adopt(reply.id), newest);
      }

      newest = false;
    }

    // The screen draws each line of a joined reply as a block of its own.
    for (const text of deps.store.replyBlocks(sessionId, SEED_REPLIES)) {
      this.#reader.saw(stripAside(text).text);
    }
  }

  /**
   * Reads the session's transcript from `file` on, from the stored checkpoint, following the session to a new transcript file; the file's reads
   * then feed the conversation. Returns the cursor, or null while the session has no transcript.
   */
  follow(file: TranscriptFile | null): TranscriptCursor | null {
    if (file === null) {
      return null;
    }

    if (file === this.#file) {
      return this.#cursor;
    }

    this.#cursor?.close();

    let checkpoint = this.deps.store.checkpoint(this.sessionId);

    if (checkpoint === null || !sameFile(checkpoint.transcript, file.path, this.deps.platform)) {
      checkpoint = this.#switchTo(file, checkpoint);
    }

    // After a server restart, the lines read before it rebuild the index `#answered` follows.
    if (!this.#indexed) {
      this.#indexed = true;

      if (checkpoint.offset > 0) {
        for (const line of file.lines(checkpoint.offset - INDEX_TAIL_BYTES, checkpoint.offset)) {
          this.#index(this.#parse(line), line);
        }
      }
    }

    this.#file = file;
    this.#checkpoint = checkpoint;
    this.#cursor = file.cursor({ at: checkpoint.offset }, (lines, _restarted, offset) => this.#import(lines, offset));

    return this.#cursor;
  }

  /**
   * Follows `file` and reads one bounded batch of what the transcript added, for the conversation and the `also` cursors of the same file, which
   * share the batch's decode; returns whether more may be left for any of them.
   */
  readTranscript(file: TranscriptFile | null, also: readonly TranscriptCursor[] = []): boolean {
    const cursor = this.follow(file);

    return file !== null && file.readBatch(cursor === null ? also : [cursor, ...also]);
  }

  /** Stops reading the transcript. */
  close(): void {
    this.#cursor?.close();
    this.#cursor = null;
    this.#file = null;
  }

  /** Imports a batch of the transcript's lines and stores the checkpoint past them. */
  #import(lines: readonly TranscriptLine[], offset: number): void {
    const checkpoint = this.#checkpoint!;
    let { lastUuid, lastAt } = checkpoint;

    // Line order is the conversation's order; the lines' timestamps are not in order.
    for (const line of lines) {
      const parsed = this.#parse(line);
      const { entry, assistantAt, uuid, parent, at, received } = parsed;

      if (line.json !== null) auditShape(this.deps.log, 'claude', transcriptShape(line.json), TRANSCRIPT_READ, TRANSCRIPT_IGNORED, typeof line.json['version'] === 'string' ? line.json['version'] : null);

      this.#index(parsed, line);

      if (assistantAt !== null) {
        this.#lastAssistantAt = Math.max(this.#lastAssistantAt, assistantAt);
      }

      lastUuid = uuid ?? lastUuid;
      lastAt = at ?? lastAt;

      // An entry is read once, also across a restart and a transcript replaced by a shorter copy.
      if (entry !== null && (entry.uuid === null || (!this.#seen.has(entry.uuid) && !this.deps.store.hasTranscriptEntry(this.sessionId, entry.uuid)))) {
        this.#answers = entry.kind === 'reply' ? this.#answered(parent) : null;
        this.#received = [];
        try {
          this.#entry(entry);
        } finally {
          this.#answers = null;
        }

        // Seen once stored, so an entry a failed store write left out is read again.
        if (entry.uuid !== null) {
          this.#seen.add(entry.uuid);
        }

        if (entry.kind === 'message' && line.json?.['type'] === 'user') this.#prompted(entry.text, line.json['parentUuid']);
      } else if (entry === null && received !== null) {
        this.#withdrawSent(received);
      } else if (parsed.popped !== undefined) {
        this.#takenBack(parsed.popped, at ?? 0);
      }

      // One note per streak of retries; a line's note is written once, also when the transcript is read again.
      if (parsed.note !== undefined && uuid !== null && !(parsed.note.retry === true && this.#retrying)) {
        const call = parsed.note.call === undefined ? undefined : this.#calls.get(parsed.note.call);

        this.#log.note(call === undefined ? parsed.note.text : `${parsed.note.text}: ${call}`, null, parsed.note.perLaunch === undefined ? `${this.sessionId}-${uuid}` : launchKey(this.sessionId, this.deps.launch?.() ?? null, parsed.note.perLaunch));
      }

      if (line.json?.['isSidechain'] !== true && (line.json?.['type'] === 'assistant' || (line.json?.['type'] === 'user' && entry?.kind !== 'message'))) {
        this.#open = null;
        this.#rewound = false;
      }

      if (parsed.note?.retry === true || (line.json?.['isSidechain'] !== true && (line.json?.['type'] === 'user' || line.json?.['type'] === 'assistant'))) {
        this.#retrying = parsed.note?.retry === true;
      }

      if (uuid !== null && this.#placeAfter.has(uuid)) {
        this.#place(this.#placeAfter.get(uuid)!);
        this.#placeAfter.delete(uuid);
      }
    }

    const next = { sessionId: this.sessionId, transcript: checkpoint.transcript, offset, lastUuid, lastAt };

    this.deps.store.setCheckpoint(next);
    this.#checkpoint = next;
  }

  /**
   * A new transcript file for the session. The first one is read from its start. After `/clear` the new file starts empty; after `/branch` or
   * `/resume` its entries are history copied from another conversation, older than the last entry read, so the reader starts at its end and the
   * view says the conversation continued from another session.
   */
  #switchTo(file: TranscriptFile, previous: TranscriptCheckpoint | null): TranscriptCheckpoint {
    const { path } = file;
    let offset = 0;

    if (previous !== null) {
      // Copied history comes first in the new file; a first line longer than the part read is copied history too, as a new file starts small.
      const head = file.lines(0, COPIED_HEAD_BYTES);
      const copied = (head.length === 0 && file.end() > 0) || head.some((line) => {
        const { at } = parseLine(line);

        return at !== null && previous.lastAt !== null && at < previous.lastAt;
      });

      // A message typed into the earlier transcript is never confirmed by an entry of this one, so it keeps its place, unconfirmed if it was
      // counted as sent; a typed `/clear` is the first line of the file it starts, so it waits for that line.
      for (const message of this.deps.store.typedAwaitingTranscript(this.sessionId)) {
        // One still being typed goes to whichever transcript is current, so its paste time still places it.
        if (message.delivery !== 'open' && (copied || !CLEAR.test(message.text.trim()))) {
          // A sent one changes in the server's one write, so a stop between two writes never leaves it sent with no paste time to match.
          if (message.delivery === 'sent') {
            this.#logUnconfirmed(message, 'its session moved to another transcript');
            this.deps.delivery([message.id], { kind: 'unconfirmed', error: t('claude.unconfirmed.error'), moved: true });
          } else {
            this.deps.store.updateMessage(message.id, { pastedAt: null, provisional: false });
          }
        }
      }

      if (copied) {
        offset = file.end();
        this.#log.note(t('claude.continued.note'));
      }

      this.deps.log(`session ${this.sessionId} transcript moved to ${path}${copied ? ', after copied history' : ''}`);
    }

    this.#open = null;
    this.#rewound = false;
    // Chains do not cross transcripts, and a note waiting for a line of an earlier one stays where it is.
    this.#parents.clear();

    if (previous !== null) {
      for (const id of this.#placeAfter.values()) this.deps.store.updateReply(id, { transcriptUuid: null, source: 'transcript' });
      this.#placeAfter.clear();
    }
    this.#messageLines.clear();
    this.#forgetWalks();
    this.#indexed = true;

    if (offset > 0) {
      for (const line of file.lines(offset - INDEX_TAIL_BYTES, offset)) {
        this.#index(this.#parse(line), line);
      }
    }

    const checkpoint = { sessionId: this.sessionId, transcript: path, offset, lastUuid: null, lastAt: previous?.lastAt ?? null };

    this.deps.store.setCheckpoint(checkpoint);

    return checkpoint;
  }

  /** Reads a screen the holder serialized; after a resize, nothing for `RESIZE_SETTLE_MS`, and then the screen as already read. */
  readScreen(screen: ScreenRead): void {
    const size = `${screen.cols}x${screen.rows}`;
    const now = this.deps.now();

    if (this.#screenSize !== null && this.#screenSize !== size) {
      this.#resizedAt = now;
    }

    this.#screenSize = size;

    const bullet = (index: number): boolean => screen.bullets[index] === true;

    if (this.#resizedAt !== null) {
      if (now - this.#resizedAt < RESIZE_SETTLE_MS) {
        return;
      }

      this.#resizedAt = null;
      this.#reader.skip(screen.lines, bullet);
      return;
    }

    this.#reader.read(screen.lines, bullet);
  }

  /**
   * Withdraws screen copies that got no transcript copy in time; `busy` says whether the session is in a turn. A typed message counted as sent
   * that no transcript line has shown `TYPED_LATE_MS` after its paste, and no queue line either, is `unconfirmed`.
   */
  /**
   * A note of Volant Code's own in the conversation, such as that a turn was interrupted. With `after`, the UUID of the transcript line it
   * follows, a note heard before the transcript reached that line moves after it once read, so it follows the replies written before it. The
   * line must be no entry of the conversation, such as an interrupt marker, since its UUID is kept as the note's own until then. With `key`, a
   * note already written under it is not written again.
   */
  note(text: string, after: string | null = null, key?: string): void {
    // The line is kept as the note's `transcriptUuid` until it is read, so a restart before then still places the note.
    const pending = after !== null && !this.#parents.has(after) ? after : null;
    const id = this.#log.note(text, pending, key);

    if (pending !== null) {
      this.#placeAfter.set(pending, id);
    }
  }

  /**
   * A message the session's structured stream shows the CLI accepted (§6): it is sent, so no time without a transcript line makes it
   * `unconfirmed`; its transcript line, which carries its UUID, places it.
   */
  accept(messageId: string): void {
    this.#accepted.add(messageId);
    this.deps.delivery([messageId], { kind: 'accepted' });
  }

  /** Messages the structured stream accepted, which wait for their transcript line however long the CLI keeps them queued. */
  readonly #accepted = new Set<string>();

  /**
   * The text a structured leg's stream shows Claude has written so far of the API message `messageId`, each text block's (§7): a provisional
   * reply, the stream copy, published first and then in place, which the transcript copy of the same message replaces. Once the transcript has
   * a block of it, the stream shows only the blocks after those, so a reply never shrinks back to the blocks read so far. `command`: the command
   * the turn runs for, whose message the reply answers.
   */
  stream(messageId: string, blocks: string[], command: string | null): void {
    this.#live.set(messageId, { blocks, command });

    const joined = this.deps.store.replyOfApiMessage(this.sessionId, messageId);
    const shown = joined === null ? null : this.deps.store.reply(joined.replyId);

    // A reply withdrawn, gone, or a screen copy, which the stream does not show.
    if (joined !== null && (shown === null || shown.withdrawn || shown.source === 'screen')) {
      return;
    }

    const confirmed = joined?.blocks ?? [];
    const after = liveBlocks(confirmed, blocks);

    // The transcript has every block the stream shows.
    if (shown?.source === 'transcript' && after.length === 0) {
      this.#live.delete(messageId);
      return;
    }

    const read = confirmed.map((block) => block.text).join('\n\n');
    const written = after.join('\n\n');
    const text = [read, written].filter((part) => part !== '').join('\n\n');

    if (text.trim() === '' || this.#shown.get(messageId) === text) {
      return;
    }

    const asked = command === null ? null : this.deps.store.message(`m-${command}`);
    const answers = asked !== null && asked.sessionId === this.sessionId ? asked.id : this.#lastMessage;

    this.#log.publish({ ...(confirmed.length === 0 ? { text } : { text: read, live: written }), at: shown?.at ?? this.deps.now(), via: 'stream', replaces: shown?.id, answers: shown?.answers ?? answers, transcriptUuid: null, ...(joined === null ? { apiMessage: { id: messageId, blocks: [] } } : {}) });
    this.#shown.set(messageId, text);
  }

  /** A text block a structured leg finished: the terminal's screen reader, after a switch, does not publish it again when Claude Code redraws it. */
  finished(text: string): void {
    this.#reader.saw(stripAside(text).text);
  }

  /** Each API message's newest text blocks from the stream, and the text its stream copy last showed, until the transcript has them all. */
  readonly #live = new Map<string, { blocks: string[]; command: string | null }>();
  readonly #shown = new Map<string, string>();

  tick(busy: boolean): void {
    for (const handle of this.#reader.unconfirmed(this.#lastAssistantAt, busy)) {
      const id = this.#hold.withdraw(handle);

      if (id !== null) {
        this.#log.withdraw(id);
      }
    }

    const now = this.deps.now();

    this.#unconfirm(
      this.deps.store.typedAwaitingTranscript(this.sessionId).filter((message) => message.pastedAt! + TYPED_LATE_MS < now && !this.#queued.has(message.id)),
      `not in the transcript ${TYPED_LATE_MS / 1000} s after its paste`,
    );
  }

  /**
   * The session ended: its transcript has been read to the end, so a screen copy still waiting for its transcript copy was never a reply, and one
   * still held is dropped.
   */
  end(): void {
    for (const handle of this.#reader.drain()) {
      const id = this.#hold.withdraw(handle);

      if (id !== null) {
        this.#log.withdraw(id);
      }
    }

    // A stream copy whose transcript copy has not come stays: it is what Claude wrote, and its transcript line still replaces it (§7).
    this.#live.clear();
    this.#shown.clear();

    // A message sent while the session was busy that Claude never received.
    for (const message of this.deps.store.provisionalMessages(this.sessionId)) {
      this.#withdrawSent(message.text);
    }

    this.#unconfirm(this.deps.store.typedAwaitingTranscript(this.sessionId), 'not in the transcript when the session ended');
  }

  /**
   * Marks typed messages counted as sent `unconfirmed`, so none looks sent, or waits last in the conversation, without a transcript line; a line
   * that shows one later still confirms it.
   */
  #unconfirm(messages: ConversationMessage[], why: string): void {
    for (const message of messages.filter((one) => one.delivery === 'sent' && !this.#accepted.has(one.id))) {
      this.#logUnconfirmed(message, why);
      this.deps.delivery([message.id], { kind: 'unconfirmed', error: t('claude.unconfirmed.error') });
    }
  }

  #logUnconfirmed(message: ConversationMessage, why: string): void {
    this.deps.log(`session ${this.sessionId}: message counted as sent, but Claude Code's transcript does not show it: ${why}`, 'warn');
  }

  /**
   * The waiting copy a transcript copy with these keys replaces: one with the same key, else the longest one a key starts with, of those in
   * `among` when given. A copy cut off matches a shorter one waiting beside it too, so every exact match is tried first.
   */
  #waiting(keys: Array<string | null>, among?: Set<string>): string | undefined {
    const waiting = [...this.#reader.ids.keys()].filter((one) => among === undefined || among.has(one));
    const mine = keys.filter((key): key is string => key !== null);

    const exact = mine.find((key) => waiting.includes(key));

    if (exact !== undefined) {
      return exact;
    }

    const starts = waiting.filter((one) => one !== '' && mine.some((key) => key.startsWith(one)));

    return starts.reduce<string | undefined>((best, one) => (best === undefined || one.length > best.length ? one : best), undefined);
  }

  /**
   * The message a reply answers: the first operator's message line on the reply's `parentUuid` chain, which matched the API requests for every
   * reply checked; null when the chain leaves the lines this server has read, such as after a restart.
   */
  #answered(parent: string | null): string | null {
    const walked: string[] = [];
    let found: Reach | null = null;

    for (let uuid = parent; uuid !== null && walked.length < CHAIN_STEPS; ) {
      const message = this.#messageLines.get(uuid);

      if (message !== undefined) {
        found = { message, steps: 0 };
        break;
      }

      found = this.#reaches.get(uuid) ?? null;

      if (found !== null) {
        break;
      }

      walked.push(uuid);

      const next = this.#parents.get(uuid);

      // A chain that leaves the lines read may reach a message once its missing line is read.
      if (next === undefined) {
        this.#openEnds.add(uuid);
      }

      uuid = next ?? null;

      if (uuid === null) {
        found = { message: null, steps: 0 };
      }
    }

    // A walk cut off at the step limit found nothing for the lines it passed.
    if (found === null) {
      return null;
    }

    const end = found;

    walked.forEach((uuid, index) => this.#reaches.set(uuid, { message: end.message, steps: end.steps + walked.length - index }));

    return walked.length + end.steps < CHAIN_STEPS ? end.message : null;
  }

  /** Names a message line, which can change what a walked chain reaches. */
  #messageLine(uuid: string, id: string): void {
    this.#messageLines.set(uuid, id);
    this.#forgetWalks();
  }

  #forgetWalks(): void {
    this.#reaches.clear();
    this.#openEnds.clear();
  }

  /**
   * A line as `parseLine` reads it, without a structured leg's queue lines: its stream says what Claude queued, and the line of a message a Stop
   * gave back may be read after the server deleted it, or match the same text sent again.
   */
  #parse(line: TranscriptLine): ReturnType<typeof parseLine> {
    const parsed = parseLine(line);

    return parsed.entry?.kind === 'sent' && this.deps.structured?.() === true ? { ...parsed, entry: null } : parsed;
  }

  /** Adds a line to the index `#answered` follows; a message line already stored names its message. A queue line names the typed messages it queued. */
  #index({ entry, uuid, parent }: ReturnType<typeof parseLine>, line: TranscriptLine): void {
    for (const [id, label] of callLabels(line.json)) this.#calls.set(id, label);

    if (entry?.kind === 'sent') {
      for (const message of this.#typed(entry.text, entry.at)) {
        this.#queued.add(message.id);
      }
    }

    if (uuid === null) {
      return;
    }

    if (this.#openEnds.has(uuid) || (this.#parents.has(uuid) && this.#parents.get(uuid) !== parent)) {
      this.#forgetWalks();
    }

    this.#parents.set(uuid, parent);

    if (entry?.kind === 'message' && !this.#messageLines.has(uuid)) {
      const stored = this.deps.store.messageByTranscriptUuid(this.sessionId, uuid);

      if (stored !== null) {
        this.#messageLine(uuid, stored.id);
      }
    }
  }

  /** The label of each of the main thread's tool calls read, by its ID, for a note about one. */
  readonly #calls = new Map<string, string>();
  /** Each line's parent, and the operator's message lines, by line UUID, of the current transcript, for `#answered`. */
  readonly #parents = new Map<string, string | null>();
  /** Notes heard before the transcript line they follow was read: the note's ID by the line's UUID. */
  readonly #placeAfter = new Map<string, string>();

  /** Moves a note to the end of the conversation, after the transcript items read so far, and forgets the line it waited for. */
  #place(id: string): void {
    const note = this.deps.store.reply(id);

    if (note === null) {
      return;
    }

    // Moved before its line is forgotten, so a stop between the two places it again rather than leaving it unplaced.
    this.deps.store.placeLast(id);
    this.deps.store.updateReply(id, { transcriptUuid: null, source: 'transcript' });
    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(id)! });
  }
  readonly #messageLines = new Map<string, string>();
  /**
   * What each line's chain reached when a reply's walk passed it, so the next reply's walk stops there instead of walking the whole chain again;
   * forgotten when a message line or a line a walk missed is read.
   */
  readonly #reaches = new Map<string, Reach>();
  /** The lines walks went past without having read them. */
  readonly #openEnds = new Set<string>();
  #indexed = false;
  /**
   * Typed messages whose queue line was read: Claude Code has them and takes them later, however long its turn runs, so time alone never makes
   * one `unconfirmed`. After a server restart, only the queue lines among those indexed count.
   */
  readonly #queued = new Set<string>();

  /** The oldest sent message with `text` that Claude has not received yet, typed in a terminal; a typed message is matched by `#typed`. */
  #sent(text: string): ConversationMessage | undefined {
    return this.deps.store.provisionalMessages(this.sessionId).find((message) => message.origin === 'terminal' && message.text === text);
  }

  /**
   * The typed messages a transcript line written at `at` with `text` records: the latest attempt pasted before it, never an older one with the
   * same words, or the messages pasted together as one, which share a paste time, in the order they were sent.
   */
  #typed(text: string, at: number): ConversationMessage[] {
    const awaiting = this.deps.store.typedAwaitingTranscript(this.sessionId).filter((message) => confirms(at, message));
    const together = new Map<number, ConversationMessage[]>();

    for (const message of awaiting) {
      together.set(message.pastedAt!, [...(together.get(message.pastedAt!) ?? []), message]);
    }

    // A message goes escaped, and a slash command chosen from the composer's list as it is.
    const exact = awaiting.filter((message) => pasteText(message.text) === text.trim() || pasteText(message.text, true) === text.trim());
    // An image path pasted on a line of its own is an image in the line's text. The line does not name the images, so messages
    // with its words and other images cannot be told apart, and none of them is taken.
    const pictured = awaiting.filter((message) => !exact.includes(message) && imagePasted(text, pasteText(message.text)));
    const images = new Set(pictured.map((message) => imageLines(pasteText(message.text)).join('\n')));

    const candidates = [
      ...[...exact, ...(images.size > 1 ? [] : pictured)].map((message) => [message]),
      ...[...together.values()].filter((messages) => messages.length > 1).map((messages) => [...messages].sort((a, b) => a.ord - b.ord)).filter((messages) => typedTogether(text, messages)),
    ];

    // The latest paste wins, a message alone over a group pasted at the same time.
    return candidates.reduce<ConversationMessage[]>((best, messages) => (best.length === 0 || messages[0]!.pastedAt! > best[0]!.pastedAt! ? messages : best), []);
  }

  /** A sent message Claude received as something other than a message from the operator, or never received. */
  #withdrawSent(text: string): void {
    const sent = this.#sent(text);

    if (sent !== undefined) {
      this.deps.store.updateMessage(sent.id, { withdrawn: true });
      this.deps.onChange({ type: 'message', message: this.deps.store.message(sent.id)! });
    }
  }

  /**
   * Queued messages taken back into the input box with Up, which Claude never receives: one typed in a terminal leaves the conversation, and one
   * typed from the view is no longer counted as sent. Several taken back at once may come as one text, a line each.
   */
  #takenBack(text: string, at: number): void {
    for (const one of [text, ...(text.includes('\n') ? text.split('\n') : [])]) {
      this.#withdrawSent(one);

      for (const message of this.#typed(one, at)) {
        this.#queued.delete(message.id);
        this.deps.delivery([message.id], { kind: 'unconfirmed', error: t('claude.takenBack.error') });
      }
    }
  }

  /**
   * Claude Code delivers the operator's queued messages in the order they were queued, so a terminal message added before `before` (an `ord`,
   * the order its queue line was read in) that is still waiting when a message queued after it is received never will be: an earlier run exited
   * with it queued, or it went to another agent.
   */
  #withdrawPassed(before: number, except?: string): void {
    for (const message of this.deps.store.provisionalMessages(this.sessionId)) {
      if (message.origin === 'terminal' && message.id !== except && message.ord < before) {
        this.deps.store.updateMessage(message.id, { withdrawn: true });
        this.deps.onChange({ type: 'message', message: this.deps.store.message(message.id)! });
      }
    }
  }

  /**
   * Keeps an operator's prompt line as the one the transcript ends with. When the prompt before it had the same parent and nothing answered it,
   * Claude Code had rewound that one into its input box, where the operator changed or replaced it (M213). A line that does not state its parent
   * says nothing, nor does one read under another launch.
   */
  #prompted(text: string, parent: unknown): void {
    const before = this.#open;
    const launch = this.deps.launch?.() ?? null;

    this.#open = null;
    this.#rewound = false;

    if (this.deps.structured?.() === true || (parent !== null && typeof parent !== 'string')) return;
    if (before !== null && before.parent === parent && before.launch === launch) this.#takeBack(before.messages);
    this.#open = { parent, text, messages: this.#received, launch, ran: false };
  }

  /** The prompt the transcript read so far ends with, which nothing has answered, for `rewound`; null when it ends otherwise. */
  get prompt(): object | null {
    return this.#open;
  }

  /** Whether the transcript ends with a prompt the screen showed rewound, so no turn runs though the last line is the prompt's. */
  get rewoundLast(): boolean {
    return this.#rewound;
  }

  /**
   * Whether the screen shows that Claude Code rewound the prompt the transcript ends with into its input box, as Esc before the reply's first token
   * does without a transcript line or a hook (M213); its messages are then taken back. The screen must have shown the prompt's turn first: Claude
   * Code writes the line before it redraws, so a screen just after Enter still holds the prompt. `prompt` is the one the transcript ended with
   * before the screen was read: one answered since, or a newer one, is not what the screen shows.
   */
  rewound(screen: InputScreen, prompt: object | null): boolean {
    const open = this.#open;

    if (open === null || open !== prompt || open.launch !== (this.deps.launch?.() ?? null)) return false;

    if (screen.turn) {
      open.ran = true;
      return false;
    }

    if (!open.ran || screen.menu || screen.subagent || !holdsPrompt(screen.draft, open.text)) return false;

    this.#open = null;
    this.#rewound = true;
    this.#takeBack(open.messages);
    return true;
  }

  /** Messages Claude Code put back into its input box, which Claude never got: one typed in a terminal leaves the conversation, one from the view is no longer counted as sent. */
  #takeBack(ids: readonly string[]): void {
    for (const message of ids.map((id) => this.deps.store.message(id)).filter((one) => one !== null)) {
      if (message.origin === 'terminal') {
        this.deps.store.updateMessage(message.id, { withdrawn: true });
        this.deps.onChange({ type: 'message', message: this.deps.store.message(message.id)! });
      } else {
        this.deps.delivery([message.id], { kind: 'unconfirmed', error: t('claude.takenBack.error') });
      }
    }
  }

  #entry(entry: TranscriptEntry): void {
    if (entry.kind === 'sent') {
      // The queue line of a message typed from the view: Claude has it and receives it later, where it then takes its place.
      const typed = this.#typed(entry.text, entry.at);

      if (typed.length > 0) {
        for (const message of typed.filter((one) => one.delivery !== 'sent')) {
          // An unconfirmed one queued after all waits last again, as Claude has not received it yet.
          this.deps.delivery([message.id], { kind: 'queued' });
        }

        return;
      }

      // A queue line has no UUID; its session, time and text name it, so a transcript read again from its start never adds it twice.
      const id = `m-q-${createHash('sha256').update(`${this.sessionId}\n${entry.at}\n${entry.text}`).digest('hex').slice(0, 24)}`;
      const stored = this.deps.store.message(id);

      if (stored !== null && stored.sessionId === this.sessionId && stored.text === entry.text) {
        return;
      }

      if (!this.deps.store.addMessage({ id, sessionId: this.sessionId, workItemId: this.workItemId, at: entry.at, origin: 'terminal', text: entry.text, transcriptUuid: null, provisional: true, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null })) {
        return;
      }

      this.deps.onChange({ type: 'message', message: this.deps.store.message(id)! });
      return;
    }

    if (entry.kind === 'message') {
      // A message sent to a structured leg carries its own ID's UUID, so its line confirms it exactly, before any matching by text (§6).
      const exact = entry.uuid === null ? null : this.deps.store.message(`m-${entry.uuid}`);

      if (exact !== null && exact.sessionId === this.sessionId && exact.origin !== 'terminal') {
        this.#withdrawPassed(exact.ord);
        this.#lastMessage = exact.id;
        this.#messageLine(entry.uuid!, exact.id);
        this.deps.delivery([exact.id], { kind: 'transcript', at: entry.at, transcriptUuid: entry.uuid });
        return;
      }

      // A message typed from the view is already in the conversation: the line where Claude received it confirms it and gives it its place.
      const typed = this.#typed(entry.text, entry.at);

      if (typed.length > 0) {
        // Typed from the view, it was added when it was pasted, after the terminal messages queued before it. Messages typed as one share the
        // line, and the replies to it answer the last, as `messageByTranscriptUuid` finds it after a restart.
        this.#withdrawPassed(typed[0]!.ord);
        // Claude Code takes messages in the order they were typed, so a typed message pasted before these that no line has shown never will be.
        this.#unconfirm(
          this.deps.store.typedAwaitingTranscript(this.sessionId).filter((message) => message.pastedAt! < typed[0]!.pastedAt! && !typed.some((one) => one.id === message.id)),
          'a message typed after it reached the transcript first',
        );

        const last = typed.at(-1)!;

        this.#lastMessage = last.id;
        this.#received = typed.map((message) => message.id);

        if (entry.uuid !== null) {
          this.#messageLine(entry.uuid, last.id);
        }

        // Together and in paste order, so each takes its place after the one before it before any is shown.
        this.deps.delivery(
          typed.map((message) => message.id),
          { kind: 'transcript', at: entry.at, transcriptUuid: entry.uuid },
        );

        return;
      }

      // A message sent while Claude was busy moves to where Claude received it.
      const sent = this.#sent(entry.text);
      const id = sent?.id ?? `m-${this.deps.newId()}`;

      // A prompt line comes when nothing is queued, so every message still waiting was passed over; a queued command that matches no queue line
      // cannot say where it was queued, so it passes over nothing.
      if (sent !== undefined || entry.queued !== true) {
        this.#withdrawPassed(sent?.ord ?? Infinity, sent?.id);
      }

      if (sent === undefined) {
        // A read that ends after Delete removed the session stores nothing, so it shows nothing.
        if (!this.deps.store.addMessage({ id, sessionId: this.sessionId, workItemId: this.workItemId, at: entry.at, origin: 'terminal', text: entry.text, transcriptUuid: entry.uuid, provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null })) {
          return;
        }
      } else {
        this.deps.store.updateMessage(id, { at: entry.at, transcriptUuid: entry.uuid, provisional: false });
        this.deps.store.placeLast(id);
      }

      this.#lastMessage = id;
      this.#received = [id];

      if (entry.uuid !== null) {
        this.#messageLine(entry.uuid, id);
      }

      this.deps.onChange({ type: 'message', message: this.deps.store.message(id)! });
      return;
    }

    this.#transcriptUuid = entry.uuid;

    const { text } = stripAside(entry.text);
    // Text in a message that goes on to a tool call is progress, which the view dims.
    const aside = entry.toolUse === true ? { aside: true as const } : {};
    const key = keyOf(text);
    const drawn = drawnKeysOf(text);

    // So a later redraw of it is not published again.
    this.#reader.saw(text);

    // Its screen copy, whole or cut off while still being drawn, if one waits: the raw Markdown replaces the screen's rendered copy. Only copies
    // still waiting count, because each transcript reply is a reply of its own, and a second "Yes." is a second answer.
    const opening = parseReply(entry.text).opening;
    const shown = this.#waiting([key, ...drawn]) ?? this.#waiting([keyOf(opening), ...drawnKeysOf(opening)], this.#reader.adopted);
    const handle = shown === undefined ? undefined : this.#reader.take(shown);
    // The store keeps which reply each API message became, so a server restart between two of its lines still joins them.
    const joined = entry.messageId === null ? null : this.deps.store.replyOfApiMessage(this.sessionId, entry.messageId);

    const streamed = joined === null ? null : this.deps.store.reply(joined.replyId);

    if (joined !== null && entry.messageId !== null && streamed?.source === 'stream') {
      // The first transcript line of a reply its structured stream showed: it replaces the stream copy in place and takes its transcript place,
      // as a transcript copy does a screen copy's.
      const copy = handle === undefined ? null : this.#hold.withdraw(handle);

      if (copy !== null) {
        this.#log.withdraw(copy);
      }

      const blocks = [{ uuid: entry.uuid, text: entry.text }];

      this.#log.publish({ text: entry.text, at: entry.at, via: 'transcript', replaces: joined.replyId, answers: this.#answers ?? this.#lastMessage, transcriptUuid: entry.uuid, apiMessage: { id: entry.messageId, blocks }, ...aside, ...this.#liveAfter(entry.messageId, blocks) });
    } else if (joined !== null && entry.messageId !== null) {
      // Another text block of the same API message joins its reply, which keeps the place, UUID and answer of its first line; a screen copy of
      // this block is not a reply of its own. A block read before, as when a shorter copy of the transcript is read again, is not added twice.
      const copy = handle === undefined ? null : this.#hold.withdraw(handle);

      if (copy !== null) {
        this.#log.withdraw(copy);
      }

      // The reply's text is always its blocks joined, so a block that was recorded before a crash kept its text is written again.
      const read = joined.blocks.some((block) => block.uuid !== null && block.uuid === entry.uuid);
      const blocks = read ? joined.blocks : [...joined.blocks, { uuid: entry.uuid, text: entry.text }];
      const first = this.deps.store.reply(joined.replyId);

      this.#transcriptUuid = null;
      this.#log.publish({
        text: blocks.map((block) => block.text).join('\n\n'),
        at: first?.at ?? entry.at,
        via: 'transcript',
        replaces: joined.replyId,
        answers: first?.answers ?? this.#answers ?? this.#lastMessage,
        transcriptUuid: null,
        move: false,
        apiMessage: { id: entry.messageId, blocks },
        ...aside,
        ...this.#liveAfter(entry.messageId, blocks),
      });
    } else {
      // Stored with the reply's own write, so a stream copy replayed after a stop finds it.
      this.#apiMessage = entry.messageId === null ? undefined : { id: entry.messageId, blocks: [{ uuid: entry.uuid, text: entry.text }] };

      try {
        this.#hold.transcript(handle, entry.text, entry.at, entry.toolUse === true);
      } finally {
        this.#apiMessage = undefined;
      }
    }

    this.#transcriptUuid = null;
  }

  /** The API message of the transcript copy published next, stored with it; undefined for none. */
  #apiMessage: { id: string; blocks: ReplyBlock[] } | undefined;

  /**
   * The stream's text after the blocks the transcript has of an API message, which the transcript copy shows with its own in the same publish, so
   * the reply never shrinks back to those blocks; nothing when the stream shows no more.
   */
  #liveAfter(messageId: string, confirmed: readonly ReplyBlock[]): { live?: string } {
    const live = this.#live.get(messageId);
    const after = live === undefined ? [] : liveBlocks(confirmed, live.blocks);

    if (after.length === 0) {
      this.#live.delete(messageId);
      this.#shown.delete(messageId);
      return {};
    }

    this.#shown.set(messageId, [...confirmed.map((block) => block.text), ...after].join('\n\n'));
    return { live: after.join('\n\n') };
  }
}
