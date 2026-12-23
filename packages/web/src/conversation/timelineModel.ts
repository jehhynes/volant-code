import type { ChapterView, ItemView, ReplyView, TurnView } from '@volant/shared/routes/conversationRoutes';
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

/**
 * A turn's fold (operator decisions 2026-12-20 and 2026-12-22): its chapters but those that stay in place while the session's turn runs (`live`);
 * `calls` when its only chapter is Start, so its line is that chapter's calls line. `updates` holds the replies of its updates that the page
 * holds, by ID.
 */
export interface TurnFold {
  readonly turn: TurnView;
  readonly kind: 'chapters' | 'calls';
  readonly chapters: readonly ChapterView[];
  readonly updates: Map<string, ReplyView>;
}

/** A row of the timeline as drawn: an entry, a stage report in place while its turn runs, or a turn's fold, which holds its turn's updates. */
export type Row = { type: 'entry'; entry: Entry } | { type: 'stage'; chapter: ChapterView } | { type: 'turn'; fold: TurnFold };

/** Where a turn's chapters that stay in place begin; an older server names none, so all of a running turn's do. */
const liveFrom = (turn: TurnView): number => turn.chapters.length - (turn.live ?? (turn.finished ? 0 : turn.chapters.length));

/** A turn's fold, or null for a turn with nothing to fold. */
function foldOf(turn: TurnView): TurnFold | null {
  const chapters = turn.chapters.slice(0, liveFrom(turn));

  return chapters.length === 0 ? null : { turn, kind: chapters.length === 1 && chapters[0]!.marker.kind === 'start' ? 'calls' : 'chapters', chapters, updates: new Map() };
}

/**
 * The timeline's rows with each turn folded (`turnChapters`): a turn's fold right after its message, or, for a turn whose message is on an
 * earlier page, before its first entry here; the updates in a fold leave the rows. Its other rows, such as its final reply, questions, notes and
 * artifacts, and what stays in place while it runs follow the fold in their order, a stage report before the first entry later than it; of a turn
 * begun on an earlier page, only the stage reports from its first entry here on. A turn the server sent no chapters
 * for folds nothing, and a message it sent no turn for, as one just sent or unconfirmed, stays in the turn before it.
 */
export function turnRows(entries: readonly Entry[], turns: readonly TurnView[]): Row[] {
  const messages = new Set(entries.flatMap((entry) => (entry.type === 'message' ? [entry.item.id] : [])));
  const byMessage = new Map(turns.flatMap((turn) => (turn.messageId === null ? [] : [[turn.messageId, turn] as const])));
  // The turn of the entries before the first message here: the one that names one of them, else the latest to start by the first of them
  // whose message is not here, so a turn older than the page never takes their place.
  const firstMessage = entries.findIndex((entry) => entry.type === 'message');
  const before = firstMessage === -1 ? entries : entries.slice(0, firstMessage);
  const claims = (turn: TurnView, id: string): boolean => turn.finalReplyId === id || turn.chapters.some((chapter) => chapter.marker.kind === 'update' && chapter.marker.replyId === id);
  const named = before.flatMap((entry) => (entry.type === 'reply' ? turns.filter((turn) => claims(turn, entry.item.id)) : []))[0];
  const firstAt = before[0] === undefined ? null : before[0].type === 'artifact' ? placedAt(before[0].artifact) : before[0].item.at;
  const started = (turn: TurnView): boolean => (turn.messageId === null || !messages.has(turn.messageId)) && firstAt !== null && turn.totals.from <= firstAt;
  const leading = named ?? turns.filter(started).reduce<TurnView | null>((latest, turn) => (latest === null || turn.totals.from >= latest.totals.from ? turn : latest), null);
  const rows: Row[] = [];
  // The fold of the turn the walk is in, the updates it hides, whether it still has to be placed, and its stage reports still to draw in place.
  let shown: { fold: TurnFold | null; hidden: Set<string>; placed: boolean; stages: ChapterView[] } = { fold: null, hidden: new Set(), placed: true, stages: [] };
  const enter = (turn: TurnView | null): typeof shown => {
    const fold = turn === null ? null : foldOf(turn);

    return { fold, hidden: new Set((fold?.chapters ?? []).flatMap((chapter) => (chapter.marker.kind === 'update' ? [chapter.marker.replyId] : []))), placed: fold === null, stages: turn === null ? [] : turn.chapters.slice(liveFrom(turn)).filter((chapter) => chapter.marker.kind === 'stage') };
  };
  const stagesBefore = (at: number): void => {
    while (shown.stages[0] !== undefined && shown.stages[0].from <= at) rows.push({ type: 'stage', chapter: shown.stages.shift()! });
  };
  const place = (): void => {
    if (!shown.placed && shown.fold !== null) {
      rows.push({ type: 'turn', fold: shown.fold });
      shown.placed = true;
    }
  };

  shown = enter(leading);
  shown.stages = shown.stages.filter((chapter) => firstAt === null || chapter.from >= firstAt);

  for (const entry of entries) {
    const own = entry.type === 'message' ? byMessage.get(entry.item.id) : undefined;

    // A message that starts a turn comes after all of the turn before it.
    stagesBefore(own !== undefined ? Infinity : entry.type === 'artifact' ? placedAt(entry.artifact) : entry.item.at);

    if (entry.type === 'message') {
      rows.push({ type: 'entry', entry });
      // A message with no turn of its own, such as an unconfirmed one, is part of the turn it was sent in, as the server counts it.
      if (own !== undefined) shown = enter(own);
    }

    place();

    if (entry.type === 'reply' && shown.hidden.has(entry.item.id)) {
      shown.fold?.updates.set(entry.item.id, entry.item);
    } else if (entry.type !== 'message') {
      rows.push({ type: 'entry', entry });
    }
  }

  stagesBefore(Infinity);
  return rows;
}

/** How long a turn or chapter worked: "45s", "12m", "1h 5m". */
export function workedFor(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.round(seconds / 60);

  return seconds < 60 ? `${seconds}s` : minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** "1 tool call", "12 tool calls". */
export function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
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
