// What a session asks the operator, answered on the page: the question cards of its replies, whose drafts
// the server keeps for every page, the requests its harness asks through its own protocol, and the prompts it shows in its terminal, which the
// page reads from its screen. Its `interactions` slice holds what the page draws of them; only this module writes it.
import { t } from '../language/pageTexts.js';
import type { CardDraft as SharedDraft, LedgerCard, QuestionsView } from '@volant/shared/routes/questionRoutes';
import type { ScreenPrompt, WaitingSession } from '@volant/shared/routes/sessionRoutes';
import { SEND } from '@volant/shared/routes/conversationRoutes';
import { CARD_DISMISS, CARD_DRAFT } from '@volant/shared/routes/questionRoutes';
import { PROMPT } from '@volant/shared/routes/sessionRoutes';
import type { Send } from '@volant/shared/routes/conversationRoutes';
import { ANSWER, MESSAGE_APPROVAL_ANSWER, PERMISSION_ANSWER, PROMPT_KEY } from '@volant/shared/routes/sessionInputRoutes';
import type { PromptKeyName } from '@volant/shared/routes/sessionInputRoutes';
import { answerMessage, cardSteps, currentStep, picked } from '@volant/shared/conversation/questions';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Store } from '../shell/store.js';
import { clearToast, showToast } from '../shell/toast.js';
import { showWorking } from '../shell/working.js';
import type { CardDraft, SentAnswers } from './cardDraft.js';
import type { ComposerFeature } from './composerFeature.js';
import type { ComposerServer } from './composerServer.js';
import { keepCardDraft, keepOpenCardDrafts, keptCardDraft, sameDraft } from './drafts.js';
import { SEND_RETRY_MS } from './messageSends.js';
import { cardKeyAction } from './questionCard.js';
import { draftAnswers, moveStep, needsAnswer, pickLetter, setComment } from './questionDisplay.js';
import type { SessionSlice } from './sessionSlice.js';
import { pageQuestions } from './pageQuestions.js';
import { arrived, sentMessage } from './sentMessage.js';
import { soon } from '../shell/soon.js';

/** A session's prompts as this conversation shows them. */
type AskedBy = Pick<WaitingSession, 'id' | 'launch' | 'permissions' | 'requests'>;
const NO_WAITING: readonly WaitingSession[] = [];

/** How long typing in a card's Comment field pauses before the server hears it. */
export const COMMENT_SETTLE_MS = 400;
/** How often the page reads the prompt a session waits on in its terminal while it waits. */
export const PROMPT_POLL_MS = 1_000;

/** The prompt the session waits on in its terminal, as last read, for the session it was read for; a key being sent waits. */
export interface ShownPrompt {
  /** The environment and session it was read for (`ownerKey`). */
  readonly owner: string;
  readonly sessionId: string;
  readonly prompt: Readonly<ScreenPrompt> | null;
  readonly sending: boolean;
}

/**
 * What the page draws of what the session asks: each card it changed or sends, what the operator picked or typed for a request's questions, and
 * the terminal's prompt. Cards and values are kept by their owner, the environment and session they were typed in (`ownerKey`), so equal card
 * and request IDs of another environment or session never take them.
 */
export interface Asked {
  /** By `<owner> <card key>`. */
  readonly cards: ReadonlyMap<string, CardDraft>;
  /** By `<owner> <request ID>:<question ID>`. */
  readonly requestValues: ReadonlyMap<string, string>;
  readonly prompt: ShownPrompt | null;
}

/** How many cards are being sent. */
export const cardsSending = (asked: Asked): number => [...asked.cards.values()].filter((card) => card.sending).length;

/** What the page keeps of a card's `card-draft` posts and Send, which it does not draw. */
interface CardPosts {
  /** `card-draft` posts not yet answered. */
  pending: number;
  /** Other text typed that no `card-draft` has carried yet, so a `questions` event leaves the page's draft alone until one does. */
  unsent?: boolean;
  /** The draft this page sent last, as `sameDraft` writes it, until a `questions` event carries it. */
  awaiting?: string | undefined;
  /** How many drafts this page has sent, so only the newest one's answer counts. */
  gen?: number;
  /** The message the answer became, once the server took it. */
  sentId?: string | null;
}

/** The server's ports the interactions call through. */
export type InteractionServer = Pick<ComposerServer, 'callRoute' | 'callRetrying' | 'newOp'>;

const NO_CARD: CardDraft = { local: null, sending: false, error: null };

/** A card's or a request field's key in what the slice keeps: its owner's, then its own. */
const slotOf = (owner: string, key: string): string => `${owner} ${key}`;

/** The entries of one owner, by their own keys. */
function ownedBy<T>(all: ReadonlyMap<string, T>, owner: string | null): ReadonlyMap<string, T> {
  const prefix = owner === null ? null : slotOf(owner, '');

  return new Map(prefix === null ? [] : [...all].filter(([slot]) => slot.startsWith(prefix)).map(([slot, value]) => [slot.slice(prefix.length), value]));
}

