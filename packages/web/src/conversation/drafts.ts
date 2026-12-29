// The unsent text kept on this device over a reload: each work item's reply, whether dictated words are in it, its drafts of other kinds, and
// each question card's draft. A device that refuses a write keeps the text for this page only. A work item's drafts are kept by its key, its
// environment's ID with its own (`itemKey`), so equal IDs of two environments keep their own.
import { cardSteps } from '@volant/shared/conversation/questions';
import type { CardDraft, CardPick, LedgerCard } from '@volant/shared/routes/questionRoutes';
import { device } from '../shell/deviceStorage.js';

/** Where the page keeps each work item's reply. */
const DRAFTS = 'volant.drafts';
/** Where the page keeps the work items whose reply holds dictated words. */
const DICTATED = 'volant.dictated';
/** Where the page keeps the drafts of every kind but the reply, by owner, then kind. */
export const COMPOSER_DRAFTS = 'volant.composerDrafts';

/**
 * The kinds of composer draft: a work item's reply, New session in this work item…, a not-started work item's or a pool ticket's start, the
 * list header's New session, which makes a work item, and Change start… on a queued work item. A kind
 * added later is kept by its owner and its name beside these (`KeptOwner`), so the kept drafts need no change.
 */
export type DraftKind = 'reply' | 'new-session' | 'start' | 'new-work-item' | 'change-start';
/**
 * What a composer draft of a kind other than the reply is for: a work item's, by its key (`itemKey`), the New session (`NEW_WORK_OWNER`),
 * or a pool ticket's start (`poolOwner`).
 */
export type DraftTarget = { readonly item: string; readonly kind: Exclude<DraftKind, 'reply'> };

/** A composer draft of a kind other than the reply, as kept. */
export interface KeptDraft {
  /** The box's text, such as New session in this work item…'s first message or a start's guidance. */
  readonly text: string;
  /** Whether the text holds dictated words, so it goes as dictated. */
  readonly dictated: boolean;
  /** The operation ID its send keeps across retries and reloads, so the server acts once. */
  readonly opId: string;
  /** The kind's fields kept with it, such as New session in this work item…'s harness and model (`DraftKindSpec.fields`). */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Whether a send is on its way or went with no answer, so it shows read-only until a send with its opId settles it. */
  readonly sent: boolean;
}

/** An owner's drafts as kept: each kind's, and the kind shown last, which shows again when the owner does. */
export interface KeptOwner {
  open?: DraftKind;
  drafts: Partial<Record<DraftKind, KeptDraft>>;
}

const KINDS: readonly DraftKind[] = ['new-session', 'start', 'new-work-item', 'change-start'];
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A kept draft read back; undefined for a malformed one. */
const draftFrom = (one: unknown): KeptDraft | undefined =>
  isRecord(one) && typeof one['text'] === 'string' && typeof one['opId'] === 'string'
    ? {
        text: one['text'],
        dictated: one['dictated'] === true,
        opId: one['opId'],
        fields: isRecord(one['fields']) ? one['fields'] : {},
        sent: one['sent'] === true,
      }
    : undefined;

/** An owner's drafts read back, the malformed ones left out. */
export function ownerFrom(one: unknown): KeptOwner {
  const drafts: Partial<Record<DraftKind, KeptDraft>> = {};
  const kept = isRecord(one) && isRecord(one['drafts']) ? one['drafts'] : {};

  for (const kind of KINDS) {
    const draft = draftFrom(kept[kind]);

    if (draft !== undefined) {
      drafts[kind] = draft;
    }
  }

  const open = isRecord(one) ? one['open'] : undefined;

  return KINDS.includes(open as DraftKind) && drafts[open as DraftKind] !== undefined ? { open: open as DraftKind, drafts } : { drafts };
}

/** Every owner's drafts kept. */
const owners = (): Record<string, unknown> => {
  const kept = device.readJson(COMPOSER_DRAFTS);

  return isRecord(kept) ? kept : {};
};
const write = (all: Record<string, unknown>, key: string, owner: KeptOwner): void => {
  if (Object.keys(owner.drafts).length === 0) {
    delete all[key];
  } else {
    all[key] = owner;
  }

  device.writeJson(COMPOSER_DRAFTS, all);
};

/** The messages last given back to this device's drafts, by ID. */
const GIVEN_BACK = 'volant.givenBack';

/** Records that a message's text went back to a draft on this device; false when another of its pages had put it there. */
export function firstGivenBack(messageId: string): boolean {
  const kept = device.readJson(GIVEN_BACK);
  const ids = Array.isArray(kept) ? kept : [];

  if (ids.includes(messageId)) return false;
  device.writeJson(GIVEN_BACK, [...ids, messageId].slice(-20));
  return true;
}

/** The owner the list header's New session draft is kept by, one per device. */
export const NEW_WORK_OWNER = 'new';

/** The owner a pool ticket's start draft is kept by, from its row's key. */
export function poolOwner(row: string): string {
  return `pool:${row}`;
}

/** The pool row's key a pool ticket's start draft's owner names; null for another owner. */
export function poolRowOf(owner: string): string | null {
  return owner.startsWith('pool:') ? owner.slice('pool:'.length) : null;
}

/** The draft kept for a target of a kind other than the reply; undefined for none or a malformed one. */
export function keptDraft(target: DraftTarget): KeptDraft | undefined {
  return ownerFrom(owners()[target.item]).drafts[target.kind];
}

