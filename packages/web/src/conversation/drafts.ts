import type { SessionMode } from '@volant/shared/sessionMode';
// The unsent text kept on this device over a reload: each work item's composer draft, whether dictated words are in it, New session
// in this work item…'s draft, and each question card's draft. A device that refuses a write keeps the text for this page only. Each is kept
// by the work item's or session's key, its environment's ID with its own (`itemKey`), so equal IDs of two environments keep their own.
import { cardSteps } from '@volant/shared/conversation/questions';
import type { CardDraft, CardPick, LedgerCard } from '@volant/shared/routes/questionRoutes';
import { device } from '../shell/deviceStorage.js';

/** Where the page keeps each work item's draft. */
const DRAFTS = 'volant.drafts';
/** Where the page keeps the work items whose draft holds dictated words. */
const DICTATED = 'volant.dictated';
/** Where the page keeps New session in this work item…'s draft, by work item, with its harness and opId. */
const NEW_DRAFTS = 'volant.newDrafts';

/** New session in this work item…'s draft as kept: its harness, its model as its Model list holds it, its text and the opId its send keeps. */
export interface KeptNewDraft {
  harness: string;
  model: string;
  otherModel: string;
  /** The Mode chosen, or '' for the harness's default; '' for a draft kept before Mode existed. */
  mode: SessionMode | '';
  text: string;
  opId: string;
}

const record = (key: string): Record<string, unknown> => {
  const kept = device.readJson(key);

  return kept !== null && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, unknown>) : {};
};
const dictated = (): string[] => {
  const kept = device.readJson(DICTATED);

  return Array.isArray(kept) ? kept.filter((one): one is string => typeof one === 'string') : [];
};

/** A work item's draft; '' for none. */
export function draftOf(item: string): string {
  const draft = record(DRAFTS)[item];

  return typeof draft === 'string' ? draft : '';
}

/** Keeps a work item's draft; '' drops it. */
export function keepDraft(item: string, text: string): void {
  const all = record(DRAFTS);

  if (text === '') {
    delete all[item];
  } else {
    all[item] = text;
  }

  device.writeJson(DRAFTS, all);
}

/** Whether a work item's draft holds dictated words, so its message goes as dictated and the server tags it `[voice]`. */
export function isDictated(item: string): boolean {
  return dictated().includes(item);
}

/** Marks a work item's draft as holding dictated words, or not; the 50 newest are kept. */
export function keepDictated(item: string, on: boolean): void {
  const kept = dictated().filter((one) => one !== item);

  // Storage full or refused: the message goes as typed.
  device.writeJson(DICTATED, on ? [...kept, item].slice(-50) : kept);
}

/** New session in this work item…'s drafts kept, by work item; a malformed one is left out, and one kept without a model has Default. */
const newDrafts = (): Record<string, KeptNewDraft> =>
  Object.fromEntries(
    Object.entries(record(NEW_DRAFTS)).flatMap(([id, one]): Array<[string, KeptNewDraft]> => {
      const draft = one as Record<string, unknown> | null;
      // A draft kept before harnesses were named so holds its harness as `provider`; the next edit writes it as `harness`.
      const harness = draft === null || typeof draft !== 'object' ? undefined : (draft['harness'] ?? draft['provider']);

      if (draft === null || typeof draft !== 'object' || typeof harness !== 'string' || typeof draft['text'] !== 'string' || typeof draft['opId'] !== 'string') {
        return [];
      }

      const model = typeof draft['model'] === 'string' ? draft['model'] : '';
      const otherModel = typeof draft['otherModel'] === 'string' ? draft['otherModel'] : '';

      const mode = draft['mode'] === 'terminal' || draft['mode'] === 'structured' ? draft['mode'] : '';

      return [[id, { harness, model, otherModel, mode, text: draft['text'], opId: draft['opId'] }]];
    }),
  );

