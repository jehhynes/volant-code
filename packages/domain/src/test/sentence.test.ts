import { describe, expect, it } from 'vitest';
import { endSentence, turnFailed } from '../sentence.js';

describe('sentences', () => {
  it('ends text with one full stop, keeping its own end mark', () => {
    expect(endSentence('GitHub did not answer')).toBe('GitHub did not answer.');
    expect(endSentence('GitHub did not answer.')).toBe('GitHub did not answer.');
    expect(endSentence('Stop!')).toBe('Stop!');
    expect(endSentence('Why?')).toBe('Why?');
  });

  it("words a failed turn's cause from its detail", () => {
    expect(turnFailed('rate_limit')).toBe('The turn failed: rate_limit.');
    expect(turnFailed('Codex reported a system error.')).toBe('The turn failed: Codex reported a system error.');
    expect(turnFailed(null)).toBe('The turn failed: unknown error.');
  });
});
