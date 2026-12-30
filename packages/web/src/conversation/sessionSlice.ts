// The session slice: what the page shows of the work item it selected, from its stream: the scope, its current
// session, the messages and replies the page holds and whether earlier ones remain, their turns' chapters, the state History pins, the
// session's unread count and its questions. Only this module writes it.
import type { ItemView, StateView, TurnView } from '@volant/shared/routes/conversationRoutes';
import type { QuestionsView } from '@volant/shared/routes/questionRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import type { Store } from '../shell/store.js';

export interface ShownSession {
  /** How many times a `hello` started the conversation from empty, so an answer asked before the last one is told apart. */
  readonly hellos: number;
  /** The selected work item's group, its current session and what it shows; null before the page selected one. */
  readonly scope: ScopeView | null;
  readonly session: SessionView | null;
  readonly items: readonly Readonly<ItemView>[];
  readonly more: boolean;
  /** What the server gave to ask the items before those shown by, in place of the first one's ID; null for none. */
  readonly cursor: string | null;
  /** Why the last read of earlier items failed, until the next one; null for none. */
  readonly earlierFailed: string | null;
  /** The chapters of each turn with an item the page holds, older turns first (`turnChapters`). */
  readonly chapters: readonly TurnView[];
  /** The state History shows at its top. */
  readonly state: StateView | null;
  readonly unread: number;
  /** The session's questions as the server keeps them: the open count, the oldest open card and the card drafts; null before the server sent them. */
  readonly questions: QuestionsView | null;
}

export const NO_SESSION: ShownSession = { hellos: 0, scope: null, session: null, items: [], more: false, cursor: null, earlierFailed: null, chapters: [], state: null, unread: 0, questions: null };

/** In the transcript first, in its line order; then what is not in it yet, in the order first seen. */
function place(item: ItemView): [number, number] {
  return [item.provisional ? 1 : 0, item.ord];
}

function upsert(items: readonly Readonly<ItemView>[], item: ItemView): readonly Readonly<ItemView>[] {
  const rest = items.filter((other) => other.id !== item.id);
  const [group, ord] = place(item);
  const at = rest.findIndex((other) => {
    const [otherGroup, otherOrd] = place(other);

    return otherGroup > group || (otherGroup === group && otherOrd > ord);
  });

  return at === -1 ? [...rest, item] : [...rest.slice(0, at), item, ...rest.slice(at)];
}

/** `turns` with each of `next` in place of the one with its ID, a new one after them. */
function withTurns(turns: readonly TurnView[], next: readonly TurnView[]): readonly TurnView[] {
  const byId = new Map(next.map((turn) => [turn.id, turn]));
  const kept = turns.map((turn) => byId.get(turn.id) ?? turn);
  const known = new Set(turns.map((turn) => turn.id));
  const added = next.filter((turn) => !known.has(turn.id));

  return added.length === 0 && kept.every((turn, at) => turn === turns[at]) ? turns : [...kept, ...added];
}

/**
 * The turns of a `turn-chapters` event that are the page's: those it holds and those that started no earlier than its first item. The server
 * also sends turns it never sent this page, such as ones before the page's first item, which an earlier page brings with their items.
 */
function pageTurns(shown: ShownSession, turns: readonly TurnView[]): readonly TurnView[] {
  const held = new Set(shown.chapters.map((turn) => turn.id));
  const first = shown.items[0];

  return turns.filter((turn) => held.has(turn.id) || first === undefined || turn.totals.from >= first.at || shown.items.some((item) => item.id === turn.id));
}

const notSent = (item: ItemView): boolean => item.type === 'message' && item.delivery === 'not-sent';

/**
 * The server's new questions, with the cards and answers it sent before for items the page still shows but retention has since deleted on the
 * server, so a reply on the page keeps its card and an answer its link to it.
 */
function withShown(shown: ShownSession, next: QuestionsView): QuestionsView {
  const before = shown.questions?.sessionId === next.sessionId ? shown.questions : null;
  const held = new Set(shown.items.flatMap((item) => (item.withdrawn ? [] : [item.id])));
  const sent = new Set(next.cards.map((card) => card.key));
  const cards = (before?.cards ?? []).filter((card) => held.has(card.replyId) && !sent.has(card.key));
  const answers = Object.entries(before?.answers ?? {}).filter(([messageId]) => held.has(messageId) && next.answers[messageId] === undefined);

  return cards.length === 0 && answers.length === 0 ? next : { ...next, cards: [...cards, ...next.cards], answers: { ...Object.fromEntries(answers), ...next.answers } };
}

