// What the Agent tab's timeline draws (timeline.tsx), read from the slices of its owners, and the folds of its replies the operator opened, held in
// the `folds` slice, which only this module writes.
import type { VNode } from 'preact';
import type { Documents } from '../documents/documents.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { ListSlice } from '../list/listSlice.js';
import type { WebSettingsSlice } from '../settings/webSettings.js';
import { copyText } from '../shell/clipboard.js';
import type { Store } from '../shell/store.js';
import type { ComposerFeature } from './composerFeature.js';
import type { CardDraft } from './cardDraft.js';
import { withSent, withSentAnswers } from './sentMessage.js';
import type { SentMessage } from './sentMessage.js';
import type { CardDictation } from './cardDictation.js';
import type { CardLinks } from './cardLinks.js';
import type { EarlierItems } from './earlierItems.js';
import type { Interactions } from './interactions.js';
import type { CardActions } from './questionCard.js';
import type { SessionSlice } from './sessionSlice.js';
import { askerOf, renderTimeline } from './timeline.js';
import type { ReplyPlace } from '../files/localLinks.js';
import { keyText, selectedKey } from '../connection/environment.js';
import type { TimelineActions, TimelineData } from './timeline.js';

/** What the timeline is given from outside the page's state. */
export interface TimelinePorts {
  readonly store: Store;
  /** Ends its listener with the page. */
  readonly signal: AbortSignal;
  /** The time the timeline's relative times count from. */
  now(): number;
  /** The conversation's scrolling pane host, which the timeline is drawn in. */
  readonly panel: HTMLElement;
}

/**
 * The owners the timeline reads: the session shown, the connection, the web settings, the list's header (who asks in a terminal), the
 * interactions, the composer's New session in this work item… draft, the documents' artifacts and the cards' mic; its controls act through
 * the interactions, the card links, the earlier items' reader, the composer, the documents and the cards' mic.
 */
export interface TimelineOwners {
  readonly session: Pick<SessionSlice, 'get'>;
  readonly connection: Pick<ConnectionSlice, 'connected' | 'key'>;
  readonly settings: Pick<WebSettingsSlice, 'get'>;
  readonly list: Pick<ListSlice, 'shownHeader'>;
  readonly asked: Pick<Interactions, 'get' | 'owner' | 'shown' | 'cards' | 'pressPromptKey' | 'requestValue' | 'answerRequest' | 'answerPermission'>;
  /** The session's Console tab: whether it shows, and choosing it. */
  readonly console: { shows(): boolean; open(): void };
  readonly composer: Pick<ComposerFeature, 'giveBack' | 'keyOf' | 'pending'> & { readonly drafts: Pick<ComposerFeature['drafts'], 'drafting'>; readonly start?: Pick<ComposerFeature['start'], 'summary'> };
  readonly cards: Pick<CardLinks, 'goto' | 'gotoMessage'>;
  readonly earlier: Pick<EarlierItems, 'read'>;
  readonly documents: Pick<Documents, 'openArtifact' | 'artifacts'>;
  readonly dictation: Pick<CardDictation, 'view' | 'start' | 'stop'>;
}