/** Keeps a target's draft of a kind other than the reply, or with null drops it. */
export function keepKindDraft(target: DraftTarget, draft: KeptDraft | null): void {
  const all = owners();
  const key = target.item;
  const owner = ownerFrom(all[key]);

  if (draft === null) {
    delete owner.drafts[target.kind];

    if (owner.open === target.kind) {
      delete owner.open;
    }
  } else {
    owner.drafts[target.kind] = { text: draft.text, dictated: draft.dictated, opId: draft.opId, fields: draft.fields, sent: draft.sent };
  }

  write(all, key, owner);
}

/** The kind an owner, its work item's key, showed last, which shows again when it does; undefined for the reply. */
export function openKind(owner: string): DraftKind | undefined {
  return ownerFrom(owners()[owner]).open;
}

/** Marks the kind an owner, its work item's key, shows, so it shows again when the owner does; undefined for the reply. */
export function keepOpenKind(owner: string, kind: DraftKind | undefined): void {
  const all = owners();
  const kept = ownerFrom(all[owner]);

  if (kind === undefined || kept.drafts[kind] === undefined) {
    delete kept.open;
  } else {
    kept.open = kind;
  }

  write(all, owner, kept);
}

const record = (key: string): Record<string, unknown> => {
  const kept = device.readJson(key);

  return kept !== null && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, unknown>) : {};
};
const dictated = (): string[] => {
  const kept = device.readJson(DICTATED);

  return Array.isArray(kept) ? kept.filter((one): one is string => typeof one === 'string') : [];
};

/** A work item's reply; '' for none. */
export function draftOf(item: string): string {
  const draft = record(DRAFTS)[item];

  return typeof draft === 'string' ? draft : '';
}

/** Keeps a work item's reply; '' drops it. */
export function keepDraft(item: string, text: string): void {
  const all = record(DRAFTS);

  if (text === '') {
    delete all[item];
  } else {
    all[item] = text;
  }

  device.writeJson(DRAFTS, all);
}

/** Whether a work item's reply holds dictated words, so its message goes as dictated and the server tags it `[voice]`. */
export function isDictated(item: string): boolean {
  return dictated().includes(item);
}

/** Marks a work item's reply as holding dictated words, or not; the 50 newest are kept. */
export function keepDictated(item: string, on: boolean): void {
  const kept = dictated().filter((one) => one !== item);

  // Storage full or refused: the message goes as typed.
  device.writeJson(DICTATED, on ? [...kept, item].slice(-50) : kept);
}

/** A draft with nothing in it, whose sends keep `opId`. */
export function emptyDraft(opId: string): KeptDraft {
  return { text: '', dictated: false, opId, fields: {}, sent: false };
}

/** Where the page keeps each question card's draft, by session and card, so a server restart or a reload does not lose it. */
const CARD_DRAFTS = 'volant.cardDrafts';
/** How many card drafts the page keeps; the oldest go first. */
const CARD_DRAFTS_KEPT = 50;

/** A draft as text whatever its keys' order, to tell whether the server's draft is the one this page sent. */
export const sameDraft = (draft: unknown): string => JSON.stringify(draft, (_key, value: unknown) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : value));

/**
 * A card's draft as kept: its session, its key, what its questions ask (`cardAsks`) and the draft; `over`, the server's draft (`sameDraft`) an edit
 * was made on, until the server holds the edit.
 */
interface KeptCard {
  sessionId: string;
  card: string;
  asks: string;
  draft: CardDraft;
  over?: string;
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
 * The draft kept for a card of a session, with only the picks of the questions it still asks (`cardSteps`), each letter one of their options, and its step one of them;
 * undefined for none, one kept for a card that asks something else, or one with nothing left. The draft the server `held` wins, as another
 * device's, unless the one kept is an edit of it the server never took.
 */
export function keptCardDraft(sessionId: string, card: LedgerCard, held?: CardDraft): CardDraft | undefined {
  const kept = keptCards().find((one) => one.sessionId === sessionId && one.card === card.key);

  if (kept === undefined || kept.asks !== cardAsks(card) || (held !== undefined && kept.over !== sameDraft(held))) {
    return undefined;
  }

  const picks: Record<string, CardPick> = {};

  const steps = cardSteps(card, kept.draft);

  for (const { question } of steps) {
    const pick = kept.draft.picks[question.slug] as Partial<CardPick> | undefined;
    const letters = Array.isArray(pick?.letters) ? pick.letters.filter((letter) => question.options.some((option) => option.letter === letter)) : [];
    const other = typeof pick?.other === 'string' ? pick.other : null;

    if (letters.length > 0 || (other ?? '') !== '') {
      picks[question.slug] = { letters, other };
    }
  }

  const step = steps.some((one) => one.question.slug === kept.draft.step) ? kept.draft.step : null;

  const reopened = steps[0]?.state === 'dismissed';

  return Object.keys(picks).length === 0 && step === null && !reopened ? undefined : { step, picks, ...(reopened ? { reopened } : {}) };
}

/** Keeps a card's draft for a session, or with null drops it; `over` is the server's draft an edit was made on. */
export function keepCardDraft(sessionId: string, card: LedgerCard, draft: CardDraft | null, over?: CardDraft): void {
  const others = keptCards().filter((one) => one.sessionId !== sessionId || one.card !== card.key);

  device.writeJson(CARD_DRAFTS, draft === null ? others : [...others, { sessionId, card: card.key, asks: cardAsks(card), draft, ...(over === undefined ? {} : { over: sameDraft(over) }) }].slice(-CARD_DRAFTS_KEPT));
}

/** Drops the card drafts kept for a session but those of the cards `open` names. */
export function keepOpenCardDrafts(sessionId: string, open: ReadonlySet<string>): void {
  const all = keptCards();
  const left = all.filter((one) => one.sessionId !== sessionId || open.has(one.card));

  if (left.length !== all.length) {
    device.writeJson(CARD_DRAFTS, left);
  }
}
