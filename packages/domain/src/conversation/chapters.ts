// A session's turns as the page folds them: each display turn's chapters of tool calls, headed by its updates and stage reports, from the
// conversation's items, its stage reports and the counts stored for its finished turns (`chapterCalls`).
import { questionLines, withdrawals } from '@volant/shared/conversation/questions';
import type { ChapterMarker, ChapterView, TurnView } from '@volant/shared/routes/conversationRoutes';
import type { RecordCall } from '../contract/conversation.js';

/** A conversation item as chapters read it: a message or reply in the conversation's order, with the native IDs of its entries in the harness's record. */
export interface ChapterEntry {
  id: string;
  type: 'message' | 'reply';
  at: number;
  native: readonly string[];
  withdrawn: boolean;
  /** A message its harness has not received, or may not have, such as one queued behind the turn, held or sent unconfirmed: it starts no turn. */
  pending?: boolean;
  /** A reply still being written, whose kind may change. */
  provisional?: boolean;
  /** A reply's kind and shown text; absent for a message. */
  kind?: 'reply' | 'aside' | 'note';
  opening?: string;
}

/** A `stage` report of the session (a state with no reply), oldest first. */
export interface StageReport {
  id: string;
  at: number;
  headline: string;
}

/** A chapter's calls as stored once its turn ends: their count and the last one's time. */
export interface ChapterCount {
  id: string;
  count: number;
  lastAt: number;
}

/** A display turn as the server reads it: the page's view, the IDs of its items, and the item each of their native IDs belongs to. */
export interface TurnChapters extends TurnView {
  itemIds: string[];
  native: Map<string, string>;
}

/** The index of the last element of `list` that `test` accepts; -1 with none. */
function lastIndex<T>(list: readonly T[], test: (value: T) => boolean): number {
  for (let at = list.length - 1; at >= 0; at--) {
    if (test(list[at]!)) return at;
  }

  return -1;
}

/** Whether a reply asks or withdraws a question, which only its own row shows. */
function asksQuestion(opening: string): boolean {
  return questionLines(opening) !== null || withdrawals(opening).length > 0;
}

/** Whether a reply shows as a row: not a note, not withdrawn, and with text beyond its state. */
function visibleReply(item: ChapterEntry): boolean {
  return item.type === 'reply' && item.kind !== 'note' && (item.opening ?? '') !== '';
}

/** A marker placed in item order: an update at its item's index, a stage report just after the last item written by its time. */
interface Placed {
  place: number;
  order: number;
  marker: Exclude<ChapterMarker, { kind: 'start' }>;
  at: number;
}

/**
 * Each display turn's chapters, from a session's items in conversation order, its stage reports, the chapter counts stored for each finished
 * turn by turn ID, and whether it is in a turn.
 *
 * - A display turn runs from a message to the next its harness received; a message not received yet (`pending`) joins the turn before it.
 *   Items before the first message kept form one with no message. A finished turn has as its final reply its last visible reply when that asks
 *   no question, else none.
 * - While the session is in a turn (`inTurn`), its work stays in place on the page until settled: written before that turn began (`turnAt`), or
 *   followed by a confirmed full reply that asks nothing, with which a harness ends a turn. The second holds where background work goes on with a
 *   turn, which keeps its `turnAt`. So a message that joins the running turn starts a display turn and finishes none. A turn's last chapters not
 *   settled are `live`; it is finished once its last visible reply is settled. With no `turnAt` kept, every turn but the last is settled.
 * - Each update (a visible aside before the final reply that asks no question) and stage report heads a chapter, with no count while none is
 *   stored; a Start chapter holds the calls before the first marker, shown only with a count. A native ID two items share is the later one's,
 *   so its calls count once.
 * - A child's replies ask no question (`child`), since a child asks its parent, so its question lines never keep a reply out of the fold.
 */