/** New session in this work item…'s draft kept for a work item; undefined for none or a malformed one. */
export function newDraftOf(item: string): KeptNewDraft | undefined {
  return newDrafts()[item];
}

/** Keeps New session in this work item…'s draft of a work item, or with null drops it. */
export function keepNewDraft(item: string, draft: KeptNewDraft | null): void {
  const all = newDrafts();

  if (draft === null) {
    delete all[item];
  } else {
    all[item] = { harness: draft.harness, model: draft.model, otherModel: draft.otherModel, mode: draft.mode, text: draft.text, opId: draft.opId };
  }

  device.writeJson(NEW_DRAFTS, all);
}

/** Where the page keeps each question card's draft, by session and card, so a server restart or a reload does not lose it. */
const CARD_DRAFTS = 'volant.cardDrafts';
/** How many card drafts the page keeps; the oldest go first. */
const CARD_DRAFTS_KEPT = 50;

/** A card's draft as kept: its session, its key, what its questions ask (`cardAsks`) and the draft. */
interface KeptCard {
  sessionId: string;
  card: string;
  asks: string;
  draft: CardDraft;
}

/** What a card's questions ask, word for word, so a draft kept for one card is never given to another that reuses its key or slugs. */
export function cardAsks(card: LedgerCard): string {
  return JSON.stringify(card.questions.map(({ question }) => question));
}

const keptCards = (): KeptCard[] => {
  const kept = device.readJson(CARD_DRAFTS);

  return Array.isArray(kept)
    ? kept.filter((one): one is KeptCard => {
        const draft = (one as Partial<KeptCard> | null)?.draft as Partial<CardDraft> | undefined;

        return typeof one?.sessionId === 'string' && typeof one.card === 'string' && typeof one.asks === 'string' && draft !== null && typeof draft === 'object' && draft.picks !== null && typeof draft.picks === 'object';
      })
    : [];
};

/**
 * The draft kept for a card of a session, with only its open questions' picks, each letter one of their options, and its step one of them;
 * undefined for none, one kept for a card that asks something else, or one with nothing left.
 */
export function keptCardDraft(sessionId: string, card: LedgerCard): CardDraft | undefined {
  const kept = keptCards().find((one) => one.sessionId === sessionId && one.card === card.key);

  if (kept === undefined || kept.asks !== cardAsks(card)) {
    return undefined;
  }

  const picks: Record<string, CardPick> = {};

  for (const { question } of cardSteps(card)) {
    const pick = kept.draft.picks[question.slug] as Partial<CardPick> | undefined;
    const letters = Array.isArray(pick?.letters) ? pick.letters.filter((letter) => question.options.some((option) => option.letter === letter)) : [];
    const other = typeof pick?.other === 'string' ? pick.other : null;

    if (letters.length > 0 || (other ?? '') !== '') {
      picks[question.slug] = { letters, other };
    }
  }

  const step = cardSteps(card).some((one) => one.question.slug === kept.draft.step) ? kept.draft.step : null;

  return Object.keys(picks).length === 0 && step === null ? undefined : { step, picks };
}

/** Keeps a card's draft for a session, or with null drops it. */
export function keepCardDraft(sessionId: string, card: LedgerCard, draft: CardDraft | null): void {
  const others = keptCards().filter((one) => one.sessionId !== sessionId || one.card !== card.key);

  device.writeJson(CARD_DRAFTS, draft === null ? others : [...others, { sessionId, card: card.key, asks: cardAsks(card), draft }].slice(-CARD_DRAFTS_KEPT));
}

/** Drops the card drafts kept for a session but those of the cards `open` names. */
export function keepOpenCardDrafts(sessionId: string, open: ReadonlySet<string>): void {
  const all = keptCards();
  const left = all.filter((one) => one.sessionId !== sessionId || open.has(one.card));

  if (left.length !== all.length) {
    device.writeJson(CARD_DRAFTS, left);
  }
}
