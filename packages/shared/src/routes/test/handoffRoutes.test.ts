import { describe, expect, it } from 'vitest';
import { HANDOFF, HANDOFF_PREVIEW } from '../handoffRoutes.js';

const handoff = { scopeGen: 1, opId: 'op', harness: 'codex', model: 'gpt-a' };

describe('the handoff routes', () => {
  it('take an optional permission mode for the new session, as text', () => {
    expect(HANDOFF.input.parse({ ...handoff, permissionMode: 'bypassPermissions' })).toEqual({ value: { ...handoff, permissionMode: 'bypassPermissions' } });
    expect(HANDOFF.input.parse(handoff)).toEqual({ value: handoff });
    expect(HANDOFF.input.parse({ ...handoff, permissionMode: 3 })).toMatchObject({ error: expect.stringContaining('permissionMode?') });
  });

  it("read the preview's permission modes by harness, and a preview of an earlier build without them", () => {
    const preview = { messages: 1, tokens: 10, targets: [], chosen: null };

    expect(HANDOFF_PREVIEW.response.parse({ ...preview, permissionModes: { codex: 'auto' } })).toEqual({ value: { ...preview, permissionModes: { codex: 'auto' } } });
    expect(HANDOFF_PREVIEW.response.parse(preview)).toEqual({ value: preview });
  });
});
