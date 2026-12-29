import { t } from '../language/pageTexts.js';
import { parseActivity, parseSender } from '@volant/domain/conversation/sender';
import type { ChapterView, ItemView, MessageView, ReplyView, TurnView } from '@volant/shared/routes/conversationRoutes';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { CurrentSpan, ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';

/**
 * When the shown session was its work item's session, which bounds the artifacts its timeline shows; null, for no bound, when the page shows no
 * work item's session or the server sends no spans.
 */
export function shownSpans(state: { readonly scope: ScopeView | null }): readonly CurrentSpan[] | null {
  const scope = state.scope;
  const entry = scope?.workItem ?? null;

  if (entry === null || scope?.sessionId == null) {
    return null;
  }

  const spans = scope.earlier === true ? entry.sessions?.find((one) => one.sessionId === scope.sessionId)?.spans : entry.sessionId === scope.sessionId ? entry.sessionSpans : undefined;

  return spans ?? null;
}

/** Where an artifact shows: the later of its last write and its latest announcement. */
const placedAt = (artifact: ArtifactView): number => Math.max(artifact.updatedAt, artifact.announcedAt ?? 0);

/** A row of the timeline: a message, a reply, or an artifact where it was last written. */
export type Entry = { type: 'message'; item: Extract<ItemView, { type: 'message' }> } | { type: 'reply'; item: ReplyView } | { type: 'artifact'; artifact: ArtifactView };

/**
 * The timeline: withdrawn items and replies or progress replies with no text (only a state or an artifact) left out, and each artifact written or
 * announced since the oldest item loaded, and within `spans`, after the last item from no later than the later of its write and its
 * announcement, so a file written last week and announced today shows today. A session's spans are when it was its work item's session
 * (`shownSpans`), so an artifact shows only in the timeline of the session current then.
 */
export function timeline(items: readonly ItemView[], artifacts: readonly ArtifactView[], spans: readonly CurrentSpan[] | null = null): Entry[] {
  const within = (at: number): boolean => spans === null || spans.some((span) => at >= span.from && at < (span.to ?? Infinity));
  const entries: Entry[] = [];

  for (const item of items) {
    if (!item.withdrawn && !(item.type === 'reply' && item.kind !== 'note' && item.opening.trim() === '')) {
      entries.push(item.type === 'message' ? { type: 'message', item } : { type: 'reply', item });
    }
  }

  const atOf = (entry: Entry): number => (entry.type === 'artifact' ? placedAt(entry.artifact) : entry.item.at);
  // Taken before empty replies are left out, so an artifact that an empty first reply announced still shows.
  const first = items.find((item) => !item.withdrawn);
  const oldest = first === undefined ? null : first.at;

  if (oldest !== null) {
    for (const artifact of [...artifacts].filter((one) => placedAt(one) >= oldest && within(placedAt(one))).sort((a, b) => placedAt(a) - placedAt(b))) {
      let at = entries.length;

      while (at > 0 && atOf(entries[at - 1]!) > placedAt(artifact)) {
        at--;
      }

      entries.splice(at, 0, { type: 'artifact', artifact });
    }
  }

  return entries;
}

/**
 * Whether a message is another session's, drawn as one line: its first line names a sender, and one from a paired environment's session or from
 * Volant Code also has that sender stored, so an operator's message that starts with such a line stays the operator's.
 */
export function fromSession(item: MessageView): boolean {
  const parsed = parseSender(item.text);

  return parsed !== null && (item.sender !== undefined || (parsed.sender.kind !== 'volant' && !(parsed.sender.kind === 'other' && parsed.sender.machine !== undefined)));
}

/**
 * Whether an entry is work between agents that a finished turn folds with its tool calls (operator decision 2026-12-22): a delivered message from
 * another session, or a note that the session started, messaged or stopped one. A parent's message, which is a child's task, a child's failure,
 * what Volant Code says and a message not yet delivered stay in view.
 */
export function foldsAway(entry: Entry): boolean {
  if (entry.type === 'artifact') return false;
  if (entry.type === 'reply') return entry.item.kind === 'note' && parseActivity(entry.item.opening) !== null;
  if (!fromSession(entry.item) || entry.item.provisional || (entry.item.delivery !== null && entry.item.delivery !== 'sent')) return false;

  const { sender } = parseSender(entry.item.text)!;

  return sender.kind === 'other' || (sender.kind === 'child' && sender.outcome !== 'failed');
}

/** Each final reply written as an aside, drawn as a reply; kept by item so a redraw passes the same one. */
const promoted = new WeakMap<ReplyView, ReplyView>();

/**
 * `entries` with each turn's final reply at full weight, also one the session wrote as an aside, such as its last text before only reporting
 * calls, so it draws as a reply and counts as the newest.
 */
export function withFinalReplies(entries: readonly Entry[], turns: readonly TurnView[]): Entry[] {
  const finals = new Set(turns.flatMap((turn) => (turn.finalReplyId === null ? [] : [turn.finalReplyId])));

  return entries.map((entry) => {
    if (entry.type !== 'reply' || entry.item.kind !== 'aside' || !finals.has(entry.item.id)) return entry;
    const item = promoted.get(entry.item) ?? { ...entry.item, kind: 'reply' as const };

    promoted.set(entry.item, item);
    return { type: 'reply', item };
  });
}

/** A chapter with its calls' labels, oldest first, where the page holds them, as a subagent's: its list reads nothing from the server. */
export interface HeldChapter extends ChapterView {
  readonly calls: readonly string[];
}

/**
 * A turn's fold (operator decisions 2026-12-20 and 2026-12-22): its chapters but those that stay in place while the session's turn runs (`live`);
 * `updates` holds the replies of its updates that the page holds, by ID, and `activity` a finished turn's work between agents (`foldsAway`), by
 * the chapter it came in. `headed`: its message shows above it, not in it.
 */
export interface TurnFold {
  readonly turn: TurnView;
  readonly chapters: ChapterView[];
  readonly updates: Map<string, ReplyView>;
  readonly activity: Map<string, Entry[]>;
  readonly headed: boolean;
}

/** Whether a fold's only chapter is Start, so its line is that chapter's calls line. */
export const callsOnly = (fold: TurnFold): boolean => fold.chapters.length === 1 && fold.chapters[0]!.marker.kind === 'start';

/** A row of the timeline as drawn: an entry, a stage report or a chapter's tool calls in place while its turn runs, or a turn's fold, which holds its turn's updates. */
export type Row = { type: 'entry'; entry: Entry } | { type: 'stage'; chapter: ChapterView } | { type: 'calls'; chapter: ChapterView } | { type: 'turn'; fold: TurnFold };

/** Where a turn's chapters that stay in place begin; an older server names none, so all of a running turn's do. */
const liveFrom = (turn: TurnView): number => turn.chapters.length - (turn.live ?? (turn.finished ? 0 : turn.chapters.length));

/**
 * The timeline's rows with each turn folded (`turnChapters`): a turn's fold right after its message, or, for a turn whose message is on an
 * earlier page, before its first entry here; the updates in a fold leave the rows, as does a finished turn's work between agents (`foldsAway`),
 * the message that started it included. Its other rows, such as its final reply, questions, notes and
 * artifacts, and what stays in place while it runs follow the fold in their order, a stage report before the first entry later than it, and a
 * chapter's tool calls right after its update or stage report, or after the turn's message; of a turn begun on an earlier page, only those from
 * its first entry here on. A turn with no message has its Start calls in place after its first entry. A turn the server sent no chapters
 * for folds nothing, and a message it sent no turn for, as one just sent or unconfirmed, stays in the turn before it.
 */
export function turnRows(entries: readonly Entry[], turns: readonly TurnView[]): Row[] {
  const messages = new Set(entries.flatMap((entry) => (entry.type === 'message' ? [entry.item.id] : [])));
  const byMessage = new Map(turns.flatMap((turn) => (turn.messageId === null ? [] : [[turn.messageId, turn] as const])));
  const atOf = (entry: Entry): number => (entry.type === 'artifact' ? placedAt(entry.artifact) : entry.item.at);
  // The turn of the entries before the first message here that starts one: the turn that names one of them, else the latest to start by the first
  // of them whose message is not here, so a turn older than the page never takes their place.
  const firstMessage = entries.findIndex((entry) => entry.type === 'message' && byMessage.has(entry.item.id));
  const before = firstMessage === -1 ? entries : entries.slice(0, firstMessage);
  const claims = (turn: TurnView, id: string): boolean => turn.finalReplyId === id || turn.chapters.some((chapter) => chapter.marker.kind === 'update' && chapter.marker.replyId === id);
  const named = before.flatMap((entry) => (entry.type === 'reply' ? turns.filter((turn) => claims(turn, entry.item.id)) : []))[0];
  const firstAt = before[0] === undefined ? null : atOf(before[0]);
  const started = (turn: TurnView): boolean => (turn.messageId === null || !messages.has(turn.messageId)) && firstAt !== null && turn.totals.from <= firstAt;
  const leading = named ?? turns.filter(started).reduce<TurnView | null>((latest, turn) => (latest === null || turn.totals.from >= latest.totals.from ? turn : latest), null);
  const rows: Row[] = [];
  // The fold of the turn the walk is in, the chapter the walk is in (-1 before the first), the updates it hides, and its stage reports still to
  // draw in place.
  let shown: { fold: TurnFold | null; chapter: number; hidden: Set<string>; stages: ChapterView[]; live: ChapterView[] } = { fold: null, chapter: -1, hidden: new Set(), stages: [], live: [] };
  const calls = (chapter: ChapterView | undefined): void => {
    if (chapter !== undefined && chapter.count > 0) rows.push({ type: 'calls', chapter });
  };
  const enter = (turn: TurnView, headed: boolean): void => {
    const chapters = turn.chapters.slice(0, liveFrom(turn));
    const live = turn.chapters.slice(liveFrom(turn));
    const fold: TurnFold = { turn, chapters, updates: new Map(), activity: new Map(), headed };

    rows.push({ type: 'turn', fold });
    shown = {
      fold,
      chapter: chapters[0]?.marker.kind === 'start' ? 0 : -1,
      hidden: new Set(chapters.flatMap((chapter) => (chapter.marker.kind === 'update' ? [chapter.marker.replyId] : []))),
      stages: live.filter((chapter) => chapter.marker.kind === 'stage'),
      live,
    };
  };
  const stagesBefore = (at: number): void => {
    while (shown.stages[0] !== undefined && shown.stages[0].from <= at) {
      const chapter = shown.stages.shift()!;

      rows.push({ type: 'stage', chapter });
      calls(chapter);
    }
  };
  /** Puts work between agents in the chapter it came in: the walk's, past the stage reports made by then, or a Start chapter with no calls. */
  const keep = (fold: TurnFold, entry: Entry): void => {
    for (let next = fold.chapters[shown.chapter + 1]; next?.marker.kind === 'stage' && next.from <= atOf(entry); next = fold.chapters[shown.chapter + 1]) shown.chapter++;

    if (shown.chapter === -1) {
      const { id, totals } = fold.turn;

      fold.chapters.unshift({ id: `chapter:${id}:start`, marker: { kind: 'start' }, count: 0, from: totals.from, to: totals.from });
      shown.chapter = 0;
    }

    const { id } = fold.chapters[shown.chapter]!;

    fold.activity.set(id, [...(fold.activity.get(id) ?? []), entry]);
  };

  if (leading !== null && firstAt !== null) {
    enter(leading, true);
    shown.stages = shown.stages.filter((chapter) => chapter.from >= firstAt);
    shown.chapter = Math.max(shown.chapter, shown.fold!.chapters.reduce((last, chapter, at) => (chapter.from <= firstAt ? at : last), -1));
  }

  for (const entry of entries) {
    const own = entry.type === 'message' ? byMessage.get(entry.item.id) : undefined;
    const folds = foldsAway(entry);

    // A message that starts a turn comes after all of the turn before it.
    stagesBefore(own !== undefined ? Infinity : atOf(entry));

    if (own !== undefined) {
      const headed = !(folds && own.finished);

      // A message with no turn of its own, such as an unconfirmed one, is part of the turn it was sent in, as the server counts it.
      if (headed) rows.push({ type: 'entry', entry });
      enter(own, headed);
      calls(shown.live.find((chapter) => chapter.marker.kind === 'start'));
      if (headed) continue;
    }

    if (entry.type === 'reply' && shown.hidden.has(entry.item.id)) {
      shown.fold!.updates.set(entry.item.id, entry.item);
      shown.chapter = shown.fold!.chapters.findIndex((chapter) => chapter.marker.kind === 'update' && chapter.marker.replyId === entry.item.id);
    } else if (folds && shown.fold?.turn.finished === true) {
      keep(shown.fold, entry);
    } else {
      rows.push({ type: 'entry', entry });
      if (entry.type === 'reply' && shown.fold?.turn.messageId === null && shown.fold.turn.id === entry.item.id) calls(shown.live.find((chapter) => chapter.marker.kind === 'start'));
      if (entry.type === 'reply') calls(shown.live.find((chapter) => chapter.marker.kind === 'update' && chapter.marker.replyId === entry.item.id));
    }
  }

  stagesBefore(Infinity);
  return rows.filter((row) => row.type !== 'turn' || row.fold.chapters.length > 0);
}

/** How long a turn or chapter worked: "45s", "12m", "1h 5m". */
export function workedFor(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.round(seconds / 60);

  return seconds < 60 ? t('conversation.duration.seconds.label', { seconds }) : minutes < 60 ? t('conversation.duration.minutes.label', { minutes }) : t('conversation.duration.hours.label', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/**
 * Whether the session is in a turn: starting, or running other than with only background tasks left. The turn row shows all through it, also
 * after a reply mid-turn and in a turn a task notification started, which answers no message.
 */
export function inTurn(session: SessionView | null): boolean {
  return session?.state === 'starting' || (session?.state === 'running' && session.background === null);
}

/** Whether the session is in a turn and no reply answers the operator's latest message or a later one, so the turn row shows even before a hook says the turn started. */
export function awaitingReply(items: readonly ItemView[], session: SessionView | null): boolean {
  if (session === null || (session.state !== 'starting' && session.state !== 'running' && session.state !== 'waiting')) {
    return false;
  }

  const lastIndex = <T,>(list: readonly T[], test: (one: T) => boolean): number => list.reduce((found, one, index) => (test(one) ? index : found), -1);
  // An unconfirmed message may never have reached the session, so it waits for no reply.
  const latest = lastIndex(items, (item) => item.type === 'message' && !item.withdrawn && item.delivery !== 'unconfirmed');
  const at = new Map(items.map((item, index) => [item.id, index]));
  const replied = items.some((item, index) => item.type === 'reply' && item.kind === 'reply' && !item.withdrawn && (item.answers === null ? index > latest : (at.get(item.answers) ?? -1) >= latest));

  return latest !== -1 && !replied;
}
