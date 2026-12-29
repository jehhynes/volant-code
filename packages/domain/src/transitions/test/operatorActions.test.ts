import { describe, expect, it } from 'vitest';
import { UNSNOOZED } from '../domain.js';
import { comment, customize, operatorActionLine, restore, snooze } from '../operatorActions.js';
import type { CustomizeRecords } from '../operatorActions.js';
import { timeAt } from '@volant/shared/time';

// The transitions run on records built here: no store, no settings, no rig.

const NOW = 1_000_000_000;
const HOUR = 3_600_000;

describe('snooze and restore', () => {
  it('snoozes the ticket until a time or indefinitely', () => {
    expect(snooze({ ticket: { id: 7 } }, { type: 'snooze', ticketId: 7, until: NOW + HOUR }, NOW)).toEqual({
      changes: { ticket: { id: 7, patch: { snoozed: true, snoozedUntil: NOW + HOUR } } },
      fact: { type: 'snoozed', until: NOW + HOUR },
    });
    expect(snooze({ ticket: { id: 7 } }, { type: 'snooze', ticketId: 7, until: null }, NOW)).toEqual({
      changes: { ticket: { id: 7, patch: { snoozed: true, snoozedUntil: null } } },
      fact: { type: 'snoozed', until: null },
    });
  });

  it('refuses a wake time that has passed before an unknown ticket, and an unknown ticket', () => {
    expect(snooze({ ticket: null }, { type: 'snooze', ticketId: 9, until: NOW }, NOW)).toEqual({ refused: 'The snooze time has passed.' });
    expect(snooze({ ticket: null }, { type: 'snooze', ticketId: 9, until: null }, NOW)).toEqual({ refused: 'This environment does not have this ticket.' });
  });

  it('restores a ticket by clearing its snooze, and refuses an unknown ticket', () => {
    expect(restore({ ticket: { id: 7 } }, { type: 'restore', ticketId: 7 })).toEqual({ changes: { ticket: { id: 7, patch: UNSNOOZED } }, fact: { type: 'unsnoozed' } });
    expect(UNSNOOZED).toEqual({ snoozed: false, snoozedUntil: null });
    expect(restore({ ticket: null }, { type: 'restore', ticketId: 9 })).toEqual({ refused: 'This environment does not have this ticket.' });
  });
});

describe('comment', () => {
  it('adds the trimmed text at the event time', () => {
    expect(comment({ item: { id: 3 } }, { type: 'comment', workItemId: 3, text: '  Waiting on Ada.\nAsk again Monday.\n' }, NOW)).toEqual({
      changes: { comment: { workItemId: 3, at: NOW, text: 'Waiting on Ada.\nAsk again Monday.' } },
      fact: { type: 'commented', text: 'Waiting on Ada.\nAsk again Monday.' },
    });
  });

  it('refuses an unknown work item before a blank comment, and a blank comment', () => {
    expect(comment({ item: null }, { type: 'comment', workItemId: 9, text: ' ' }, NOW)).toEqual({ refused: 'Unknown work item 9.' });
    expect(comment({ item: { id: 3 } }, { type: 'comment', workItemId: 3, text: ' \n\t' }, NOW)).toEqual({ refused: 'The comment is empty.' });
  });
});

describe('History', () => {
  it('words a snooze with its end against now, saying the snooze it set', () => {
    expect(operatorActionLine({ type: 'snoozed', until: NOW + HOUR }, NOW)).toEqual({
      category: 'you',
      icon: 'bell-slash',
      text: `You snoozed the ticket until ${timeAt(NOW + HOUR, NOW)}`,
      tone: 'accent',
      says: ['snoozed'],
    });
    expect(operatorActionLine({ type: 'snoozed', until: null }, NOW)).toMatchObject({ text: 'You snoozed the ticket indefinitely' });
    expect(operatorActionLine({ type: 'unsnoozed' }, NOW)).toEqual({ category: 'you', icon: 'bell', text: 'You unsnoozed the ticket', tone: 'accent', says: ['snoozed'] });
  });

  it("words a comment with its text, and the moves in Ready for review an earlier server recorded", () => {
    expect(operatorActionLine({ type: 'commented', text: 'Waiting on Ada.' }, NOW)).toEqual({ category: 'you', icon: 'comment', text: 'You commented', detail: 'Waiting on Ada.', tone: 'accent' });
    expect(operatorActionLine({ type: 'moved' }, NOW)).toEqual({ category: 'you', icon: 'list-ordered', text: 'You moved the work item in "Ready for review"', tone: 'accent' });
    expect(operatorActionLine({ type: 'position-reset' }, NOW)).toEqual({ category: 'you', icon: 'list-ordered', text: 'You reset the work item\'s position in "Ready for review"', tone: 'accent' });
  });

  it('words a rename with the name, and a cleared name, each saying the name it changed', () => {
    expect(operatorActionLine({ type: 'renamed', name: 'Inbox badge' }, NOW)).toEqual({ category: 'you', icon: 'edit', text: 'You renamed the work item', detail: 'Inbox badge', tone: 'accent', says: ['name'] });
    expect(operatorActionLine({ type: 'renamed', name: null }, NOW)).toEqual({ category: 'you', icon: 'edit', text: 'You cleared the work item\'s name', tone: 'accent', says: ['name'] });
  });
});