/** The session shown after one event of the stream; `hello` starts the conversation from empty. */
function applied(shown: ShownSession, event: PageEvent): ShownSession {
  switch (event.type) {
    case 'hello':
      return {
        hellos: shown.hellos + 1,
        scope: event.scope ?? null,
        session: event.sessions?.find((one) => one.current) ?? null,
        items: (event.items ?? []).filter((item) => !notSent(item)),
        more: event.more === true,
        cursor: null,
        earlierFailed: null,
        chapters: event.chapters ?? [],
        state: event.state ?? null,
        unread: event.unread ?? 0,
        questions: event.questions ?? null,
      };
    case 'scope':
      return { ...shown, scope: event.scope ?? null };
    case 'work-item':
      return shown.scope === null ? shown : { ...shown, scope: { ...shown.scope, workItem: event.workItem } };
    case 'session':
      return event.session.id === shown.scope?.sessionId ? { ...shown, session: event.session } : shown;
    case 'message':
      return { ...shown, items: notSent(event.message) ? shown.items.filter((item) => item.id !== event.message.id) : upsert(shown.items, event.message) };
    case 'reply':
      return { ...shown, items: upsert(shown.items, event.reply) };
    case 'turn-chapters':
      // Another session's, as one sent before the page moved on, changes nothing.
      return event.sessionId === shown.scope?.sessionId ? { ...shown, chapters: withTurns(shown.chapters, pageTurns(shown, event.turns)) } : shown;
    case 'state':
      // The server sends each window the state of its own scope, and a new scope with a new `hello`.
      return { ...shown, state: event.state };
    case 'unread': {
      const entry = shown.scope?.workItem ?? null;
      const scope = shown.scope === null || entry?.workItemId !== event.workItemId ? shown.scope : { ...shown.scope, workItem: { ...entry, unread: event.count } };

      // The count is the current session's, so it does not change the shown count of an earlier session.
      return { ...shown, scope, unread: event.workItemId === shown.scope?.workItemId && shown.scope?.earlier !== true ? event.count : shown.unread };
    }
    case 'questions':
      return event.questions.sessionId === shown.scope?.sessionId ? { ...shown, questions: withShown(shown, event.questions) } : shown;
    default:
      return shown;
  }
}

/** Adds the session slice to the store and gives its selectors and the page's writes from its stream. */
export function sessionSlice(store: Store) {
  const slice = store.own<'session', ShownSession>('session', NO_SESSION);

  return {
    // ---- Selectors ----
    /** The whole slice, for the page's state the features that read it whole still take. */
    get: slice.get,
    /** Runs `listener` after each change of the session shown, as a `state` event's, with the value before it. */
    subscribe: slice.subscribe,
    scope: (): ScopeView | null => slice.get().scope,
    session: (): SessionView | null => slice.get().session,
    items: (): readonly Readonly<ItemView>[] => slice.get().items,
    state: (): StateView | null => slice.get().state,

    // ---- Writes ----
    /** Takes one event of the stream. */
    apply: (event: PageEvent): void => slice.set(applied(slice.get(), event)),
    /** Shows nothing, as the page leaves one environment's work item for another's, until that environment's `scope` and `hello` come. */
    clear: (): void => slice.set(NO_SESSION),
    /**
     * Takes the older items a `history` page brought, before those shown, whether more remain, and the turns of its chapters the page does not
     * hold: the stream keeps those it holds current, and a history page read before a turn ended must not undo its end.
     */
    earlier: (items: readonly Readonly<ItemView>[], more: boolean, chapters: readonly TurnView[] = [], cursor: string | null = null): void => {
      const shown = slice.get();
      const known = new Set(shown.items.map((item) => item.id));
      const held = new Set(shown.chapters.map((turn) => turn.id));

      slice.set({ ...shown, items: [...items.filter((item) => !known.has(item.id) && !notSent(item)), ...shown.items], more, cursor, earlierFailed: null, chapters: [...chapters.filter((turn) => !held.has(turn.id)), ...shown.chapters] });
    },
    /** Takes why a read of earlier items failed, which shows beside Show earlier messages. */
    earlierFailed: (error: string): void => slice.set({ ...slice.get(), earlierFailed: error }),
  };
}

export type SessionSlice = ReturnType<typeof sessionSlice>;
