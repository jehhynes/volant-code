import { describe, expect, it } from 'vitest';
import { HANDOFF } from '../handoffRoutes.js';

const handoff = { scopeGen: 1, opId: 'op', harness: 'codex', model: 'gpt-a' };

describe('the handoff routes', () => {
  it('take an optional permission mode for the new session, as text', () => {
    expect(HANDOFF.input.parse({ ...handoff, permissionMode: 'bypassPermissions' })).toEqual({ value: { ...handoff, permissionMode: 'bypassPermissions' } });
    expect(HANDOFF.input.parse(handoff)).toEqual({ value: handoff });
    expect(HANDOFF.input.parse({ ...handoff, permissionMode: 3 })).toMatchObject({ error: expect.stringContaining('permissionMode?') });
  });
});
