import { describe, expect, it } from 'vitest';
import { storedFact } from '../facts.js';
import type { HistoryFact } from '../facts.js';

const failed = (detail: string | null) => ({ sessionId: 's1', workItemId: 1, state: ['running', 'failed'] as ['running', 'failed'], detail: [null, detail] as [null, string | null] });

describe('storedFact', () => {
  it("reads a marker's failed rate_limit turn an older build stored without a limit as a limit with no reset time", () => {
    const legacy: HistoryFact = { type: 'observed', from: 'marker', limit: null, sessions: [failed('rate_limit')] };

    expect(storedFact(legacy)).toEqual({ ...legacy, limit: { resetsAt: null, cli: false } });
  });

  it('leaves every other fact as stored: a limit already read, a roster read, another failure and another kind of fact', () => {
    const facts: HistoryFact[] = [
      { type: 'observed', from: 'marker', limit: { resetsAt: 5_000, cli: true }, sessions: [failed('rate_limit')] },
      { type: 'observed', from: 'roster', limit: null, sessions: [failed('rate_limit')] },
      { type: 'observed', from: 'marker', limit: null, sessions: [failed('API Error: 500')] },
      // A current build's failed turn its provider read no limit for is a failure.
      { type: 'observed', from: 'marker', limit: null, readings: true, sessions: [failed('rate_limit')] },
      { type: 'session-started' },
    ];

    for (const fact of facts) {
      expect(storedFact(fact)).toBe(fact);
    }
  });
});
