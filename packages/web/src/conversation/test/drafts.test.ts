import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerCard } from '@volant/shared/routes/questionRoutes';
import { questionsOf, reply } from '../../test/pageFixtures.js';
import { COMPOSER_DRAFTS, draftOf, emptyDraft, keepCardDraft, keepDraft, keepKindDraft, keepOpenCardDrafts, keepOpenKind, keptCardDraft, keptDraft, openKind } from '../drafts.js';
import type { KeptDraft } from '../drafts.js';

/** The card of a reply asking `opening`, as the server's questions give it. */
const cardOf = (id: string, opening: string): LedgerCard => questionsOf([reply(id, 2, { opening })]).cards[0]!;

const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';

describe('card drafts kept on the device', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('gives back only the open questions\' picks with letters their options have, and a step that is open', () => {
    const card = cardOf('r1', asked);

    keepCardDraft('s', card, { step: 'gone', picks: { 'port-choice': { letters: ['B', 'Z'], other: null }, 'keep-route': { letters: [], other: 'weekdays' }, gone: { letters: ['A'], other: null } } });

    expect(keptCardDraft('s', card)).toEqual({ step: null, picks: { 'port-choice': { letters: ['B'], other: null }, 'keep-route': { letters: [], other: 'weekdays' } } });
    expect(keptCardDraft('other-session', card)).toBeUndefined();
  });

  it("gives none to a card whose question's context or an option's description changed under the same key, slugs and labels", () => {
    const card = cardOf('r1', '1. Which port? {#port-choice}\n   Context one.\n   - A) 1 — the first\n   - B) 2');

    keepCardDraft('s', card, { step: null, picks: { 'port-choice': { letters: ['A'], other: null } } });
    expect(keptCardDraft('s', card)).toBeDefined();
    expect(keptCardDraft('s', cardOf('r1', '1. Which port? {#port-choice}\n   Context two.\n   - A) 1 — the first\n   - B) 2'))).toBeUndefined();
    expect(keptCardDraft('s', cardOf('r1', '1. Which port? {#port-choice}\n   Context one.\n   - A) 1 — another\n   - B) 2'))).toBeUndefined();
  });

  it('keeps 50 drafts, dropping the oldest, and drops those of cards no longer open', () => {
    const cards = Array.from({ length: 51 }, (_, at) => cardOf(`r${at}`, asked));

    for (const card of cards) {
      keepCardDraft('s', card, { step: null, picks: { 'port-choice': { letters: ['A'], other: null } } });
    }

    expect(keptCardDraft('s', cards[0]!)).toBeUndefined();
    expect(keptCardDraft('s', cards[1]!)).toBeDefined();

    keepOpenCardDrafts('s', new Set([cards[50]!.key]));
    expect(keptCardDraft('s', cards[1]!)).toBeUndefined();
    expect(keptCardDraft('s', cards[50]!)).toBeDefined();
  });

  it('reads malformed storage as nothing kept and never throws when storage refuses', () => {
    const card = cardOf('r1', asked);

    localStorage.setItem('volant.cardDrafts', '{not json');
    expect(keptCardDraft('s', card)).toBeUndefined();
    localStorage.setItem('volant.cardDrafts', JSON.stringify([{ sessionId: 's', card: card.key, asks: 'x', draft: null }, 7]));
    expect(keptCardDraft('s', card)).toBeUndefined();

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Refused', 'QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Refused', 'SecurityError');
    });
    expect(() => keepCardDraft('s', card, { step: null, picks: { 'port-choice': { letters: ['A'], other: null } } })).not.toThrow();
    expect(() => keepOpenCardDrafts('s', new Set())).not.toThrow();
    expect(keptCardDraft('s', card)).toBeUndefined();
  });
});

