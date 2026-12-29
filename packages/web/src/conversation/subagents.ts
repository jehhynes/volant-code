// A session's harness-native subagents on the page: the lists the session dropdown shows, read from the shown environment each time the dropdown
// opens, and the one subagent the conversation pane shows read-only in its session's place, read again while it may change. The `subagents`
// slice holds both; only this module writes it.
import type { RecordCall } from '@volant/domain/contract/conversation';
import { chapterCalls, chapterCounts, turnChapters } from '@volant/domain/conversation/chapters';
import type { ChapterCount, ChapterEntry, TurnChapters } from '@volant/domain/conversation/chapters';
import type { MessageView, ReplyView, TurnView } from '@volant/shared/routes/conversationRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { SUBAGENT_CONVERSATION, SUBAGENTS } from '@volant/shared/routes/subagentRoutes';
import type { SubagentAnswer, SubagentEntry, SubagentView, SubagentsAnswer } from '@volant/shared/routes/subagentRoutes';
import { t } from '../language/pageTexts.js';
import type { Called } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { keyText } from '../connection/environment.js';
import type { Store } from '../shell/store.js';
import type { SessionSlice } from './sessionSlice.js';
import type { HeldChapter } from './timelineModel.js';

/** How often a shown subagent is read again while it runs, and otherwise while its session has not ended. */
export const RUNNING_READ_MS = 3_000;
export const IDLE_READ_MS = 15_000;

/** A subagent of a session of a work item, on the page key it was chosen on. */
export interface SubagentKey {
  readonly page: string;
  readonly workItemId: number;
  readonly sessionId: string;
  readonly id: string;
}

/** A session's list as the dropdown has it. */
export type SubagentList = { readonly state: 'loading' } | { readonly state: 'ready'; readonly subagents: readonly Readonly<SubagentView>[] } | { readonly state: 'failed'; readonly error: string };

/**
 * The subagent the conversation pane shows: its conversation's entries from index `base` on, as its reads gave them, and the `cursor` its next
 * read names, so it is sent only what it lacks; or why its last read failed.
 */
export interface ShownSubagent {
  readonly key: SubagentKey;
  readonly subagent: Readonly<SubagentView> | null;
  readonly cursor: string | null;
  readonly base: number;
  readonly entries: readonly Readonly<SubagentEntry>[];
  readonly error: string | null;
  /** Whether the read after its session ended came back, after which it is not read again. */
  readonly last: boolean;
}

export interface SubagentsState {
  /** The lists of the work item's sessions on a page key, by session. */
  readonly lists: { readonly page: string | null; readonly workItemId: number | null; readonly bySession: ReadonlyMap<string, SubagentList> };
  /** A subagent of another session, shown once that session's scope comes; `target` is the session the selection asked for, null for the current one. */
  readonly pending: (SubagentKey & { readonly target: string | null }) | null;
  readonly shown: ShownSubagent | null;
}

const NONE: SubagentsState = { lists: { page: null, workItemId: null, bySession: new Map() }, pending: null, shown: null };

type Server = { callRoute<I extends Record<string, unknown>, O>(route: { path: string }, input: I): Promise<Called<O>> };

export interface SubagentPorts {
  readonly store: Store;
  readonly server: Pick<Server, 'callRoute'>;
  readonly signal: AbortSignal;
  now(): number;
  /**
   * Shows the session of the shown work item (`selectCommands.openSession`), null for its current one; `chosen` runs once the operator's draft
   * and comments let the page leave, just before the selection takes the choice, never after Keep or a later choice.
   */
  openSession(workItemId: number, sessionId: string | null, chosen: () => void): void;
  /** Whether the page may leave the shown draft now; else it asks the operator, and runs `go` after Discard (`composer.mayLeave`). */
  mayLeave(go: () => void): boolean;
  /** Leaves what shows in the conversation's place, as a draft of New session in this work item…, as choosing a session does. */
  leave(): void;
  /** The work item and session the page's selection asks for, which a refusal or another choice moves off a pending subagent's session. */
  readonly selection: { target(): { workItemId: number; sessionId: string | null } | null; subscribe(listener: () => void): () => void };
  /** The page's document, for whether it is hidden. */
  readonly document: Pick<Document, 'hidden' | 'addEventListener'>;
}

