import { describe, expect, it } from 'vitest';
import type { ConversationMessage } from '../conversation.js';
import { deliveryPatch } from '../delivery.js';

const typed = (patch: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: 'm-1',
  sessionId: 's1',
  workItemId: 1,
  at: 1_000,
  origin: 'typed',
  text: 'Fix the build',
  transcriptUuid: null,
  provisional: true,
  withdrawn: false,
  ord: 1,
  delivery: 'open',
  error: null,
  opId: 'op-1',
  pastedAt: 1_000,
  ...patch,
});

describe('deliveryPatch', () => {
  it("sends a message its agent accepted, unless it is already sent or its transcript line confirmed it", () => {
    expect(deliveryPatch(typed(), 's1', { kind: 'accepted' })).toEqual({ patch: { delivery: 'sent', error: null }, place: false });
    expect(deliveryPatch(typed({ delivery: 'uncertain', error: 'No answer.' }), 's1', { kind: 'accepted' })).toEqual({ patch: { delivery: 'sent', error: null }, place: false });
    expect(deliveryPatch(typed({ delivery: 'sent' }), 's1', { kind: 'accepted' })).toBeNull();
    expect(deliveryPatch(typed({ delivery: 'unconfirmed', transcriptUuid: 'u-1' }), 's1', { kind: 'accepted' })).toBeNull();
  });

  it('confirms and places a message by its transcript line, keeps a queued one waiting last, and unconfirms only a sent one', () => {
    expect(deliveryPatch(typed({ delivery: 'unconfirmed' }), 's1', { kind: 'transcript', at: 2_000, transcriptUuid: 'u-1' })).toEqual({
      patch: { at: 2_000, transcriptUuid: 'u-1', provisional: false, delivery: 'sent', error: null },
      place: true,
    });
    expect(deliveryPatch(typed({ delivery: 'unconfirmed', provisional: false }), 's1', { kind: 'queued' })).toEqual({ patch: { delivery: 'sent', error: null, provisional: true }, place: false });
    expect(deliveryPatch(typed({ delivery: 'sent' }), 's1', { kind: 'queued' })).toBeNull();
    expect(deliveryPatch(typed({ delivery: 'sent' }), 's1', { kind: 'unconfirmed', error: 'Not seen.' })).toEqual({ patch: { delivery: 'unconfirmed', error: 'Not seen.', provisional: false }, place: false });
    expect(deliveryPatch(typed({ delivery: 'open' }), 's1', { kind: 'unconfirmed', error: 'Not seen.' })).toBeNull();
  });

  it("settles the send's own outcome as sent or uncertain, never over a message already sent, and drops the paste time of one whose session moved", () => {
    expect(deliveryPatch(typed(), 's1', { kind: 'sent' })).toEqual({ patch: { delivery: 'sent', error: null }, place: false });
    expect(deliveryPatch(typed(), 's1', { kind: 'uncertain', error: 'No answer.' })).toEqual({ patch: { delivery: 'uncertain', error: 'No answer.' }, place: false });
    expect(deliveryPatch(typed({ delivery: 'sent' }), 's1', { kind: 'uncertain', error: 'No answer.' })).toBeNull();
    expect(deliveryPatch(typed({ delivery: 'sent' }), 's1', { kind: 'unconfirmed', error: 'Not seen.', moved: true })).toEqual({
      patch: { delivery: 'unconfirmed', error: 'Not seen.', provisional: false, pastedAt: null },
      place: false,
    });
  });

  it('changes nothing for the transcript line that already confirmed the message', () => {
    const confirmed = typed({ delivery: 'sent', provisional: false, transcriptUuid: 'u-1', at: 2_000 });

    expect(deliveryPatch(confirmed, 's1', { kind: 'transcript', at: 2_000, transcriptUuid: 'u-1' })).toBeNull();
    expect(deliveryPatch(confirmed, 's1', { kind: 'transcript', at: 3_000, transcriptUuid: 'u-2' })).toMatchObject({ place: true });
  });

  it("changes nothing for a report that names another session's message", () => {
    for (const evidence of [{ kind: 'accepted' }, { kind: 'queued' }, { kind: 'transcript', at: 2_000, transcriptUuid: 'u-1' }] as const) {
      expect(deliveryPatch(typed(), 's2', evidence)).toBeNull();
    }
  });
});
