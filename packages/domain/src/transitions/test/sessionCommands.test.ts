import { describe, expect, it } from 'vitest';
import { CHILD_COMMANDS, NOT_CURRENT, callerRefusal } from '../sessionCommands.js';
import { sessionLine } from '../sessionHistory.js';

const parent = { id: 's1', kind: 'task' as const };
const child = { id: 'c1', kind: 'child' as const };
const next = { id: 's2', kind: 'task' as const };

describe('callerRefusal', () => {
  it('lets the current session run every command', () => {
    for (const verb of ['start', 'new', 'send', 'stop', 'list'] as const) expect(callerRefusal(parent, [child, parent], verb)).toBeNull();
  });

  it('refuses every command from a child session', () => {
    for (const verb of ['start', 'new', 'send', 'stop', 'list'] as const) expect(callerRefusal(child, [child, parent], verb)).toBe(CHILD_COMMANDS);
  });

  it('leaves a replaced parent stop and list, and refuses its start, new and send', () => {
    const sessions = [child, parent, next];

    expect([callerRefusal(parent, sessions, 'start'), callerRefusal(parent, sessions, 'new'), callerRefusal(parent, sessions, 'send')]).toEqual([NOT_CURRENT, NOT_CURRENT, NOT_CURRENT]);
    expect([callerRefusal(parent, sessions, 'stop'), callerRefusal(parent, sessions, 'list')]).toEqual([null, null]);
  });
});

describe("a child start's History entry", () => {
  it('names the parent, the child, its harness and its model, when one was passed', () => {
    const names = { name: 'session abc12345', mode: null, continues: null };

    expect(sessionLine({ type: 'child-started', harness: 'Codex', child: 'c1', model: 'claude-sonnet-5-5' }, names, 0)).toMatchObject({ icon: 'type-hierarchy-sub', text: 'Session abc12345 started Codex session c1 (Sonnet 5.5)' });
    expect(sessionLine({ type: 'child-started', harness: 'Codex', child: 'c1', model: null }, names, 0).text).toBe('Session abc12345 started Codex session c1');
    expect(sessionLine({ type: 'message-sent', other: 'Codex session s2', title: 'Review the plan' }, names, 0).text).toBe('Session abc12345 sent a message to Codex session s2 (Review the plan)');
    expect(sessionLine({ type: 'message-got', other: 'Claude session s1', title: 'Fix the login bug' }, names, 0).text).toBe('Session abc12345 got a message from Claude session s1 (Fix the login bug)');
  });
});
