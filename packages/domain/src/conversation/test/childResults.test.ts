import { describe, expect, it } from 'vitest';
import { CHILD_STOPPED, frozenNow, RESULT_SETTLE_MS, resultMessage, undeliveredNote } from '../childResults.js';
import { QUESTION_CARD } from '../../list/group.js';

const result = { openedAt: 100 };
const child = (state: 'starting' | 'running' | 'waiting' | 'idle' | 'failed' | 'ended', stateAt: number, more: { stateDetail?: string | null; outcome?: 'done' | 'failed' | 'stopped' | 'opened' | null; outcomeDetail?: string | null } = {}) => ({
  state,
  stateAt,
  stateDetail: null,
  outcome: null,
  outcomeDetail: null,
  ...more,
});
const sent = (at: number, pastedAt: number | null = at) => ({ delivery: 'sent' as const, error: null, at, pastedAt });

describe('frozenNow', () => {
  it('freezes at a turn end a child stored as a question card, since a child asks its parent, and at the first turn end seen though a later turn runs', () => {
    expect(frozenNow(10_000, result, child('idle', 200, { stateDetail: QUESTION_CARD }), [])).toEqual({ outcome: 'done', cause: null });
    expect(frozenNow(10_000, result, child('running', 300), [], { at: 200, failed: null })).toEqual({ outcome: 'done', cause: null });
    expect(frozenNow(200 + RESULT_SETTLE_MS - 1, result, child('running', 300), [], { at: 200, failed: null })).toBeNull();
    expect(frozenNow(10_000, result, child('running', 300), [], { at: 200, failed: 'boom' })).toEqual({ outcome: 'failed', cause: 'The turn failed: boom.' });
  });

  it('runs from the start until the child is idle after it, a turn with background work staying a turn', () => {
    expect(frozenNow(10_000, result, child('starting', 100), [])).toBeNull();
    expect(frozenNow(10_000, result, child('running', 150, { stateDetail: 'turn ended with background tasks: 1 shell' }), [])).toBeNull();
    expect(frozenNow(10_000, result, child('waiting', 150), [])).toBeNull();
    expect(frozenNow(10_000, result, child('idle', 200), [])).toEqual({ outcome: 'done', cause: null });    // Only once the turn's end stood long enough for the conversation to read its last reply.
    expect(frozenNow(200 + RESULT_SETTLE_MS - 1, result, child('idle', 200), [])).toBeNull();
    expect(frozenNow(200 + RESULT_SETTLE_MS, result, child('idle', 200), [])).toEqual({ outcome: 'done', cause: null });
  });

  it('waits for every message of its span to be delivered, then for a turn end newer than the last was written', () => {
    // The idle state from before the message never ends it, as when a held message is typed once the turn ended.
    expect(frozenNow(10_000, result, child('idle', 120), [sent(110), { delivery: 'open', error: null, at: 130, pastedAt: null }])).toBeNull();
    expect(frozenNow(10_000, result, child('idle', 120), [sent(110), sent(130, 140)])).toBeNull();
    expect(frozenNow(10_000, result, child('idle', 140), [sent(110), sent(130, 140)])).toBeNull();
    // A message that joined the running turn ends with that turn.
    expect(frozenNow(10_000, result, child('idle', 141), [sent(110), sent(130, 140)])).toEqual({ outcome: 'done', cause: null });
  });

  it('fails with why for a failed turn, an ended child, a gone child and a message whose delivery is uncertain, and is stopped by a stop', () => {
    expect(frozenNow(10_000, result, child('failed', 200, { stateDetail: 'rate_limit' }), [])).toEqual({ outcome: 'failed', cause: 'The turn failed: rate_limit.' });
    expect(frozenNow(10_000, result, child('ended', 200, { outcome: 'stopped' }), [])).toEqual({ outcome: 'stopped', cause: CHILD_STOPPED });
    expect(frozenNow(10_000, result, child('ended', 200, { outcome: 'failed', outcomeDetail: 'Codex exited.' }), [])).toEqual({ outcome: 'failed', cause: 'Codex exited.' });
    expect(frozenNow(10_000, result, null, [])).toEqual({ outcome: 'failed', cause: 'The child session is gone.' });
    expect(frozenNow(10_000, result, child('idle', 200), [{ delivery: 'uncertain', error: 'The server restarted while typing it.', at: 110, pastedAt: 110 }])).toEqual({
      outcome: 'failed',
      cause: 'Volant Code could not confirm that the message reached the session: The server restarted while typing it.',
    });
  });
});

describe("a result's message to its parent", () => {
  it('names the child, then gives the reply and artifacts of a finished result, or why it failed or stopped', () => {
    const child = 'Codex session c1';

    expect(resultMessage('Codex', 'c1', { outcome: 'done', reply: 'Two findings.', cause: null, artifacts: ['D:/a.md', 'D:/b.md'] })).toBe('[from child Codex session c1] finished:\nTwo findings.\n\nArtifacts:\n- D:/a.md\n- D:/b.md');
    expect(resultMessage('Codex', 'c1', { outcome: 'done', reply: null, cause: null, artifacts: [] })).toBe('[from child Codex session c1] finished:\n(no reply)');
    expect(resultMessage('Codex', 'c1', { outcome: 'failed', reply: 'Half.', cause: 'Codex exited.', artifacts: [] })).toBe('[from child Codex session c1] failed: Codex exited.');
    expect(resultMessage('Codex', 'c1', { outcome: 'stopped', reply: null, cause: CHILD_STOPPED, artifacts: [] })).toBe('[from child Codex session c1] stopped by the operator');
    expect(undeliveredNote(child, 'Claude', 'failed')).toBe('The Codex session c1 failed; its result did not reach the Claude session.');
    expect(undeliveredNote(child, 'Claude', 'stopped')).toBe('The Codex session c1 was stopped; its result did not reach the Claude session.');
  });
});
