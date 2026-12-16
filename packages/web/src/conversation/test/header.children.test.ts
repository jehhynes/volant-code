import { describe, expect, it } from 'vitest';
import { nestedRows } from '../header.js';
import { EARLIER_NOTES, renderEndedNote } from '../composer.js';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';

const row = (sessionId: string, parentId?: string) => ({ sessionId, title: sessionId, state: 'idle' as const, startedAt: 0, ...(parentId === undefined ? {} : { parentId }) });

describe("the header dropdown's session rows", () => {
  it("lists the current session's children first, then each earlier session with its own children, and a child whose parent is not listed last", () => {
    const rows = [row('c2', 's1'), row('s0'), row('c1', 's3'), row('c0', 's0'), row('c9', 'gone')];

    expect(nestedRows('s3', rows).map((one) => one.sessionId)).toEqual(['c1', 's0', 'c0', 'c2', 'c9']);
  });
});

describe("a child session's composer", () => {
  it('shows no earlier-session note for a child, and asks for a message to the child', () => {
    const actions = { resume: () => {}, showCurrent: () => {}, stop: () => {} };

    expect(renderEndedNote({ id: 'c1', state: 'idle', earlier: 'child', conversation: 'full' } as unknown as SessionView, false, actions, 2)).toBeNull();
    expect(EARLIER_NOTES.child[1]).toBe('Message the child session…');
  });
});

