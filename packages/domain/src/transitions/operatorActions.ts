import { NOTHING_TO_CHANGE, PIN_LIMIT, UNSNOOZED } from './domain.js';
import type { Outcome } from './domain.js';
import type { HistoryLine } from './historyLine.js';
import type { Comment, Ticket, WorkItem } from '../model.js';
import { timeAt } from '@volant/shared/time';
import { isTileColor, MAX_PINNED, tileLetter } from '@volant/shared/list/workLook';
import type { TileColor } from '@volant/shared/list/workLook';
import { english } from '@volant/shared/language/texts';

/**
 * The operator's own actions on tickets and work items: snooze, restore, comment and customize.
 * Each transition takes the records it declares and the event, and returns a refusal or the changes the caller writes in the event's
 * transaction.
 */

/** Snoozes the ticket until `until`, or indefinitely when null. */
export type SnoozeEvent = { type: 'snooze'; ticketId: number; until: number | null };
export type RestoreEvent = { type: 'restore'; ticketId: number };
/** Adds the operator's comment to a work item. */
export type CommentEvent = { type: 'comment'; workItemId: number; text: string };
/**
 * Customizes a work item: its name, shown in place of its ticket's title, its tile's icon or letter and its color, null clearing each, and
 * whether it is pinned to the side bar. A field left out stays as it is.
 */
export type CustomizeEvent = { type: 'customize'; workItemId: number; name?: string | null; icon?: string | null; letter?: string | null; color?: string | null; pinned?: boolean };
export type OperatorActionEvent = SnoozeEvent | RestoreEvent | CommentEvent | CustomizeEvent;

/** The longest name a work item takes. */
export const MAX_NAME_CHARS = 120;

/**
 * What an operator action records in History. `moved` and `position-reset` are the facts of Ready for review's hand order, which
 * History still shows for the moves an earlier server recorded.
 */
export type OperatorActionFact =
  | { type: 'snoozed'; until: number | null }
  | { type: 'unsnoozed' }
  | { type: 'commented'; text: string }
  /** `name` null when the name was cleared; recorded by servers before Customize. */
  | { type: 'renamed'; name: string | null }
  /** What a Customize changed, each field only when it changed: null when cleared. */
  | { type: 'customized'; name?: string | null; icon?: string | null; letter?: string | null; color?: TileColor | null; pinned?: boolean }
  | { type: 'moved' }
  | { type: 'position-reset' };

/** A note's History entry; `now` words the snooze's end. */
export function operatorActionLine(fact: OperatorActionFact, now: number): HistoryLine {
  const you = { category: 'you', tone: 'accent' } as const;

  switch (fact.type) {
    case 'snoozed':
      return { ...you, icon: 'bell-slash', text: fact.until === null ? english.t('history.youSnoozedIndefinitely.event') : english.t('history.youSnoozedUntil.event', { time: timeAt(fact.until, now) }), says: ['snoozed'] };
    case 'unsnoozed':
      return { ...you, icon: 'bell', text: english.t('history.youUnsnoozed.event'), says: ['snoozed'] };
    case 'commented':
      // A refused comment's text is blank.
      return { ...you, icon: 'comment', text: english.t('history.youCommented.event'), detail: fact.text === '' ? null : fact.text };
    case 'renamed':
      return fact.name === null ? { ...you, icon: 'edit', text: english.t('history.youClearedName.event'), says: ['name'] } : { ...you, icon: 'edit', text: english.t('history.youRenamed.event'), detail: fact.name, says: ['name'] };
    case 'customized':
      return customizedLine(fact);
    case 'moved':
      return { ...you, icon: 'list-ordered', text: english.t('history.youMoved.event') };
    case 'position-reset':
      return { ...you, icon: 'list-ordered', text: english.t('history.youResetPosition.event') };
  }
}

/**
 * A Customize's History entry: a pin or a name alone in their own words, else what it set, as `Name: Release 4.2 · Icon: rocket · Pinned`.
 */
function customizedLine(fact: Extract<OperatorActionFact, { type: 'customized' }>): HistoryLine {
  const you = { category: 'you', tone: 'accent' } as const;
  const { type: _type, ...changed } = fact;
  const fields = Object.keys(changed);

  if (fields.length === 1 && fact.pinned !== undefined) {
    return { ...you, icon: fact.pinned ? 'pinned' : 'pin', text: fact.pinned ? english.t('history.youPinned.event') : english.t('history.youUnpinned.event') };
  }

  if (fields.length === 1 && fact.name !== undefined) {
    return operatorActionLine({ type: 'renamed', name: fact.name }, 0);
  }

  const set = (label: string, value: string | null | undefined): string[] => (value === undefined ? [] : [english.t('history.customizedField.event', { field: label, value: value ?? english.t('history.customizedNone.event') })]);
  const detail = [...set(english.t('history.name.label'), fact.name), ...set(english.t('common.icon.label'), fact.icon), ...set(english.t('history.letter.label'), fact.letter), ...set(english.t('history.color.label'), fact.color), ...(fact.pinned === undefined ? [] : [fact.pinned ? english.t('history.customizedPinned.event') : english.t('history.customizedUnpinned.event')])].join(' · ');

  return { ...you, icon: 'symbol-color', text: english.t('history.youCustomized.event'), detail, says: fields.filter((field) => field !== 'pinned') };
}

/** The event's ticket, or null when it does not exist. */
export interface TicketRecords {
  ticket: Pick<Ticket, 'id'> | null;
}

export interface TicketChanges {
  ticket: { id: number; patch: Pick<Ticket, 'snoozed' | 'snoozedUntil'> };
}