/**
 * The shown entries after an answer: the answer's from its `from` on, after what the page had before it, or alone after a reset.
 */
export function merged(shown: Pick<ShownSubagent, 'base' | 'entries'>, answer: SubagentAnswer): Pick<ShownSubagent, 'subagent' | 'cursor' | 'base' | 'entries'> {
  const keep = answer.reset ? null : shown.entries.slice(0, Math.max(0, answer.from - shown.base));

  return keep === null || answer.from < shown.base
    ? { subagent: answer.subagent, cursor: answer.cursor, base: answer.from, entries: answer.entries }
    : { subagent: answer.subagent, cursor: answer.cursor, base: shown.base, entries: [...keep, ...answer.entries] };
}

const same = (a: SubagentKey | null, b: SubagentKey | null): boolean => a !== null && b !== null && a.page === b.page && a.workItemId === b.workItemId && a.sessionId === b.sessionId && a.id === b.id;
const failure = (failed: { body: Record<string, unknown> }, fallback: string): string => String(failed.body['error'] ?? fallback);

/** A subagent's conversation as the timeline draws it: its items, and its turns, whose chapters hold their calls. */
export interface SubagentTimeline {
  items: Array<MessageView | ReplyView>;
  chapters: TurnView[];
}

/**
 * A subagent's entries from index `base` of its conversation as the timeline's items and turns, folded as a session's are (`turnChapters`): its
 * task and each later message as a message from its parent, its replies as updates, of which a finished turn's last is its final reply, and its
 * tool calls in the chapters they came in. A note of the `base` earlier entries the page was not sent comes first; a tool call with no item
 * before it is a note, which the calls after it follow. `running`: its work stays in place until a reply that a message follows at once, with
 * which a turn ends. An entry with no time of its own takes `at`, the subagent's start.
 */
export function subagentTimeline(entries: readonly Readonly<SubagentEntry>[], base: number, parent: { harness: string; sessionId: string; name: string }, sessionId: string, at: number, running: boolean): SubagentTimeline {
  const shared = { sessionId, provisional: false, withdrawn: false };
  const reply = (id: string, ord: number, kind: ReplyView['kind'], text: string, time: number): ReplyView => ({ ...shared, type: 'reply', id, ord, at: time, kind, opening: text, answers: null, unread: false, primaryResponse: null });
  const items: Array<MessageView | ReplyView> = base > 0 ? [reply('omitted', -1, 'note', t('conversation.subagent.entriesNotShown.note', { count: base }), entries[0]?.at ?? at)] : [];
  const calls: RecordCall[] = [];

  entries.forEach((entry, index) => {
    const ord = base + index;
    const id = `e${ord}`;
    const time = entry.at ?? at;

    if (entry.role === 'user') {
      items.push({ ...shared, type: 'message', id, ord, at: time, workItemId: null, origin: 'typed', text: `[from parent ${parent.harness} session ${parent.sessionId}]\n${entry.text}`, delivery: 'sent', error: null, fromSession: parent.sessionId, sender: { name: parent.name } }); // not UI text: the line a message from another session starts with
    } else if (entry.role === 'tool') {
      const label = entry.error === undefined ? entry.text : `${entry.text} · ${entry.error}`;
      const after = items.at(-1);

      if (after === undefined) items.push(reply(id, ord, 'note', label, time));
      else calls.push({ after: after.id, at: time, label });
    } else {
      items.push(reply(id, ord, entries[index + 1]?.role === 'user' ? 'reply' : 'aside', entry.text, time));
    }
  });

  const read = items.map((item): ChapterEntry => ({ id: item.id, type: item.type, at: item.at, native: [item.id], withdrawn: false, ...(item.type === 'reply' ? { kind: item.kind, opening: item.opening } : {}) }));
  // No harness's transcript says when the running turn began: with 0, no work is settled by its time.
  const turns = (counts: ReadonlyMap<string, readonly ChapterCount[]>): TurnChapters[] => turnChapters(read, [], counts, running, true, 0);
  const counted = turns(new Map(turns(new Map()).map((turn) => [turn.id, chapterCounts(turn, calls)])));

  return {
    items,
    chapters: counted.map((turn) => {
      const own = chapterCalls(turn, calls);

      return { ...turn, chapters: turn.chapters.map((chapter): HeldChapter => ({ ...chapter, calls: (own.get(chapter.id) ?? []).map((call) => call.label) })) };
    }),
  };
}

