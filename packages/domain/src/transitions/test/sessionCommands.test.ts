import { describe, expect, it } from 'vitest';
import { CHILD_COMMANDS, NOT_CURRENT, callerRefusal } from '../sessionCommands.js';

const parent = { id: 's1', kind: 'task' as const };
const child = { id: 'c1', kind: 'child' as const };
const next = { id: 's2', kind: 'task' as const };

describe('callerRefusal', () => {
  it('lets the current session run every command', () => {
    for (const verb of ['start', 'send', 'stop', 'list'] as const) expect(callerRefusal(parent, [child, parent], verb)).toBeNull();
  });

  it('refuses every command from a child session', () => {
    for (const verb of ['start', 'send', 'stop', 'list'] as const) expect(callerRefusal(child, [child, parent], verb)).toBe(CHILD_COMMANDS);
  });

  it('leaves a replaced parent stop and list, and refuses its start and send', () => {
    const sessions = [child, parent, next];

    expect([callerRefusal(parent, sessions, 'start'), callerRefusal(parent, sessions, 'send')]).toEqual([NOT_CURRENT, NOT_CURRENT]);
    expect([callerRefusal(parent, sessions, 'stop'), callerRefusal(parent, sessions, 'list')]).toEqual([null, null]);
  });
});