export function turnChapters(items: readonly ChapterEntry[], stages: readonly StageReport[], counts: ReadonlyMap<string, readonly ChapterCount[]>, inTurn: boolean, child = false, turnAt: number | null = null): TurnChapters[] {
  const asks = (opening: string): boolean => !child && asksQuestion(opening);
  const shown = items.filter((item) => !item.withdrawn);
  const owner = new Map(shown.flatMap((item, at) => item.native.map((id) => [id, at] as const)));
  // Turns by item index: each message its harness received starts one.
  const starts = shown.flatMap((item, at) => ((item.type === 'message' && item.pending !== true) || at === 0 ? [at] : []));
  const turnOf = (at: number): number => lastIndex(starts, (start) => start <= at);
  const ended = lastIndex(shown, (item) => visibleReply(item) && item.kind === 'reply' && item.provisional !== true && !asks(item.opening ?? ''));
  const settled = (place: number, at: number): boolean => !inTurn || place <= ended || (turnAt === null ? place < starts.at(-1)! : at < turnAt);
  const stagePlaces = stages.map((stage) => lastIndex(shown, (item) => item.at <= stage.at) + 0.5);

  return starts.map((start, turn) => {
    const end = starts[turn + 1] ?? shown.length;
    const turnItems = shown.slice(start, end);
    const message = turnItems[0]!.type === 'message' ? turnItems[0]! : null;
    const last = lastIndex(turnItems, visibleReply);
    const id = message?.id ?? turnItems[0]!.id;
    const stored = new Map((counts.get(id) ?? []).map((one) => [one.id, one]));
    const startId = `chapter:${id}:start`;
    const first = stored.get(startId);
    // A stage report stored after its turn's final reply, as one an agent made once it replied, is still its turn's.
    const stageMarkers: Placed[] = stages.flatMap((stage, order) => {
      const place = stagePlaces[order]!;

      return place > 0 && turnOf(Math.floor(place)) === turn ? [{ place, order: order + 1, marker: { kind: 'stage' as const, stateId: stage.id, headline: stage.headline }, at: stage.at }] : [];
    });
    // With no reply yet, a message that joins the running turn settles only work from before that turn.
    const work = last === -1 ? (stageMarkers.at(-1) ?? { place: start, at: first?.lastAt ?? turnItems[0]!.at }) : { place: start + last, at: turnItems[last]!.at };
    const finished = !inTurn || ((last !== -1 || turn < starts.length - 1) && settled(work.place, work.at));
    const lastVisible = finished ? turnItems[last] : undefined;
    const final = lastVisible !== undefined && !asks(lastVisible.opening ?? '') ? lastVisible : null;
    const finalAt = final === null ? end : start + turnItems.indexOf(final);
    const updates: Placed[] = turnItems.flatMap((item, offset) =>
      item.type === 'reply' && item.kind === 'aside' && visibleReply(item) && item !== final && !asks(item.opening ?? '') && start + offset < finalAt
        ? [{ place: start + offset, order: 0, marker: { kind: 'update' as const, replyId: item.id }, at: item.at }]
        : [],
    );
    const markers = [...updates, ...stageMarkers].sort((a, b) => a.place - b.place || a.order - b.order);
    const chapters: ChapterView[] = [
      ...(first === undefined ? [] : [{ id: startId, marker: { kind: 'start' as const }, count: first.count, from: turnItems[0]!.at, to: first.lastAt }]),
      ...markers.map(({ marker, at }) => {
        const chapterId = `chapter:${marker.kind === 'update' ? marker.replyId : marker.stateId}`;
        const own = stored.get(chapterId);

        return { id: chapterId, marker, count: own?.count ?? 0, from: at, to: own?.lastAt ?? at };
      }),
    ];
    const open = markers.length - 1 - lastIndex(markers, ({ place, at }) => settled(place, at));
    // With every marker in place, so are the calls before the first.
    const live = finished ? 0 : open === markers.length ? chapters.length : open;
    const from = turnItems[0]!.at;
    const lastWork = Math.max(...updates.map((update) => update.at), ...chapters.filter((chapter) => chapter.count > 0).map((chapter) => chapter.to));
    const to = final?.at ?? (Number.isFinite(lastWork) ? Math.max(from, lastWork) : from);

    return {
      id,
      messageId: message?.id ?? null,
      itemIds: turnItems.map((item) => item.id),
      native: new Map([...owner].flatMap(([nativeId, at]) => (at >= start && at < end ? [[nativeId, shown[at]!.id] as const] : []))),
      // A chapter with calls runs from its marker to the next chapter's, at most to the turn's end; its calls' own times may be their starts.
      chapters: chapters.map((chapter, at) => (chapter.count === 0 ? chapter : { ...chapter, to: Math.max(chapter.from, Math.min(chapters[at + 1]?.from ?? to, to)) })),
      totals: { updates: markers.length, calls: chapters.reduce((sum, chapter) => sum + chapter.count, 0), from, to },
      finished,
      live,
      finalReplyId: final?.id ?? null,
    };
  });
}

/**
 * A turn's calls by chapter ID, from the session's calls in record order: those after an entry the turn holds, each in the chapter of the
 * latest update whose entry it follows or stage report whose own call came before it, else in Start, so a call after the final reply counts in
 * the chapter before it. A stage report's own call heads the turn's next stage report and is not counted.
 */
export function chapterCalls(turn: TurnChapters, calls: readonly RecordCall[]): Map<string, RecordCall[]> {
  const stages = turn.chapters.filter((chapter) => chapter.marker.kind === 'stage');
  const updates = new Map(turn.chapters.flatMap((chapter) => (chapter.marker.kind === 'update' ? [[chapter.marker.replyId, chapter.id] as const] : [])));
  const byChapter = new Map<string, RecordCall[]>();
  let chapter = `chapter:${turn.id}:start`;
  let entry: string | undefined;
  let next = 0;

  for (const call of calls) {
    const item = turn.native.get(call.after);

    if (item === undefined) continue;
    if (item !== entry) chapter = updates.get(item) ?? chapter;
    entry = item;

    if (call.stage === true) {
      chapter = stages[next++]?.id ?? chapter;
    } else {
      const own = byChapter.get(chapter) ?? [];

      own.push(call);
      byChapter.set(chapter, own);
    }
  }

  return byChapter;
}

/** A turn's calls (`chapterCalls`) as each chapter's count and its last call's time. */
export function chapterCounts(turn: TurnChapters, calls: readonly RecordCall[]): ChapterCount[] {
  return [...chapterCalls(turn, calls)].map(([id, own]) => ({ id, count: own.length, lastAt: own.at(-1)!.at }));
}