describe('composer drafts kept on the device', () => {
  beforeEach(() => localStorage.clear());

  const draft = (text: string, opId: string, change: Partial<KeptDraft> = {}): KeptDraft => ({ ...emptyDraft(opId), text, ...change });

  it("keeps each kind of an owner apart, and the same work item's ID in two environments apart, the reply in its own place", () => {
    keepDraft('env-a/7', 'A reply');
    keepKindDraft({ item: 'env-a/7', kind: 'continue' }, draft('A note for the new session', 'op-1'));
    keepKindDraft({ item: 'env-a/7', kind: 'start' }, draft('Guidance', 'op-2', { prompt: 'The edited prompt' }));
    keepKindDraft({ item: 'env-b/7', kind: 'start' }, draft('Elsewhere', 'op-3'));
    keepKindDraft({ ticket: 'env-a/7', kind: 'start' }, draft('For the pool ticket', 'op-4'));
    keepKindDraft({ project: 'acme', kind: 'project-session' }, draft('First message', 'op-5', { fields: { environment: 'env-b' } }));

    expect(draftOf('env-a/7')).toBe('A reply');
    expect(keptDraft({ item: 'env-a/7', kind: 'continue' })).toMatchObject({ text: 'A note for the new session', prompt: null });
    expect(keptDraft({ item: 'env-a/7', kind: 'start' })).toMatchObject({ text: 'Guidance', prompt: 'The edited prompt' });
    expect(keptDraft({ item: 'env-b/7', kind: 'start' })?.text).toBe('Elsewhere');
    expect(keptDraft({ ticket: 'env-a/7', kind: 'start' })?.text).toBe('For the pool ticket');
    expect(keptDraft({ project: 'acme', kind: 'project-session' })).toMatchObject({ text: 'First message', fields: { environment: 'env-b' } });
    expect(keptDraft({ item: 'env-a/7', kind: 'new-session' })).toBeUndefined();

    // Dropping one kind leaves the others, and the reply.
    keepKindDraft({ item: 'env-a/7', kind: 'start' }, null);
    expect(keptDraft({ item: 'env-a/7', kind: 'start' })).toBeUndefined();
    expect(keptDraft({ item: 'env-a/7', kind: 'continue' })?.text).toBe('A note for the new session');
    expect(draftOf('env-a/7')).toBe('A reply');
  });

  it('remembers the kind an owner shows, only while that kind has a draft', () => {
    keepKindDraft({ item: '7', kind: 'continue' }, draft('Note', 'op-1'));
    keepOpenKind('7', 'continue');
    expect(openKind('7')).toBe('continue');

    keepKindDraft({ item: '7', kind: 'continue' }, null);
    expect(openKind('7')).toBeUndefined();
    keepOpenKind('7', 'start');
    expect(openKind('7')).toBeUndefined();
  });

  it("moves New session in this work item…'s drafts an older page kept, its harness kept as provider, never over a draft kept since", () => {
    keepKindDraft({ item: '8', kind: 'new-session' }, draft('Kept since', 'op-new'));
    localStorage.setItem(
      'volant.newDrafts',
      JSON.stringify({ 7: { provider: 'codex', model: 'gpt-6', otherModel: '', mode: 'terminal', text: 'Fix it', opId: 'op-1' }, 8: { harness: 'claude', text: 'Older', opId: 'op-old' }, 9: { text: 'No harness' } }),
    );

    expect(keptDraft({ item: '7', kind: 'new-session' })).toEqual({ text: 'Fix it', dictated: false, prompt: null, opId: 'op-1', fields: { harness: 'codex', model: 'gpt-6', otherModel: '', mode: 'terminal' }, sent: false });
    expect(openKind('7')).toBe('new-session');
    expect(keptDraft({ item: '8', kind: 'new-session' })?.text).toBe('Kept since');
    expect(keptDraft({ item: '9', kind: 'new-session' })).toBeUndefined();
    expect(localStorage.getItem('volant.newDrafts')).toBeNull();
  });

  it('keeps the old drafts where they were while the device refuses the move', () => {
    const old = JSON.stringify({ 7: { harness: 'codex', text: 'Fix it', opId: 'op-1' } });

    localStorage.setItem('volant.newDrafts', old);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Refused', 'QuotaExceededError');
    });

    // Read for this page, kept where it was for the next.
    expect(keptDraft({ item: '7', kind: 'new-session' })?.text).toBe('Fix it');
    expect(localStorage.getItem('volant.newDrafts')).toBe(old);
    vi.restoreAllMocks();
  });

  it('reads a malformed draft as none', () => {
    localStorage.setItem(COMPOSER_DRAFTS, JSON.stringify({ 7: { open: 'start', drafts: { start: { text: 3, opId: 'op' }, continue: { text: 'Note' }, 'change-start': { text: 'Kept', opId: 'op-2', fields: [1] } } } }));

    expect(keptDraft({ item: '7', kind: 'start' })).toBeUndefined();
    expect(keptDraft({ item: '7', kind: 'continue' })).toBeUndefined();
    expect(keptDraft({ item: '7', kind: 'change-start' })).toEqual({ ...emptyDraft('op-2'), text: 'Kept' });
    expect(openKind('7')).toBeUndefined();
  });
});
