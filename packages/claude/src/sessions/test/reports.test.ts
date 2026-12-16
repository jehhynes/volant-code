import { describe, expect, it } from 'vitest';
import type { Session } from '@volant/domain/model';
import { ClaudeReports } from '../reports.js';
import { heldRecord } from '../record.js';

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1-abcdefgh', workItemId: 1, kind: 'task', harness: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'running', stateAt: 0,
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
  it("takes a report from the session's own conversation, or any while the session has no native ID yet", () => {
    const { claude } = reports();

    expect(claude.authorize(session(), copy('native-1'))).toBeNull();
    expect(claude.authorize(session({ nativeSessionId: null }), copy('other'))).toBeNull();
  });

  it('refuses a caller naming no conversation at once, with no read', () => {
    const { claude } = reports();

    for (const environment of [{}, copy('')]) {
      const refused = claude.authorize(session(), environment);

      expect(refused).toEqual({ refused: 'This shell has no Claude conversation ID, so the report was not recorded for session s1-abcde. Run the report command from the session\'s own Bash or PowerShell tool.' });
    }
  });

  it('refuses another conversation with a read that may adopt a held process\'s own ID change', async () => {
    const { claude, rosterReads } = reports();
    const refused = claude.authorize(session(), copy('cleared-uuid'));

    expect(refused?.refused).toBe("This report came from Claude conversation cleared-, which Volant Code does not yet know as session s1-abcde's. If you just ran /clear, /branch or /resume, retry in a minute; a nested claude run cannot report for the session.");
    expect(rosterReads).toHaveLength(0);
    await refused?.reread?.();
    expect(rosterReads).toHaveLength(1);
  });
});
