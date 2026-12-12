// The unsent text kept on this device over a reload: each work item's reply, whether dictated words are in it, its drafts of other kinds, and
// each question card's draft. A device that refuses a write keeps the text for this page only. A work item's drafts are kept by its key, its
// environment's ID with its own (`itemKey`), so equal IDs of two environments keep their own; a pool ticket's by its environment's and
// ticket's IDs; the list header's New session by its project, whose environment is one of its fields.
import { cardSteps } from '@volant/shared/conversation/questions';
import type { CardDraft, CardPick, LedgerCard } from '@volant/shared/routes/questionRoutes';
import { device } from '../shell/deviceStorage.js';

/** Where the page keeps each work item's reply. */
const DRAFTS = 'volant.drafts';
/** Where the page keeps the work items whose reply holds dictated words. */
const DICTATED = 'volant.dictated';
/** Where the page keeps the drafts of every kind but the reply, by owner, then kind. */
export const COMPOSER_DRAFTS = 'volant.composerDrafts';
/** Where an older page kept New session in this work item…'s draft, by work item, with its harness and opId. */
const OLD_NEW_DRAFTS = 'volant.newDrafts';

/**
 * The kinds of composer draft: a work item's reply, start, New session in this work item…, Continue in another harness and Change start…, and
 * the list header's New session of a project, which has no work item yet.
 */
export type DraftKind = 'reply' | 'start' | 'new-session' | 'continue' | 'change-start' | 'project-session';
/**
 * What a composer draft is for: a work item's, by its key (`itemKey`); a pool ticket's start, by its environment's and ticket's IDs (`itemKey`); or
 * the list header's New session of a project, by the project's key.
 */
export type DraftTarget =
  | { readonly item: string; readonly kind: 'reply' | 'start' | 'new-session' | 'continue' | 'change-start' }
  | { readonly ticket: string; readonly kind: 'start' }
  | { readonly project: string; readonly kind: 'project-session' };

/** A composer draft of a kind other than the reply, as kept. */
export interface KeptDraft {
  /** The box's text: the guidance, the first message or Continue's note. */
  readonly text: string;
  /** Whether the text holds dictated words, so it goes as dictated. */
  readonly dictated: boolean;
  /** A start's edited prompt, kept apart from the guidance; null while the start follows its playbook's prompt. */
  readonly prompt: string | null;
  /** The operation ID its send keeps across retries and reloads, so the server acts once. */
  readonly opId: string;
  /** The kind's choices kept with it, such as New session in this work item…'s harness and model; a start keeps none (`DraftKindSpec.fields`). */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Whether a send is on its way or went with no answer, so it shows read-only until a send with its opId settles it. */
  readonly sent: boolean;
}

/** An owner's drafts as kept: each kind's, and the kind shown last, which shows again when the owner does. */
export interface KeptOwner {
  open?: DraftKind;
  drafts: Partial<Record<DraftKind, KeptDraft>>;
}

const KINDS: readonly DraftKind[] = ['start', 'new-session', 'continue', 'change-start', 'project-session'];
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The key an owner's drafts are kept by: a work item's key as it is, as its reply, files and sends are kept by it. */
export function ownerKey(target: DraftTarget): string {
  return 'item' in target ? target.item : 'ticket' in target ? `ticket:${target.ticket}` : `project:${target.project}`;
}

/** A kept draft read back; undefined for a malformed one. */
const draftFrom = (one: unknown): KeptDraft | undefined =>
  isRecord(one) && typeof one['text'] === 'string' && typeof one['opId'] === 'string'
    ? {
        text: one['text'],
        dictated: one['dictated'] === true,
        prompt: typeof one['prompt'] === 'string' ? one['prompt'] : null,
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

/**
 * Moves New session in this work item…'s drafts an older page kept into the composer's drafts, each shown again with its work item, its harness
 * kept as `provider` before harnesses were named so; a draft kept already stays. The old key goes only once the move is written.
 */
function moveOldNewDrafts(all: Record<string, unknown>): void {
  const old = device.readJson(OLD_NEW_DRAFTS);

  if (old === undefined) {
    return;
  }

  for (const [key, one] of Object.entries(isRecord(old) ? old : {})) {
    const harness = isRecord(one) ? (one['harness'] ?? one['provider']) : undefined;
    const owner = ownerFrom(all[key]);

    if (!isRecord(one) || typeof harness !== 'string' || typeof one['text'] !== 'string' || typeof one['opId'] !== 'string' || owner.drafts['new-session'] !== undefined) {
      continue;
    }

    const fields = { harness, model: typeof one['model'] === 'string' ? one['model'] : '', otherModel: typeof one['otherModel'] === 'string' ? one['otherModel'] : '', mode: one['mode'] === 'terminal' || one['mode'] === 'structured' ? one['mode'] : '' };

    owner.drafts['new-session'] = { text: one['text'], dictated: false, prompt: null, opId: one['opId'], fields, sent: false };
    owner.open ??= 'new-session';
    all[key] = owner;
  }

  if (device.writeJson(COMPOSER_DRAFTS, all)) {
    device.remove(OLD_NEW_DRAFTS);
  }
}

/** Every owner's drafts kept, after moving what an older page kept. */
const owners = (): Record<string, unknown> => {
  const kept = device.readJson(COMPOSER_DRAFTS);
  const all = isRecord(kept) ? kept : {};

  moveOldNewDrafts(all);
  return all;
};
const write = (all: Record<string, unknown>, key: string, owner: KeptOwner): void => {
  if (Object.keys(owner.drafts).length === 0) {
    delete all[key];
  } else {
    all[key] = owner;
  }

  device.writeJson(COMPOSER_DRAFTS, all);
};

/** The draft kept for a target of a kind other than the reply; undefined for none or a malformed one. */
export function keptDraft(target: DraftTarget): KeptDraft | undefined {
  return ownerFrom(owners()[ownerKey(target)]).drafts[target.kind];
}

/** Keeps a target's draft of a kind other than the reply, or with null drops it. */
export function keepKindDraft(target: DraftTarget, draft: KeptDraft | null): void {
  const all = owners();
  const key = ownerKey(target);
  const owner = ownerFrom(all[key]);

  if (draft === null) {
    delete owner.drafts[target.kind];

    if (owner.open === target.kind) {
      delete owner.open;
    }
  } else {
    owner.drafts[target.kind] = { text: draft.text, dictated: draft.dictated, prompt: draft.prompt, opId: draft.opId, fields: draft.fields, sent: draft.sent };
  }

  write(all, key, owner);
}

/** The kind an owner (`ownerKey`) showed last, which shows again when it does; undefined for the reply. */
export function openKind(owner: string): DraftKind | undefined {
  return ownerFrom(owners()[owner]).open;
}

/** Marks the kind an owner (`ownerKey`) shows, so it shows again when the owner does; undefined for the reply. */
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
  return { text: '', dictated: false, prompt: null, opId, fields: {}, sent: false };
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