function text(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function unknownTicket(ticketId: number): { refused: string } {
  return { refused: `Unknown ticket ${ticketId}.` };
}

/** local only; a snoozed ticket gets no automatic triage or start until `until` passes, or until restored when `until` is null. */
export function snooze({ ticket }: TicketRecords, event: SnoozeEvent, now: number): Outcome<TicketChanges, OperatorActionFact> {
  if (event.until !== null && event.until <= now) {
    return { refused: 'The snooze time has passed.' };
  }

  if (ticket === null) {
    return unknownTicket(event.ticketId);
  }

  return { changes: { ticket: { id: ticket.id, patch: { snoozed: true, snoozedUntil: event.until } } }, fact: { type: 'snoozed', until: event.until } };
}

export function restore({ ticket }: TicketRecords, event: RestoreEvent): Outcome<TicketChanges, OperatorActionFact> {
  return ticket === null ? unknownTicket(event.ticketId) : { changes: { ticket: { id: ticket.id, patch: UNSNOOZED } }, fact: { type: 'unsnoozed' } };
}

/** local only; any work item, open or done, takes a comment. */
export function comment({ item }: { item: Pick<WorkItem, 'id'> | null }, event: CommentEvent, now: number): Outcome<{ comment: Omit<Comment, 'id'> }, OperatorActionFact> {
  if (item === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const body = text(event.text);

  return body === null ? { refused: 'The comment is empty.' } : { changes: { comment: { workItemId: item.id, at: now, text: body } }, fact: { type: 'commented', text: body } };
}

/** Why Customize refuses a pinned work item with neither icon nor letter. */
export const PIN_NEEDS_TILE = 'Choose an icon or a letter to pin a work item.';

/** What Customize changes on a work item. */
export type Look = Pick<WorkItem, 'name' | 'icon' | 'letter' | 'color' | 'pinnedAt'>;

/** What Customize reads: the work item and its ticket, or null when it does not exist, how many other work items are pinned, and the icons it takes. */
export interface CustomizeRecords {
  item: (Pick<WorkItem, 'id'> & Look) | null;
  ticket: Pick<Ticket, 'title'> | null;
  /** How many work items other than this one are pinned. */
  pinnedElsewhere: number;
  isIcon(name: string): boolean;
}

/**
 * The name a work item takes: trimmed, one line, up to `MAX_NAME_CHARS`; null for a blank name, or one that repeats the ticket's title, so the
 * ticket's title shows and follows the source again.
 */
function nameOf(typed: string | null, title: string): { name: string | null } | { refused: string } {
  const name = typed?.trim() ?? '';

  if (/[\r\n]/.test(name)) {
    return { refused: 'Write the name on one line.' };
  }

  if (name.length > MAX_NAME_CHARS) {
    return { refused: `Keep the name to ${MAX_NAME_CHARS} characters.` };
  }

  return { name: name === '' || name === title ? null : name };
}

/**
 * local only; any work item, open or done, takes a name (`nameOf`), one of the icons or a letter (`tileLetter`), one of the tile colors and a
 * pin, which the side bar shows in the order pinned. An icon clears the letter and a letter the icon. A pin stays until the operator unpins it; up to `MAX_PINNED` work items are pinned at once, each with an icon or a
 * letter. Refused when nothing would change.
 */
export function customize({ item, ticket, pinnedElsewhere, isIcon }: CustomizeRecords, event: CustomizeEvent, now: number): Outcome<{ workItem: { id: number; patch: Partial<Look> } }, OperatorActionFact> {
  if (item === null || ticket === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const patch: Partial<Look> = {};
  const fact: Extract<OperatorActionFact, { type: 'customized' }> = { type: 'customized' };

  if (event.name !== undefined) {
    const named = nameOf(event.name, ticket.title);

    if ('refused' in named) {
      return named;
    }

    if (named.name !== (item.name ?? null)) {
      patch.name = fact.name = named.name;
    }
  }

  let icon = item.icon ?? null;
  let letter = item.letter ?? null;

  if (event.icon !== undefined) {
    if (event.icon !== null && event.icon !== icon && !isIcon(event.icon)) {
      return { refused: `There is no icon named ${event.icon}.` };
    }

    icon = event.icon;
    letter = icon === null ? letter : null;
  }

  if (event.letter !== undefined) {
    const typed = event.letter === null ? null : tileLetter(event.letter) || null;

    if (typed !== null && event.icon != null) {
      return { refused: 'Choose an icon or a letter, not both.' };
    }

    letter = typed;
    icon = typed === null ? icon : null;
  }

  if (icon !== (item.icon ?? null)) {
    patch.icon = fact.icon = icon;
  }

  if (letter !== (item.letter ?? null)) {
    patch.letter = fact.letter = letter;
  }

  if (event.color !== undefined && event.color !== (item.color ?? null)) {
    if (event.color !== null && !isTileColor(event.color)) {
      return { refused: 'Choose one of the offered colors.' };
    }

    patch.color = fact.color = event.color;
  }

  if (event.pinned !== undefined && event.pinned !== (item.pinnedAt != null)) {
    if (event.pinned && pinnedElsewhere >= MAX_PINNED) {
      return { refused: PIN_LIMIT };
    }

    patch.pinnedAt = event.pinned ? now : null;
    fact.pinned = event.pinned;
  }

  // The icon strip shows a pinned work item by its tile alone.
  if ((event.pinned ?? item.pinnedAt != null) && icon === null && letter === null) {
    return { refused: PIN_NEEDS_TILE };
  }

  return Object.keys(patch).length === 0 ? { refused: NOTHING_TO_CHANGE } : { changes: { workItem: { id: item.id, patch } }, fact };
}
