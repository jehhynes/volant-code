import { describe, expect, it } from 'vitest';
import type { Session } from '@volant/domain/model';
import { ClaudeReports } from '../reports.js';
import { heldRecord } from '../record.js';

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', harness: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'running', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], harnessRecord: heldRecord(true), launchId: 'launch-1', ...patch,
  };
}

/** Claude's reports, counting the roster reads they ask for. */
function reports() {
  const rosterReads: number[] = [];
  const claude = new ClaudeReports({
    readRoster: async () => void rosterReads.push(1),
  });

  return { claude, rosterReads };
}

const copy = (nativeSessionId: string) => ({ CLAUDE_CODE_SESSION_ID: nativeSessionId });

describe("a Claude session's reports", () => {
  it('takes a report from the session itself or a caller naming no copy, without a roster read', () => {
    const { claude, rosterReads } = reports();

    expect(claude.authorize(session(), copy('native-1'))).toBeNull();
    expect(claude.authorize(session(), {})).toBeNull();
    expect(claude.authorize(session(), copy(''))).toBeNull();
    expect(claude.authorize(session({ nativeSessionId: null }), copy('other'))).toBeNull();
    expect(rosterReads).toHaveLength(0);
  });

  it('refuses any other copy and reads the roster, which adopts a held process\'s own ID changes', () => {
    const { claude, rosterReads } = reports();

    expect(claude.authorize(session(), copy('cleared-uuid'))).toBe('Session cleared- is not the session Volant Code started, so the report was not recorded.');
    expect(rosterReads).toHaveLength(1);
  });
});
