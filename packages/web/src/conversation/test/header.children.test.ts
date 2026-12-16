import { describe, expect, it } from 'vitest';
import { nestedRows } from '../header.js';

const row = (sessionId: string, parentId?: string) => ({ sessionId, title: sessionId, state: 'idle' as const, startedAt: 0, ...(parentId === undefined ? {} : { parentId }) });

describe("the header dropdown's session rows", () => {
  it("lists the current session's children first, then each earlier session with its own children, and a child whose parent is not listed last", () => {
    const rows = [row('c2', 's1'), row('s0'), row('c1', 's3'), row('c0', 's0'), row('c9', 'gone')];

    expect(nestedRows('s3', rows).map((one) => one.sessionId)).toEqual(['c1', 's0', 'c0', 'c2', 'c9']);
  });
});
