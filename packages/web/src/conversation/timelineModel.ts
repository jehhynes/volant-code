import type { ItemView, ReplyView } from '@volant/shared/routes/conversationRoutes';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { CurrentSpan, ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { questionLines, withdrawals } from '@volant/shared/conversation/questions';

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

  const placedAt = (artifact: ArtifactView): number => Math.max(artifact.updatedAt, artifact.announcedAt ?? 0);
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

/** A run of progress replies the timeline folds into one group: the entries from `start` up to `end`, which it hides until opened. */
export interface UpdateGroup {
  readonly start: number;
  readonly end: number;
  /** The hidden replies' IDs, in order. */
  readonly ids: readonly string[];
  /** Whether the run's newest progress reply stays shown after the group, as the agent's latest message. */
  readonly earlier: boolean;
}

/** A group forms only where it hides at least this many progress replies. */
const GROUP_MIN = 2;

/**
 * The groups of progress replies (operator decision 2026-12-19): each run of consecutive progress replies folds into one group, so a turn's
 * string of updates takes one line. A run is whatever progress replies follow one another in `entries`, wherever it starts: a message, a
 * message from another session, a reply, a note, an artifact, or a progress reply that asks or withdraws a question ends it and is never
 * hidden, except in a child's conversation (`child`), which has no cards. While the run's newest is the agent's latest message, with no reply or progress reply after it, that one stays shown and the group
 * holds the earlier ones; a later reply folds it in. A run that would hide fewer than two forms no group.
 */
export function updateGroups(entries: readonly Entry[], child = false): UpdateGroup[] {
  const asks = (text: string): boolean => !child && (questionLines(text) !== null || withdrawals(text).length > 0);
  const update = (entry: Entry | undefined): entry is Extract<Entry, { type: 'reply' }> => entry?.type === 'reply' && entry.item.kind === 'aside' && !asks(entry.item.opening);
  // The agent's latest message: its last reply or progress reply.
  let latest = entries.length - 1;

  while (latest >= 0 && !(entries[latest]!.type === 'reply' && (entries[latest] as Extract<Entry, { type: 'reply' }>).item.kind !== 'note')) latest--;

  const groups: UpdateGroup[] = [];

  for (let start = 0; start < entries.length; start++) {
    if (!update(entries[start])) {
      continue;
    }

    let after = start;

    while (update(entries[after])) after++;

    const earlier = after - 1 === latest;
    const end = earlier ? after - 1 : after;

    if (end - start >= GROUP_MIN) {
      groups.push({ start, end, ids: entries.slice(start, end).map((entry) => (entry as Extract<Entry, { type: 'reply' }>).item.id), earlier });
    }

    start = after - 1;
  }

  return groups;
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