describe('customize', () => {
  const plain: NonNullable<CustomizeRecords['item']> = { id: 3, name: null, icon: null, letter: null, color: null, pinnedAt: null };
  const icons = new Set(['rocket', 'bug']);
  const records = (item: Partial<typeof plain> = {}, pinnedElsewhere = 0): CustomizeRecords => ({ item: { ...plain, ...item }, ticket: { title: 'Badge counts archived threads' }, pinnedElsewhere, isIcon: (name: string) => icons.has(name) });
  const event = (fields: Omit<Parameters<typeof customize>[1], 'type' | 'workItemId'>) => ({ type: 'customize' as const, workItemId: 3, ...fields });

  it('names the work item with the trimmed name', () => {
    expect(customize(records(), event({ name: '  Inbox badge ' }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { name: 'Inbox badge' } } }, fact: { type: 'customized', name: 'Inbox badge' } });
  });

  it("clears the name for null, a blank name, or the ticket's own title", () => {
    for (const name of [null, ' \t ', ' Badge counts archived threads ']) {
      expect(customize(records({ name: 'Mine' }), event({ name }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { name: null } } }, fact: { type: 'customized', name: null } });
    }
  });

  it('takes 120 characters and refuses 121, a name of several lines, and an unknown work item', () => {
    expect(customize(records(), event({ name: 'x'.repeat(120) }), NOW)).toMatchObject({ changes: { workItem: { patch: { name: 'x'.repeat(120) } } } });
    expect(customize(records(), event({ name: 'x'.repeat(121) }), NOW)).toEqual({ refused: 'The name can have at most 120 characters.' });
    expect(customize(records(), event({ name: 'One\r\nTwo' }), NOW)).toEqual({ refused: 'Write the name on one line.' });
    expect(customize({ ...records(), item: null, ticket: null }, { type: 'customize', workItemId: 9, name: 'Mine' }, NOW)).toEqual({ refused: 'Unknown work item 9.' });
  });

  it('sets an icon of the set and a tile color, clears them with null, and refuses an icon or color outside the lists', () => {
    expect(customize(records(), event({ icon: 'rocket', color: 'green' }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { icon: 'rocket', color: 'green' } } }, fact: { type: 'customized', icon: 'rocket', color: 'green' } });
    expect(customize(records({ icon: 'rocket', color: 'green' }), event({ icon: null, color: null }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { icon: null, color: null } } }, fact: { type: 'customized', icon: null, color: null } });
    expect(customize(records(), event({ icon: 'rocket-ship' }), NOW)).toEqual({ refused: 'There is no icon named rocket-ship.' });
    expect(customize(records(), event({ color: 'orange' }), NOW)).toEqual({ refused: 'Choose one of the offered colors.' });
  });

  it('sets a letter of up to two characters in capitals in place of the icon, and an icon in place of the letter', () => {
    expect(customize(records({ icon: 'rocket' }), event({ icon: null, letter: ' r ' }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { icon: null, letter: 'R' } } }, fact: { type: 'customized', icon: null, letter: 'R' } });
    expect(customize(records({ icon: 'rocket' }), event({ letter: 'v2x' }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { icon: null, letter: 'V2' } } }, fact: { type: 'customized', icon: null, letter: 'V2' } });
    expect(customize(records({ letter: 'R' }), event({ icon: 'bug' }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { icon: 'bug', letter: null } } }, fact: { type: 'customized', icon: 'bug', letter: null } });
    expect(customize(records({ letter: 'R' }), event({ letter: '  ' }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { letter: null } } }, fact: { type: 'customized', letter: null } });
    expect(customize(records({ letter: 'R' }), event({ letter: 'r' }), NOW)).toEqual({ refused: 'Nothing to change.' });
    expect(customize(records(), event({ icon: 'bug', letter: 'R' }), NOW)).toEqual({ refused: 'Choose an icon or a letter, not both.' });
  });

  it('changes only the fields given that differ, and refuses when nothing would change', () => {
    expect(customize(records({ name: 'Inbox badge', icon: 'bug' }), event({ name: 'Inbox badge', icon: 'rocket', color: null }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { icon: 'rocket' } } }, fact: { type: 'customized', icon: 'rocket' } });
    expect(customize(records({ icon: 'bug', pinnedAt: NOW - HOUR }), event({ icon: 'bug', pinned: true }), NOW)).toEqual({ refused: 'Nothing to change.' });
  });

  it('pins at the time it pins, unpins, and refuses a pin past five, while a pinned work item keeps its pin', () => {
    expect(customize(records({ icon: 'bug' }, 4), event({ pinned: true }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { pinnedAt: NOW } } }, fact: { type: 'customized', pinned: true } });
    expect(customize(records({ pinnedAt: NOW - HOUR }), event({ pinned: false }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { pinnedAt: null } } }, fact: { type: 'customized', pinned: false } });
    expect(customize(records({}, 5), event({ pinned: true }), NOW)).toEqual({ refused: 'At most 5 work items can be pinned. First unpin a work item.' });
    expect(customize(records({ letter: 'R', pinnedAt: NOW - HOUR }, 5), event({ name: 'Mine', pinned: true }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { name: 'Mine' } } }, fact: { type: 'customized', name: 'Mine' } });
  });

  it('pins only a work item that has or takes an icon or a letter, and unpins one without', () => {
    const needsTile = { refused: 'Choose an icon or a letter to pin a work item.' };

    expect(customize(records({ color: 'green' }), event({ pinned: true }), NOW)).toEqual(needsTile);
    expect(customize(records({ icon: 'bug', pinnedAt: NOW - HOUR }), event({ icon: null }), NOW)).toEqual(needsTile);
    expect(customize(records({ letter: 'R', pinnedAt: NOW - HOUR }), event({ letter: '' }), NOW)).toEqual(needsTile);
    expect(customize(records({ pinnedAt: NOW - HOUR }), event({ name: 'Mine' }), NOW)).toEqual(needsTile);
    expect(customize(records(), event({ icon: 'rocket', color: 'green', pinned: true }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { icon: 'rocket', color: 'green', pinnedAt: NOW } } }, fact: { type: 'customized', icon: 'rocket', color: 'green', pinned: true } });
    expect(customize(records(), event({ letter: 'ab', pinned: true }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { letter: 'AB', pinnedAt: NOW } } }, fact: { type: 'customized', letter: 'AB', pinned: true } });
    expect(customize(records({ pinnedAt: NOW - HOUR }), event({ pinned: false }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { pinnedAt: null } } }, fact: { type: 'customized', pinned: false } });
    expect(customize(records({ icon: 'bug', pinnedAt: NOW - HOUR }), event({ icon: null, pinned: false }), NOW)).toEqual({ changes: { workItem: { id: 3, patch: { icon: null, pinnedAt: null } } }, fact: { type: 'customized', icon: null, pinned: false } });
  });

  it('words a pin or a name alone in their own words, and anything more as what it set', () => {
    expect(operatorActionLine({ type: 'customized', pinned: true }, NOW)).toEqual({ category: 'you', icon: 'pinned', text: 'You pinned the work item', tone: 'accent' });
    expect(operatorActionLine({ type: 'customized', pinned: false }, NOW)).toEqual({ category: 'you', icon: 'pin', text: 'You unpinned the work item', tone: 'accent' });
    expect(operatorActionLine({ type: 'customized', name: 'Inbox badge' }, NOW)).toEqual({ category: 'you', icon: 'edit', text: 'You renamed the work item', detail: 'Inbox badge', tone: 'accent', says: ['name'] });
    expect(operatorActionLine({ type: 'customized', name: null, icon: 'rocket', color: null, pinned: true }, NOW)).toEqual({ category: 'you', icon: 'symbol-color', text: 'You customized the work item', detail: 'Name: none · Icon: rocket · Color: none · Pinned', tone: 'accent', says: ['name', 'icon', 'color'] });
    expect(operatorActionLine({ type: 'customized', icon: null, letter: 'R' }, NOW)).toEqual({ category: 'you', icon: 'symbol-color', text: 'You customized the work item', detail: 'Icon: none · Letter: R', tone: 'accent', says: ['icon', 'letter'] });
  });
});