/** Adds the `subagents` slice to the store; reads the scope and session shown and the shown environment's connection. */
export function subagents(ports: SubagentPorts, session: Pick<SessionSlice, 'scope' | 'session' | 'subscribe'>, link: Pick<ConnectionSlice, 'capabilities' | 'key' | 'environment'>) {
  const slice = ports.store.own<'subagents', SubagentsState>('subagents', NONE);
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The latest read of the shown subagent; a read that is no longer the latest drops its answer. */
  let reading: number = 0;
  let busy = false;
  let memo: { shown: ShownSubagent; parent: SessionView; value: { session: SessionView } & SubagentTimeline } | null = null;
  const page = (): string => keyText(link.key());
  // The page's own environment served this build, which has them; another names them in its protocol, which its ping gives.
  const capable = (): boolean => link.environment.own || link.capabilities().includes('subagents');
  const stopTimer = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const dropPending = (): void => {
    if (slice.get().pending !== null) slice.set({ ...slice.get(), pending: null });
  };
  /** Whether the page shows the session `key` names, so its subagent may show. */
  const showsSession = (key: SubagentKey): boolean => {
    const scope = session.scope();

    return scope !== null && keyText(link.key()) === key.page && scope.workItemId === key.workItemId && scope.sessionId === key.sessionId;
  };
  const owner = (): SessionView | null => session.session();
  /** A session's name as the dropdown gives it: the current one's as its CLI names it, else its row's. */
  const sessionName = (sessionId: string): string => {
    const entry = session.scope()?.workItem ?? null;

    return entry?.sessionId === sessionId ? (entry.sessionTitle ?? entry.title) : (entry?.sessions?.find((one) => one.sessionId === sessionId)?.title ?? owner()?.title ?? t('conversation.session.its.label'));
  };

  /** Reads the shown subagent once, unless a read is out, then schedules the next read by what it showed. */
  const read = async (): Promise<void> => {
    stopTimer();

    const shown = slice.get().shown;
    const scope = session.scope();

    // A hidden page reads nothing; it reads once shown again (the `visibilitychange` listener below).
    if (busy || ports.signal.aborted || ports.document.hidden || shown === null || scope === null || !showsSession(shown.key)) return;

    const mine = ++reading;
    const ended = owner()?.state === 'ended';

    busy = true;

    let answer: Called<SubagentAnswer>;

    try {
      answer = await ports.server.callRoute<Record<string, unknown>, SubagentAnswer>(SUBAGENT_CONVERSATION, { scopeGen: scope.scopeGen, workItemId: shown.key.workItemId, of: shown.key.sessionId, id: shown.key.id, after: shown.cursor });
    } finally {
      busy = false;
    }

    const now = slice.get().shown;

    if (ports.signal.aborted) return;

    // Another subagent, or none, shows by now: this answer is not the latest, and the one shown, if any, is read now that none is out.
    if (mine !== reading || now === null || !same(now.key, shown.key)) {
      void read();
      return;
    }

    const next: ShownSubagent = 'value' in answer ? { ...now, ...merged(now, answer.value), error: null, last: ended } : { ...now, error: failure(answer.failed, t('conversation.subagent.unread.error')), last: ended };

    slice.set({ ...slice.get(), shown: next });
    schedule();
  };
  /** The next read: soon while it runs, slower while its session lives, once more after the session ended, never while the page is hidden. */
  const schedule = (): void => {
    stopTimer();

    const shown = slice.get().shown;

    if (ports.signal.aborted || shown === null || ports.document.hidden || shown.last || busy) return;

    const ms = owner()?.state === 'ended' ? 0 : shown.subagent?.state === 'running' ? RUNNING_READ_MS : IDLE_READ_MS;

    timer = setTimeout(() => void read(), ms);
  };
  const show = (key: SubagentKey): void => {
    reading++;
    slice.set({ ...slice.get(), pending: null, shown: { key, subagent: subagentOf(key), cursor: null, base: 0, entries: [], error: null, last: false } });
    void read();
  };
  /** What the lists say of a subagent before its first read. */
  const subagentOf = (key: SubagentKey): Readonly<SubagentView> | null => {
    const list = slice.get().lists.bySession.get(key.sessionId);

    return list?.state === 'ready' ? (list.subagents.find((one) => one.id === key.id) ?? null) : null;
  };
  const clear = (): void => {
    stopTimer();
    reading++;
    if (slice.get().shown !== null || slice.get().pending !== null) slice.set({ ...slice.get(), pending: null, shown: null });
  };

  /** The subagent or session the shown subagent ran under, by name; null while none shows. */
  const parentName = (): string | null => {
    const shown = slice.get().shown;
    const parent = shown?.subagent?.parent ?? null;

    if (shown === null) return null;
    if (parent === null) return sessionName(shown.key.sessionId);

    const list = slice.get().lists.bySession.get(shown.key.sessionId);

    return (list?.state === 'ready' ? list.subagents.find((one) => one.id === parent)?.label : undefined) ?? t('conversation.subagent.itsParent.label');
  };

  // The scope the page shows: a pending choice's session shows its subagent; a shown subagent of a session no longer shown goes.
  ports.signal.addEventListener(
    'abort',
    session.subscribe(() => {
      const { pending, shown, lists } = slice.get();
      const scope = session.scope();

      if (lists.workItemId !== null && (scope?.workItemId ?? null) !== lists.workItemId) {
        slice.set({ ...slice.get(), lists: NONE.lists });
      }

      if (pending !== null && showsSession(pending)) {
        show(pending);
        return;
      }

      if (shown !== null && !showsSession(shown.key)) {
        clear();
      } else if (shown !== null && owner()?.state === 'ended' && !shown.last && timer !== null) {
        // The session ended: the read after its end comes now.
        schedule();
      }
    }),
  );
  // A refusal, or any later choice, moves the selection off a pending subagent's session: the choice is dropped.
  ports.signal.addEventListener(
    'abort',
    ports.selection.subscribe(() => {
      const pending = slice.get().pending;
      const target = ports.selection.target();

      if (pending !== null && (target === null || target.workItemId !== pending.workItemId || target.sessionId !== pending.target)) dropPending();
    }),
  );
  // A page shown again reads at once, unless the read after its session ended came back or a read is out.
  ports.document.addEventListener('visibilitychange', () => (ports.document.hidden ? stopTimer() : slice.get().shown?.last === false && void read()), { signal: ports.signal });
  ports.signal.addEventListener('abort', stopTimer);

  return {
    subscribe: slice.subscribe,
    get: slice.get,
    // ---- Selectors ----
    /** Whether the shown environment has subagents to show. */
    capable,
    /** The subagent the conversation pane shows; null while it shows its session. */
    shown: (): ShownSubagent | null => slice.get().shown,
    /** The timeline's session, items and turns while a subagent shows: a read-only view of it, as a child of the session it belongs to. */
    conversation(): ({ session: SessionView } & SubagentTimeline) | null {
      const shown = slice.get().shown;
      const parent = owner();

      if (shown === null || parent === null) return null;
      // The same objects while neither changed, as the timeline draws again only for a changed part.
      if (memo !== null && memo.shown === shown && memo.parent === parent) return memo.value;

      const label = shown.subagent?.label ?? t('conversation.subagent.unnamed.label');
      const view: SessionView = {
        id: `subagent:${shown.key.id}`,
        title: label,
        state: shown.subagent?.state === 'running' ? 'running' : 'idle',
        waitingFor: null,
        launch: null,
        current: false,
        conversation: 'read-only',
        // Its note in the composer's place says it takes no message.
        reason: null,
        ...(parent.harness === undefined ? {} : { harness: parent.harness }),
        interactions: [],
        limit: null,
        background: null,
        earlier: 'read-only',
        modes: parent.modes,
        parent: { id: parent.id, name: parent.title },
      };

      const value = { session: view, ...subagentTimeline(shown.entries, shown.base, { harness: parent.harness ?? 'harness', sessionId: parent.id, name: parentName() ?? parent.title }, view.id, shown.subagent?.startedAt ?? ports.now(), view.state === 'running') };

      memo = { shown, parent, value };
      return value;
    },

    // ---- Commands ----
    /** Reads the lists of the shown work item's sessions; none from an environment without subagents. */
    async readLists(): Promise<void> {
      const scope = session.scope();
      const entry = scope?.workItem ?? null;

      if (!capable() || scope === null || entry === null || scope.workItemId == null) return;

      const workItemId = scope.workItemId;
      const at = page();
      const ids = [entry.sessionId, ...(entry.sessions ?? []).map((one) => one.sessionId)].filter((id): id is string => typeof id === 'string');
      const keep = slice.get().lists.page === at && slice.get().lists.workItemId === workItemId ? slice.get().lists.bySession : new Map<string, SubagentList>();

      slice.set({ ...slice.get(), lists: { page: at, workItemId, bySession: new Map(ids.map((id) => [id, keep.get(id) ?? { state: 'loading' }])) } });

      await Promise.all(
        ids.map(async (id) => {
          const answer = await ports.server.callRoute<Record<string, unknown>, SubagentsAnswer>(SUBAGENTS, { scopeGen: scope.scopeGen, workItemId, of: id });
          const lists = slice.get().lists;

          // The page moved to another work item or environment meanwhile.
          if (lists.page !== at || lists.workItemId !== workItemId) return;

          const list: SubagentList = 'value' in answer ? { state: 'ready', subagents: answer.value.subagents } : { state: 'failed', error: failure(answer.failed, t('conversation.subagents.unread.error')) };

          slice.set({ ...slice.get(), lists: { ...lists, bySession: new Map([...lists.bySession, [id, list]]) } });
        }),
      );
    },
    /**
     * Shows subagent `id` of session `sessionId` of the shown work item, once the shown draft lets the page leave; after showing that session when
     * the page shows another, which the operator's Keep, a refusal or a later choice calls off.
     */
    choose(sessionId: string, id: string): void {
      const scope = session.scope();

      if (scope === null || scope.workItemId == null) return;

      const workItemId = scope.workItemId;
      const key: SubagentKey = { page: page(), workItemId, sessionId, id };

      if (showsSession(key)) {
        if (ports.mayLeave(() => this.choose(sessionId, id))) {
          ports.leave();
          show(key);
        }
        return;
      }

      const target = scope.workItem?.sessionId === sessionId ? null : sessionId;

      ports.openSession(workItemId, target, () => {
        clear();
        slice.set({ ...slice.get(), pending: { ...key, target } });
      });
    },
    /** The page leaves what it shows for another work item, session or draft: the shown subagent and a pending one go. */
    navigated: clear,
    /** Shows what the shown subagent ran under: the subagent above it, or its session. */
    back(): void {
      const shown = slice.get().shown;
      const parent = shown?.subagent?.parent ?? null;

      if (shown !== null && parent !== null) show({ ...shown.key, id: parent });
      else clear();
    },
    /** Shows the subagent's session again in its place. */
    close: clear,
    /** Reads the shown subagent again now, as after a read that failed. */
    retry: (): void => void read(),
  };
}

export type Subagents = ReturnType<typeof subagents>;