/**
 * Adds the `interactions` slice to the store. It reads the session shown (session slice), whether the page is connected, and the composer's record
 * of messages the server reported not sent; `signal` ends its timers with the page. `keyOf` gives a session's owner: its key qualified by the
 * shown environment.
 */
export function interactions(store: Store, server: InteractionServer, signal: AbortSignal, session: Pick<SessionSlice, 'get' | 'scope' | 'session' | 'subscribe'>, connection: Pick<ConnectionSlice, 'connected'>, composer: Pick<ComposerFeature, 'takeUnsent'>, keyOf: (sessionId: string) => string = (sessionId) => sessionId) {
  const { callRoute, callRetrying, newOp } = server;
  const slice = store.own<'interactions', Asked>('interactions', { cards: new Map(), requestValues: new Map(), prompt: null });
  /** While a change the page already shows, as a comment typed, is written: it asks for no draw. */
  let quiet = false;
  const write = (next: Asked, silent = false): void => {
    quiet = silent;

    try {
      slice.set(next);
    } finally {
      quiet = false;
    }
  };
  /** The owner of what is typed for the session shown, null while none shows. */
  const shownOwner = (): string | null => {
    const current = session.session();

    return current === null ? null : keyOf(current.id);
  };
  /** A card's own state, by its slot (`slotOf`). */
  const shownCard = (slot: string): CardDraft => slice.get().cards.get(slot) ?? NO_CARD;
  const setCard = (slot: string, change: Partial<CardDraft>, silent = false): void => {
    const cards = new Map(slice.get().cards);

    cards.set(slot, { ...shownCard(slot), ...change });
    write({ ...slice.get(), cards }, silent);
  };
  const setPrompt = (prompt: ShownPrompt | null): void => write({ ...slice.get(), prompt });
  // The server keeps each card's draft for every page and window; a page shows its own change at once, until the server's `questions` follows.
  const posts = new Map<string, CardPosts>();
  const postsOf = (slot: string): CardPosts => {
    let one = posts.get(slot);

    if (one === undefined) {
      one = { pending: 0 };
      posts.set(slot, one);
    }

    return one;
  };
  const cardNow = (key: string): LedgerCard | null => pageQuestions(session.get()).cards.get(key) ?? null;
  /** The owner of the questions the page holds, null while it holds none. */
  const questionsOwner = (): string | null => {
    const questions = session.get().questions;

    return questions == null ? null : keyOf(questions.sessionId);
  };
  const cardDraftOf = (key: string): SharedDraft | undefined => {
    const owner = shownOwner();

    return (owner === null ? undefined : slice.get().cards.get(slotOf(owner, key))?.local) ?? session.get().questions?.drafts[key];
  };
  /** Drops a card's own draft once the server holds it: nothing on its way, no comment waiting, and the last draft sent carried back. */
  const settleCard = (owner: string, key: string): boolean => {
    const slot = slotOf(owner, key);
    const sent = postsOf(slot);

    if (shownCard(slot).local === null || sent.pending > 0 || sent.unsent === true || sent.awaiting !== undefined) {
      return false;
    }

    setCard(slot, { local: null });

    // Events that came while it was on its way left the device's copy alone; the server's draft shown now is kept.
    const questions = session.get().questions;
    const held = questions?.drafts[key];

    if (questions != null && held !== undefined) {
      keepOnDevice(owner, questions.sessionId, key, held, false);
    }

    return true;
  };
  /** Marks each card's last draft carried back once the server's drafts hold it; an event from before the server took it leaves this page's. */
  const takeDrafts = (questions: unknown): void => {
    const held = (questions as { drafts?: Record<string, unknown> } | null | undefined)?.drafts ?? {};
    const owner = questionsOwner();

    for (const key of owner === null ? [] : ownedBy(slice.get().cards, owner).keys()) {
      const sent = postsOf(slotOf(owner!, key));

      if (sent.awaiting !== undefined && held[key] !== undefined && sameDraft(held[key]) === sent.awaiting) {
        sent.awaiting = undefined;
      }

      settleCard(owner!, key);
    }
  };
  /**
   * Keeps a card's draft of the session whose questions the page holds on this device, so a server restart or a reload does not lose it; a
   * draft of another environment's session of the same ID is not kept.
   */
  const keepOnDevice = (owner: string, sessionId: string, key: string, draft: SharedDraft, edited = true): void => {
    const card = cardNow(key);

    if (card !== null && session.get().questions?.sessionId === sessionId && keyOf(sessionId) === owner) {
      keepCardDraft(owner, card, draft, edited ? session.get().questions?.drafts[key] : undefined);
    }
  };
  /**
   * Follows the server's drafts on this device: keeps each open card's draft the server holds and this page has not changed, drops those of
   * cards with nothing open and no answer still being sent, which could come back not sent, and gives the server back the draft kept here of an
   * open card it holds none of, as after a server restart, or whose edit it never took.
   */
  const followKept = (questions: QuestionsView): void => {
    const open = new Set<string>();
    const shownId = session.session()?.id;

    for (const card of pageQuestions(session.get()).cards.values()) {
      // The page's own draft is kept as it changes.
      const slot = slotOf(keyOf(questions.sessionId), card.key);

      const local = shownCard(slot).local;
      const held = questions.drafts[card.key];
      const kept = keptCardDraft(keyOf(questions.sessionId), card, held);

      if (cardSteps(card, local ?? kept ?? held).length === 0) {
        if (card.questions.some((one) => one.answer?.sending === true)) {
          open.add(card.key);
        }

        continue;
      }

      open.add(card.key);

      if (local !== null || (posts.get(slot)?.pending ?? 0) > 0) {
        continue;
      }

      if (held !== undefined && kept === undefined) {
        keepCardDraft(keyOf(questions.sessionId), card, held);
      } else if (questions.sessionId === shownId && kept !== undefined) {
        void setDraft(card.key, kept);
      }
    }

    keepOpenCardDrafts(keyOf(questions.sessionId), open);
  };
  /** The conversation a card command goes to: the session shown, its owner, and the scope generation it is shown at. */
  type CardTarget = { owner: string; sessionId: string; scopeGen: number };
  const cardTarget = (): CardTarget | null => {
    const current = session.session();

    return current === null ? null : { owner: keyOf(current.id), sessionId: current.id, scopeGen: session.scope()?.scopeGen ?? -1 };
  };
  /** The scope generation a command for `target` goes at: the one shown now while its owner shows, as after a reconnect, else its own. */
  const scopeGenOf = (target: CardTarget): number => (shownOwner() === target.owner ? (session.scope()?.scopeGen ?? target.scopeGen) : target.scopeGen);
  /** Each card's comment waiting for the typing to pause, by its slot, with the conversation it was typed in. */
  const commentTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; target: CardTarget; key: string }>();
  /**
   * Shows a card's new draft and tells the server, for the conversation shown or the one given; `silent` asks for no draw, as while a Comment
   * field is typed in. The draft carries any comment still waiting, so its timer goes.
   */
  const setDraft = (key: string, draft: SharedDraft, silent = false, target: CardTarget | null = cardTarget()): Promise<void> => {
    if (target === null) {
      return Promise.resolve();
    }

    const slot = slotOf(target.owner, key);
    const sent = postsOf(slot);
    const waiting = commentTimers.get(slot);

    if (waiting !== undefined) {
      clearTimeout(waiting.timer);
      commentTimers.delete(slot);
    }

    // The page now reaches another environment, which may hold a session of the same ID: the draft is not sent there. The device keeps it, and
    // the next edit or Send posts it.
    if (keyOf(target.sessionId) !== target.owner) {
      return Promise.resolve();
    }

    sent.unsent = false;
    setCard(slot, { local: draft, error: null }, silent);
    keepOnDevice(target.owner, target.sessionId, key, draft);

    const gen = (sent.gen ?? 0) + 1;

    sent.gen = gen;
    sent.pending++;
    sent.awaiting = sameDraft(draft);

    const answered = callRoute(CARD_DRAFT, { scopeGen: scopeGenOf(target), opId: newOp(), sessionId: target.sessionId, card: key, draft }).then((answer) => {
      sent.pending--;

      // Only the newest draft's answer counts; an older one's is overtaken by it.
      if (gen === sent.gen) {
        if ('failed' in answer && (answer.failed.status === 0 || answer.failed.body['code'] !== undefined)) {
          // No answer came, or the server did not show this page the session then, as after a reconnect (`RefusalCode`): unless an event already carried it back, it stays this page's, to go with the next change; newer typing stays too.
          sent.unsent = sent.unsent === true || sent.awaiting !== undefined;
        } else if ('failed' in answer) {
          // The server refused it: the server's draft shows.
          sent.awaiting = undefined;
        } else if (sent.awaiting !== undefined && questionsOwner() === target.owner && sameDraft(session.get().questions?.drafts[key]) === sent.awaiting) {
          // The server already showed this page the same draft, so no event will carry it.
          sent.awaiting = undefined;
        }
      }

      settleCard(target.owner, key);
    });

    draftsSent.add(answered);
    void answered.finally(() => draftsSent.delete(answered));
    return answered;
  };
  /** Each `card-draft` the server has not answered yet. */
  const draftsSent = new Set<Promise<void>>();
  /** Sends each card's comment still waiting for a pause now, to the session it was typed in, as before the page shows another conversation. */
  const flushComments = (): Promise<unknown> =>
    Promise.all(
      [...commentTimers.values()].map(({ target, key }) => {
        const local = shownCard(slotOf(target.owner, key)).local;

        return local === null ? undefined : setDraft(key, local, true, target);
      }),
    );
  /** What runs before a card's answers are read for Send (`beforeSend`); one that answers a promise holds the Send, which false drops. */
  const beforeSends = new Set<(key: string) => Promise<boolean> | null>();
  /** The answers a card's Send that waits for dictation's last words was pressed for, those words since included. */
  let pressed = '';
  const picksNow = (key: string): string => JSON.stringify([key, cardDraftOf(key)?.picks]);
  const sendCard = async (key: string): Promise<void> => {
    for (const before of beforeSends) {
      const ready = before(key);

      if (ready === null) continue;
      pressed = picksNow(key);
      if (!(await ready)) return;

      if (picksNow(key) !== pressed) {
        showToast(t('conversation.voice.sendChanged.error'));
        return;
      }
    }

    const card = cardNow(key);
    const current = session.session();
    const target = cardTarget();
    const draft = cardDraftOf(key);
    const steps = card === null ? [] : cardSteps(card, draft);
    // Every open question the card shows goes, a blank one as skipped; of skipped ones opened again, only those answered.
    const given = card === null || (needsAnswer(steps) && draftAnswers(card, draft).length === 0) ? [] : steps.map((one) => ({ one, pick: draft?.picks[one.question.slug] })).filter(({ one, pick }) => one.state === 'open' || picked(pick));
    const shown = target === null ? NO_CARD : shownCard(slotOf(target.owner, key));

    // One Send at a time: a second press, or Enter, while the answers are on their way or not yet shown by the server sends nothing.
    if (card === null || given.length === 0 || current === null || target === null || shown.sending || (shown.sent ?? null) !== null || current.conversation !== 'full' || !connection.connected()) {
      return;
    }

    const slot = slotOf(target.owner, key);
    const op = newOp();
    const answers = given.map(({ one, pick }) => ({ card: key, slug: one.question.slug, letters: pick?.letters ?? [], other: pick?.other ?? '' }));
    const text = answerMessage(given.map(({ one, pick }) => ({ question: one.question, letters: pick?.letters ?? [], other: pick?.other ?? '', dismissed: !picked(pick) })));
    const sent: SentAnswers = { ...sentMessage(session.get().items, { sessionId: current.id, workItemId: session.scope()?.workItemId ?? null, text, origin: 'typed', at: Date.now() }), card: key, answers };

    // In the press's own task: the card shows its answers sent and the conversation their message, and comes to its end, before the server answers.
    setCard(slot, { sending: true, sent, error: null });

    const answer = await callRetrying(SEND, (): Send => ({ scopeGen: scopeGenOf(target), opId: op, sessionId: current.id, launch: current.launch, answers }), SEND_RETRY_MS);
    const id = 'value' in answer ? answer.value.message.id : null;
    const late = id === null ? undefined : composer.takeUnsent(id);

    // The answer reaches the card it was sent from, whatever the page shows now. Not sent, the card comes back with its draft and why.
    if ('failed' in answer || late !== undefined) {
      setCard(slot, { sending: false, sent: null, error: late ?? ('failed' in answer ? String(answer.failed.body['error'] ?? t('common.messageNotSent.error')) : t('common.messageNotSent.error')) });
    } else {
      postsOf(slot).sentId = id;
      setCard(slot, { sending: false, sent: { ...sent, messageId: id } });
      settleSent(target.owner);
    }
  };
  /**
   * Drops each card's answers sent once the server shows them: their message among the items, and none of their questions still open, or skipped where one was answered. A card of
   * another owner, or one whose send has not answered, keeps them.
   */
  const settleSent = (owner: string | null = questionsOwner()): void => {
    const shown = session.get();

    if (owner === null || questionsOwner() !== owner) {
      return;
    }

    for (const [key, ui] of ownedBy(slice.get().cards, owner)) {
      const sent = ui.sent ?? null;
      const card = sent === null || sent.messageId === null ? undefined : pageQuestions(shown).cards.get(key);

      const message = sent?.messageId == null ? undefined : shown.items.find((item) => item.id === sent.messageId);
      // A message the session may not have, or one withdrawn, reopens its questions for good: the card shows them as the server does.
      const undelivered = message?.type === 'message' && (message.withdrawn || message.delivery === 'unconfirmed' || message.delivery === 'refused');

      if (sent !== null && sent.messageId !== null && arrived(sent, shown.items) && (undelivered || card?.questions.every((one) => !sent.answers.some((pick) => pick.slug === one.question.slug && (one.state === 'open' || (one.state === 'dismissed' && picked(pick))))) !== false)) {
        setCard(slotOf(owner, key), { sent: null });
      }
    }
  };
  /** Dismisses a card's questions in the conversation shown now, one after another, up to one the server refuses, whose reason the card shows. */
  const dismissQuestions = async (key: string, slugs: readonly string[]): Promise<void> => {
    const target = cardTarget();

    if (target === null) {
      return;
    }

    for (const slug of slugs) {
      const op = newOp();
      // Tried again with its opId after a lost answer, so a dismissal the server made is not refused as already dismissed.
      const answer = await callRetrying(CARD_DISMISS, () => ({ scopeGen: scopeGenOf(target), opId: op, sessionId: target.sessionId, card: key, slug }), SEND_RETRY_MS);

      if ('failed' in answer) {
        setCard(slotOf(target.owner, key), { error: String(answer.failed.body['error'] ?? t('conversation.answer.notDismissed.error')) });
        return;
      }
    }
  };
  /** Opens a card's skipped questions again to answer them, blank, or folds them back; neither tells the session. */
  const reopenCard = (key: string, reopened: boolean): void => void setDraft(key, { step: null, picks: {}, reopened });
  /** Moves a card to the step before or after, or by slug. */
  const stepCard = (key: string, to: 'back' | 'next' | string): void => {
    const card = cardNow(key);

    if (card !== null) {
      setDraft(key, moveStep(card, cardDraftOf(key), to));
    }
  };
  /**
   * Picks or drops a letter; picking one of a single-choice question goes on to the next question, if any, and never sends. A dropped letter and a
   * multi-choice question, which may take more, stay on the question.
   */
  const pickCard = (key: string, slug: string, letter: string): void => {
    const card = cardNow(key);

    if (card !== null) {
      const draft = pickLetter(card, cardDraftOf(key), slug, letter);
      const single = card.questions.find((one) => one.question.slug === slug)?.question.multi === false;

      setDraft(key, single && draft.picks[slug]?.letters.includes(letter) === true ? moveStep(card, draft, 'next') : draft);
    }
  };
  /** A session with prompts this conversation shows: its own, or with `sessionId` a waiting session's beside it; null once it has none here. */
  const askedBy = (sessionId?: string): AskedBy | null => {
    const current = session.session();

    if (current === null) return null;
    if (sessionId !== undefined) return current.waitingSessions?.find((one) => one.id === sessionId) ?? null;

    return { id: current.id, launch: current.launch, permissions: current.permissions ?? [], requests: current.interactions.filter((one) => one.shape === 'request') };
  };
  /** Every session whose prompts this conversation shows, its own first. */
  const asking = (): AskedBy[] => {
    const own = askedBy();

    return own === null ? [] : [own, ...(session.session()?.waitingSessions ?? [])];
  };
  /**
   * Answers a request: a permission with its decision, with the operator's reason when the decision takes one and the field holds some; questions with
   * every answer given. The server checks it is still pending. `sessionId` names a waiting session beside the one shown (`waitingSessions`).
   */
  const answerRequest = async (requestId: string, decision: string | null, sessionId?: string): Promise<void> => {
    const current = askedBy(sessionId);
    const request = current?.requests.find((one) => one.id === requestId);

    if (request === undefined || current === null) {
      return;
    }

    const values = ownedBy(slice.get().requestValues, keyOf(current.id));
    const typed = request.decisions.find((one) => one.id === decision)?.reason !== undefined ? (values.get(`${request.id}:reason`)?.trim() ?? '') : '';
    let answer: string | Record<string, string> | null = decision === null || typed === '' ? decision : { decision, reason: typed };

    if (decision === null) {
      const answers: Record<string, string> = {};

      for (const question of request.questions) {
        const value = values.get(`${request.id}:${question.id}`)?.trim() ?? '';

        if (value === '') {
          showToast(t('conversation.answer.first.note', { question: question.question }), 'default');
          return;
        }

        answers[question.id] = value;
      }

      answer = answers;
    }

    const reply = await callRoute(ANSWER, { scopeGen: session.scope()?.scopeGen ?? -1, sessionId: current.id, requestId, answer: answer ?? {} });

    if ('failed' in reply) {
      showToast(String(reply.failed.body['error'] ?? t('conversation.answer.notConfirmedTerminal.error')));
    }
  };
  /**
   * Answers a permission card of the session shown with one of its decisions, with the card's reason when the decision takes one and the field
   * holds some; the server checks it is still the request the card shows, and says why not.
   */
  const answerPermission = async (requestId: string, decision: string, sessionId?: string): Promise<string | null> => {
    const current = askedBy(sessionId);
    const card = current?.permissions.find((one) => one.id === requestId);
    const chosen = card?.decisions.find((one) => one.id === decision);

    if (current === null || chosen === undefined) {
      return t('conversation.answer.promptChanged.error');
    }

    const target = cardTarget()!;
    const typed = chosen.reason === undefined ? '' : (slice.get().requestValues.get(slotOf(keyOf(current.id), `${requestId}:reason`))?.trim() ?? '');
    const op = newOp();
    const reply = await callRetrying(PERMISSION_ANSWER, () => ({ scopeGen: scopeGenOf(target), opId: op, sessionId: current.id, launch: current.launch, requestId, decision, ...(typed === '' ? {} : { reason: typed }) }), SEND_RETRY_MS);

    // The card shows why, in place, while it shows the same request.
    return 'failed' in reply ? String(reply.failed.body['error'] ?? t('conversation.answer.notConfirmedConsole.error')) : null;
  };
  /**
   * Answers a message Volant Code holds for the operator's Allow in the session shown: Allow lets the work item message that environment's
   * sessions, Deny drops it. Resolves with why the server refused it, or null once it answered.
   */
  const answerServerRequest = async (requestId: number, decision: 'allow' | 'deny'): Promise<string | null> => {
    const current = session.session();

    if (current == null || [...(current.serverRequests ?? []), ...(current.newWorkRequests ?? [])].some((one) => one.id === requestId) !== true) {
      return t('conversation.answer.already.error');
    }

    const target = cardTarget()!;
    const op = newOp();
    const reply = await callRetrying(MESSAGE_APPROVAL_ANSWER, () => ({ scopeGen: scopeGenOf(target), opId: op, sessionId: current.id, approvalId: requestId, decision }), SEND_RETRY_MS);

    return 'failed' in reply ? String(reply.failed.body['error'] ?? t('conversation.answer.notConfirmed.error')) : null;
  };
  /** Whether the session shown waits on a prompt in its terminal, which the page reads from its screen while it shows. */
  const promptWanted = (): boolean => session.session()?.interactions.some((one) => one.shape === 'terminal-prompt') === true && document.visibilityState !== 'hidden';
  let promptAsking = false;
  /** Each key press of the prompt, so only the latest press's answer lets the next one go. */
  let presses = 0;
  const readPrompt = async (): Promise<void> => {
    const current = session.session();

    if (!promptWanted() || promptAsking || current === null) {
      const shown = slice.get().prompt;

      if (!promptWanted() && shown !== null && !shown.sending) {
        setPrompt(null);
      }

      return;
    }

    const sessionId = current.id;
    const owner = keyOf(sessionId);

    promptAsking = true;

    const answer = await callRoute(PROMPT, { scopeGen: session.scope()?.scopeGen ?? -1, sessionId });

    promptAsking = false;

    // A read for another environment's session of the same ID is not this one's prompt: the next read is.
    if (shownOwner() !== owner) {
      void readPrompt();
      return;
    }

    const prompt = 'value' in answer ? answer.value.prompt : null;
    const shown = slice.get().prompt;

    if (JSON.stringify(prompt) !== JSON.stringify(shown?.prompt ?? null) || shown?.owner !== owner) {
      setPrompt({ owner, sessionId, prompt, sending: shown?.sending === true && shown.owner === owner && shown.prompt?.id === prompt?.id });
    }
  };
  const promptTimer = setInterval(() => void readPrompt(), PROMPT_POLL_MS);
  /** Presses one key of the prompt shown; the server checks again that the screen shows that prompt. */
  const pressPromptKey = async (key: string): Promise<void> => {
    const shown = slice.get().prompt;
    const current = session.session();

    if (shown?.prompt == null || shown.sending || current === null) {
      return;
    }

    const press = ++presses;

    setPrompt({ ...shown, sending: true });

    // One of the prompt's own keys, as drawn on its buttons; the server refuses any other.
    const answer = await callRoute(PROMPT_KEY, { scopeGen: session.scope()?.scopeGen ?? -1, opId: newOp(), sessionId: current.id, launch: current.launch, prompt: shown.prompt.id, key: key as PromptKeyName });
    const now = slice.get().prompt;

    // A warning of another environment's or session's shown since stays.
    const stillShown = shownOwner() === shown.owner;

    if (stillShown && 'value' in answer) {
      clearToast('danger');
    } else if (stillShown && 'failed' in answer) {
      showToast(String(answer.failed.body['error'] ?? t('conversation.answer.keyNotSent.error', { status: String(answer.failed.status) })));
    }

    if (press === presses && now?.owner === shown.owner) {
      setPrompt({ ...now, sending: false });
    }

    void readPrompt();
  };
  /**
   * Typing in a card's Comment field: the server hears it once the typing pauses. With `keepStep`, as for dictated words, the card stays on
   * the step it shows rather than going to the question commented.
   */
  const commentCard = (key: string, slug: string, text: string, keepStep: boolean): void => {
    const card = cardNow(key);
    const target = cardTarget();

    if (card === null || target === null) {
      return;
    }

    const slot = slotOf(target.owner, key);
    const before = cardDraftOf(key);
    const commented = setComment(card, before, slug, text);
    const draft = keepStep && before !== undefined ? { ...commented, step: before.step } : commented;

    // Held as this page's until a card-draft carries it, whatever `questions` events come meanwhile.
    postsOf(slot).unsent = true;
    // Next and Send follow the comment, since a comment alone answers the question: the card draws again only when that changes, as the
    // field already shows what was typed.
    setCard(slot, { local: draft }, picked(before?.picks[slug]) === picked(draft.picks[slug]));
    keepOnDevice(target.owner, target.sessionId, key, draft);

    // Each card waits for its own pause and sends its newest text to the conversation it was typed in.
    clearTimeout(commentTimers.get(slot)?.timer);
    commentTimers.set(slot, { target, key, timer: setTimeout(() => setDraft(key, shownCard(slot).local ?? draft, true, target), COMMENT_SETTLE_MS) });
  };
  /** The sessions beside the shown one whose prompts it had, by owner, so what was typed for one that waits no more goes too. */
  let beside: { owner: string | null; owners: string[] } = { owner: null, owners: [] };
  /** Drops what was typed for the shown sessions' requests and permission cards that ended, so a secret answer goes with its request. */
  const dropEnded = (): void => {
    const own = shownOwner();
    const before = beside.owner === own ? beside.owners : [];
    const shown = asking();

    beside = { owner: own, owners: shown.slice(1).map((one) => keyOf(one.id)) };

    const all = slice.get().requestValues;

    if (own === null || all.size === 0) {
      return;
    }

    const prefixes = [...new Set([own, ...before, ...beside.owners])].map((owner) => slotOf(owner, ''));
    const open = shown.flatMap((one) => [...one.requests, ...one.permissions].map((each) => `${slotOf(keyOf(one.id), each.id)}:`));
    const kept = new Map([...all].filter(([slot]) => !prefixes.some((prefix) => slot.startsWith(prefix)) || open.some((field) => slot.startsWith(field))));

    if (kept.size !== all.size) {
      write({ ...slice.get(), requestValues: kept });
    }
  };
  /** The owner shown last and the slots of the secret questions it showed, whose answers are dropped once the page shows another session. */
  let left: { owner: string | null; secret: string[] } = { owner: null, secret: [] };
  const leaveSecrets = (): void => {
    const owner = shownOwner();

    if (owner !== left.owner && left.owner !== null && left.secret.length > 0) {
      const gone = new Set(left.secret);
      const all = slice.get().requestValues;

      if ([...gone].some((slot) => all.has(slot))) {
        write({ ...slice.get(), requestValues: new Map([...all].filter(([slot]) => !gone.has(slot))) });
      }
    }

    const secret = asking().flatMap((one) => one.requests.flatMap((request) => request.questions.filter((question) => question.secret === true).map((question) => slotOf(keyOf(one.id), `${request.id}:${question.id}`))));

    left = { owner, secret };
  };
  let flushing: Promise<unknown> | null = null;
  let besideMemo: { waiting: readonly WaitingSession[]; valuesFrom: ReadonlyMap<string, string>; values: ReadonlyMap<string, ReadonlyMap<string, string>> } | null = null;
  let shownMemo: { owner: string | null; cardsFrom: ReadonlyMap<string, CardDraft>; valuesFrom: ReadonlyMap<string, string>; cards: ReadonlyMap<string, CardDraft>; requestValues: ReadonlyMap<string, string> } | null = null;

  // The server's drafts hold what this page changed once they carry the draft it sent last; the prompt is read again for each session shown.
  const stopFollowing = session.subscribe((next, before) => {
    if (next.items !== before.items || next.questions !== before.questions) {
      settleSent();
    }

    if (next.questions !== before.questions && next.questions !== null) {
      const questions = next.questions;

      takeDrafts(questions);
      // After the hello's handling: after an outage past the grace period, the page takes commands again only then.
      soon(() => session.get().questions === questions && followKept(questions));
    }

    if (next.session !== before.session) {
      dropEnded();
      leaveSecrets();
      void readPrompt();
    }
  });

  signal.addEventListener('abort', () => {
    stopFollowing();
    clearInterval(promptTimer);

    for (const { timer } of commentTimers.values()) {
      clearTimeout(timer);
    }
  });

  return {
    // ---- Selectors ----
    get: slice.get,
    /** The owner of what is typed for the session shown (environment and session), null while none shows. */
    owner: shownOwner,
    /** The cards' and the requests' fields of the session shown, by their own keys; the same maps while they stay. */
    shown: (): { cards: ReadonlyMap<string, CardDraft>; requestValues: ReadonlyMap<string, string> } => {
      const owner = shownOwner();
      const { cards, requestValues } = slice.get();

      if (shownMemo === null || shownMemo.owner !== owner || shownMemo.cardsFrom !== cards || shownMemo.valuesFrom !== requestValues) {
        shownMemo = { owner, cardsFrom: cards, valuesFrom: requestValues, cards: ownedBy(cards, owner), requestValues: ownedBy(requestValues, owner) };
      }

      return shownMemo;
    },
    /** The fields of the waiting sessions the session shown has beside it, by session ID; the same map while they stay. */
    besides: (): ReadonlyMap<string, ReadonlyMap<string, string>> => {
      const waiting = session.session()?.waitingSessions ?? NO_WAITING;
      const { requestValues } = slice.get();

      if (besideMemo === null || besideMemo.waiting !== waiting || besideMemo.valuesFrom !== requestValues) {
        besideMemo = { waiting, valuesFrom: requestValues, values: new Map(waiting.map((one) => [one.id, ownedBy(requestValues, keyOf(one.id))])) };
      }

      return besideMemo.values;
    },
    /** Runs `listener` after each change the page has to draw; a change it already shows, as a comment typed, runs none. */
    subscribe: (listener: (next: Asked, before: Asked) => void): (() => void) => slice.subscribe((next, before) => quiet || listener(next, before)),

    // ---- Commands ----
    /** What the question cards' controls do, but going to another card or message, which the card links do. */
    cards: {
      pick: pickCard,
      step: stepCard,
      send: sendCard,
      dismissAll: (key: string): Promise<void> | void => {
        const open = cardNow(key)?.questions.filter((one) => one.state === 'open').map((one) => one.question.slug) ?? [];

        // With none open, the card shows skipped questions opened again.
        return open.length === 0 ? reopenCard(key, false) : dismissQuestions(key, open);
      },
      reopen: (key: string): void => reopenCard(key, true),
      /** Typing in a card's Comment field: the server hears it once the typing pauses. */
      comment: (key: string, slug: string, text: string): void => commentCard(key, slug, text, false),
      /** Dictated words joined to a question's comment (cardDictation.ts): as typing, but the card stays on the step it shows. */
      dictated: (key: string, slug: string, text: string): void => {
        const waits = pressed === picksNow(key);

        commentCard(key, slug, text, true);
        if (waits) pressed = picksNow(key);
      },
      /** A key in a question card while it has the focus (design § 6): 1–8 pick by place, Down and Up move between options, Enter goes on or sends (Shift+Enter adds a line to the comment), Backspace goes back. */
      key: (key: string, event: KeyboardEvent): void => {
        const cardEl = event.currentTarget as HTMLElement;

        if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
          return;
        }

        const card = cardNow(key);
        const inField = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement;
        const action = card === null || !(connection.connected() && session.session()?.conversation === 'full') ? null : cardKeyAction(event.key, inField && event.key !== 'Enter');
        const step = card === null ? null : currentStep(card, cardDraftOf(key));

        if (action === null || step === null || (inField && event.key === 'Enter' && event.shiftKey)) {
          return;
        }

        // A button's own Enter clicks it.
        if (action.type === 'forward' && event.target instanceof HTMLButtonElement) {
          return;
        }

        event.preventDefault();

        if (action.type === 'move') {
          const options = [...cardEl.querySelectorAll<HTMLButtonElement>('.qc-option')];
          const at = options.indexOf(event.target as HTMLButtonElement);

          options[at === -1 ? (action.by === 1 ? 0 : options.length - 1) : Math.min(options.length - 1, Math.max(0, at + action.by))]?.focus();
        } else if (action.type === 'pick') {
          const option = step.question.options[action.index];

          if (option !== undefined) {
            pickCard(key, step.question.slug, option.letter);
          }
        } else if (action.type === 'back') {
          stepCard(key, 'back');
        } else {
          const steps = cardSteps(card!, cardDraftOf(key));

          if (steps.indexOf(step) === steps.length - 1 || draftAnswers(card!, cardDraftOf(key)).length === steps.length) {
            setDraft(key, cardDraftOf(key) ?? { step: step.question.slug, picks: {} }, true);
            showWorking(cardEl.querySelector('.qc-send'), () => sendCard(key));
          } else if ((cardDraftOf(key)?.picks[step.question.slug]?.letters.length ?? 0) > 0 || (cardDraftOf(key)?.picks[step.question.slug]?.other ?? '').trim() !== '') {
            stepCard(key, 'next');
          }
        }
      },
    },
    /** Whether a card of the session shown still asks the question: it is open, or opened again. */
    asks: (key: string, slug: string): boolean => {
      const card = cardNow(key);

      return card !== null && (card.questions.some((one) => one.question.slug === slug && one.state === 'open') || cardSteps(card, cardDraftOf(key)).some((one) => one.question.slug === slug));
    },
    /** The text of a question's Comment field as the page shows it. */
    commentOf: (key: string, slug: string): string => cardDraftOf(key)?.picks[slug]?.other ?? '',
    /** Registers what runs before a card's answers are read for Send, as a card's mic finishing so its words go with them; gives its removal. */
    beforeSend(listener: (key: string) => Promise<boolean> | null): () => void {
      beforeSends.add(listener);
      return () => void beforeSends.delete(listener);
    },
    pressPromptKey,
    /** A request's option chosen, drawn at once, or its field typed in, which the field already shows. */
    requestValue: (field: string, value: string, redraw: boolean, sessionId?: string): void => {
      const owner = sessionId === undefined ? shownOwner() : keyOf(sessionId);

      if (owner !== null) {
        const requestValues = new Map(slice.get().requestValues);

        requestValues.set(slotOf(owner, field), value);
        write({ ...slice.get(), requestValues }, !redraw);
      }
    },
    /** Answers a request; resolves once the server answered. */
    answerRequest,
    answerPermission,
    answerServerRequest,
    /**
     * A message this page sent that was not sent, with why: a card's answer goes back to its card, shown or not, by the server's message ID;
     * true when it was one.
     */
    notSent(messageId: string, error: string): boolean {
      const slot = [...posts].find(([, sent]) => sent.sentId === messageId)?.[0];

      if (slot === undefined) {
        return false;
      }

      postsOf(slot).sentId = null;
      setCard(slot, { sent: null, error });
      return true;
    },
    /**
     * Sends each comment still waiting to its conversation before the page moves on, until no comment waits and no draft is on its way, also one
     * sent before or typed meanwhile; null when none is.
     */
    leave(): Promise<unknown> | null {
      // At once, while the page still reaches the environment they were typed in, also while earlier ones are on their way.
      void flushComments();

      if (flushing === null && draftsSent.size > 0) {
        const all = (async () => {
          for (;;) {
            // setDraft counts each draft it sends at once, so what is left is what is on its way.
            void flushComments();

            if (draftsSent.size === 0) {
              break;
            }

            await Promise.all([...draftsSent]);
          }
        })();

        flushing = all;
        void all.finally(() => {
          if (flushing === all) {
            flushing = null;
          }
        });
      }

      return flushing;
    },
  };
}

export type Interactions = ReturnType<typeof interactions>;