/** Adds the `folds` slice to the store and draws the timeline in the conversation's pane, which the page's draw gives it. */
export function timelineView(
  { store, signal, now, panel }: TimelinePorts,
  { session, connection, settings, list, asked, console: consoleTab, composer, cards, earlier, documents, dictation }: TimelineOwners,
) {
  const folds = store.own<'folds', ReadonlySet<string>>('folds', new Set());
  /** While a fold the page already shows open or closed is written: it asks for no draw. */
  let quiet = false;
  const setFold = (names: readonly string[], open: boolean, silent = false): void => {
    const next = new Set(folds.get());

    for (const name of names) {
      if (open) {
        next.add(name);
      } else {
        next.delete(name);
      }
    }

    quiet = silent;

    try {
      folds.set(next);
    } finally {
      quiet = false;
    }
  };

  // A fold opened or closed in the conversation, which the details element already shows.
  panel.addEventListener(
    'toggle',
    (event) => {
      const fold = event.target as HTMLDetailsElement;
      const name = fold.dataset?.['fold'];

      if (name !== undefined && folds.get().has(name) !== fold.open) {
        setFold([name], fold.open, true);
      }
    },
    { capture: true, signal },
  );

  /** Opens or folds a reply; the reply takes the focus its control had, rather than leaving it to the page. */
  const foldReply = (id: string, open: boolean): void => {
    setFold([`more:${id}`], open);
    [...panel.querySelectorAll<HTMLElement>('li.reply')].find((reply) => reply.dataset['id'] === id)?.focus();
  };
  const openReply = (id: string): void => foldReply(id, true);
  const closeReply = (id: string): void => foldReply(id, false);
  /** The question cards' controls, with links to another card or to the message that answered one. */
  const cardActions: CardActions = {
    ...asked.cards,
    dictate: (key, slug) => dictation.start(key, slug),
    stopDictation: (key, slug) => dictation.stop(key, slug),
    gotoCard: (key) => cards.goto(key),
    gotoMessage: (id) => cards.gotoMessage(id),
  };
  const timelineActions: TimelineActions = {
    // Back in the composer to read and send again; never sent from here, since the session may have it.
    resend: (message) => composer.giveBack(message.workItemId === null ? null : composer.keyOf(message.workItemId), message.text, 'Check the terminal first: the session may already have this message.', message.origin === 'voice'),
    copyReply: (reply) => copyText(reply.opening),
    openReply,
    closeReply,
    earlier: () => void earlier.read(),
    promptKey: (key) => asked.pressPromptKey(key),
    requestValue: (field, value, redraw) => asked.requestValue(field, value, redraw),
    answerRequest: (requestId, decision) => asked.answerRequest(requestId, decision),
    answerPermission: (requestId, decision) => asked.answerPermission(requestId, decision),
    get openConsole() {
      return consoleTab.shows() ? () => consoleTab.open() : null;
    },
    openArtifact: (path) => documents.openArtifact(path),
  };
  let place: ReplyPlace | null = null;
  /**
   * Where the replies' pictures are read: the page key the work item is selected on (`selectedKey`), and the shown session and its folder, which
   * the server resolves a reply's relative paths against; the same object while they stay, so a scope change that moves none of them draws no
   * reply again.
   */
  const placeOf = (scope: TimelineData['scope']): ReplyPlace | null => {
    const key = selectedKey(connection.key(), scope);
    const next = key === null || scope === null ? null : { key, sessionId: scope.sessionId, cwd: scope.cwd ?? scope.folder };

    if (next === null || place === null || keyText(next.key) !== keyText(place.key) || next.sessionId !== place.sessionId || next.cwd !== place.cwd) {
      place = next;
    }

    return place;
  };
  let sentMemo: { items: TimelineData['items']; questions: TimelineData['questions']; mine: readonly SentMessage[]; drawn: Pick<TimelineData, 'items' | 'questions'> } | null = null;
  const same = <T,>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((one, at) => one === b[at]);
  /**
   * The items and questions the server sent, with what this page sent that the server does not show yet: the composer's messages and the cards'
   * answers for the session shown; the same objects while none of them changed.
   */
  const withMine = (shown: ReturnType<typeof session.get>, cards: ReadonlyMap<string, CardDraft>): Pick<TimelineData, 'items' | 'questions'> => {
    const sessionId = shown.session?.id ?? null;
    const workItem = shown.scope?.workItemId == null ? null : composer.keyOf(shown.scope.workItemId);
    const answers = [...cards.values()].flatMap((card) => (card.sent != null && card.sent.sessionId === sessionId ? [card.sent] : []));
    const mine = [...composer.pending().filter((one) => one.sessionId === sessionId && one.from === workItem), ...answers].sort((a, b) => a.at - b.at);

    if (sentMemo === null || sentMemo.items !== shown.items || sentMemo.questions !== shown.questions || !same(sentMemo.mine, mine)) {
      sentMemo = { items: shown.items, questions: shown.questions, mine, drawn: { items: withSent(shown.items, mine), questions: withSentAnswers(shown.questions, answers) } };
    }

    return sentMemo.drawn;
  };
  /** What the timeline draws now. */
  const data = (): TimelineData => {
    const shown = session.get();
    const asking = asked.get();
    const owned = asked.shown();
    const { foldReplyDetails, messageTimes } = settings.get();
    const { items, questions } = withMine(shown, owned.cards);

    return {
      scope: shown.scope,
      session: shown.session,
      items,
      more: shown.more,
      questions,
      artifacts: documents.artifacts(),
      connected: connection.connected(),
      foldReplyDetails,
      messageTimes,
      asker: askerOf(list.shownHeader(), shown.session),
      drafting: composer.drafts.drafting(shown.scope?.workItemId == null ? null : composer.keyOf(shown.scope.workItemId), 'new-session'),
      start: composer.start?.summary() ?? null,
      prompt: asking.prompt?.owner === asked.owner() ? asking.prompt : null,
      owner: asked.owner(),
      cards: owned.cards,
      requestValues: owned.requestValues,
      dictation: dictation.view(),
      open: folds.get(),
      place: placeOf(shown.scope),
      now: now(),
    };
  };

  return {
    // ---- Selectors ----
    data,
    /** The timeline as it draws now, with its controls. */
    tree: (): VNode => renderTimeline(data(), timelineActions, cardActions),
    /** Runs `listener` after each change of the folds the page has to draw; a fold the operator toggled, which it already shows, runs none. */
    subscribe: (listener: () => void): (() => void) => folds.subscribe(() => quiet || listener()),

    // ---- Commands ----
    /** Opens folds for good, by name, as details too short to fold (`short:<reply ID>`). */
    open: (names: readonly string[]): void => setFold(names, true),
    openReply,
    closeReply,
  };
}

export type TimelineView = ReturnType<typeof timelineView>;
