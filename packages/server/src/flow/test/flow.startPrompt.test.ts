import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { ownPrompt } from '../../../../domain/src/list/group.js';
import { Rig, issue, playbooks } from './flowRig.js';
import { legacyPrompt } from '../../test/legacyPrompt.js';

function only<T extends FlowAction['type']>(actions: FlowAction[], type: T): Extract<FlowAction, { type: T }> {
  expect(actions).toHaveLength(1);
  expect(actions[0]?.type).toBe(type);
  return actions[0] as Extract<FlowAction, { type: T }>;
}

function startEvent(h: Rig) {
  return h.store.ticketHistory(1)!.events.find((event) => event.type === 'start')!;
}

describe('Start with prompt…', () => {
  it('runs the edited prompt, keeps it for later starts and logs its text with the start', () => {
    const h = new Rig();
    legacyPrompt(h.store.work, { prompt: 'Write hello.txt', repoRoot: 'D:/scratch' }, h.now);

    const start = only(h.act({ type: 'start', workItemId: 1, prompt: '  Write hello.txt\nthen report done\n' }), 'start-session');

    expect(start.prompt).toBe('Write hello.txt\nthen report done');
    expect(h.item(1)).toMatchObject({ status: 'running', taskPrompt: 'Write hello.txt\nthen report done' });
    expect(startEvent(h)).toMatchObject({ actor: 'operator', fact: { type: 'started', prompt: 'Write hello.txt\nthen report done' } });

    h.act({ type: 'session-start-failed', sessionId: start.sessionId, message: 'Workspace not trusted' });
    expect(only(h.act({ type: 'retry', workItemId: 1 }), 'start-session').prompt).toBe('Write hello.txt\nthen report done');
  });

  it('logs no prompt for an unchanged, blank or missing one, and keeps the typed prompt', () => {
    for (const prompt of ['Write hello.txt', '  Write hello.txt\n', '', null, undefined]) {
      const h = new Rig();
      legacyPrompt(h.store.work, { prompt: '  Write hello.txt', repoRoot: 'D:/scratch' }, h.now);

      expect(only(h.act({ type: 'start', workItemId: 1, ...(prompt === undefined ? {} : { prompt }) }), 'start-session').prompt).toBe('  Write hello.txt');
      expect(h.item(1).taskPrompt).toBe('  Write hello.txt');
      expect(startEvent(h).fact).toMatchObject({ type: 'started', prompt: null });
    }
  });

  it("runs Start's edited prompt in place of the playbook's template for the next task session only, through setup and a failed start", () => {
    const h = new Rig({ playbooks: playbooks(undefined, { 'dev:build': { description: 'Build', requiresWorktree: true, reports: ['done', 'worktree'], template: '/plan-feature {{ticket.sourceKey}}' } }) });
    h.triaged(h.poll(issue('1'))[0], 'dev:build');

    const setup = only(h.act({ type: 'start', workItemId: 1, prompt: ' /plan-feature 1 --small ' }), 'start-session');
    expect(setup).toMatchObject({ kind: 'setup', prompt: '/init-worktree 1' });
    h.report(h.started(setup), { kind: 'worktree', path: 'D:/wt/1', branch: '1-x' });

    const task = only(h.act({ type: 'roster', sessions: [] }), 'start-session');
    expect(task).toMatchObject({ kind: 'task', prompt: '/plan-feature 1 --small' });
    h.act({ type: 'session-start-failed', sessionId: task.sessionId, message: 'Workspace not trusted' });
    expect(h.item(1)).toMatchObject({ status: 'failed', startPrompt: '/plan-feature 1 --small' });

    const again = only(h.act({ type: 'retry', workItemId: 1 }), 'start-session');
    expect(again).toMatchObject({ kind: 'task', prompt: '/plan-feature 1 --small' });
    h.started(again);
    expect(h.item(1).startPrompt).toBeNull();
    expect(h.store.ticketHistory(1)!.events.find((event) => event.type === 'start')).toMatchObject({ fact: { type: 'started', prompt: '/plan-feature 1 --small' } });
  });

  it('shows the prompt in History for a work item without a playbook only', () => {
    const adhoc = new Rig();
    legacyPrompt(adhoc.store.work, { prompt: 'Write hello.txt', repoRoot: 'D:/scratch' }, adhoc.now);
    expect(adhoc.store.ticketHistory(1)!.workItems).toMatchObject([{ prompt: 'Write hello.txt' }]);

    const triaged = new Rig();
    triaged.triaged(triaged.poll(issue('1'))[0], 'dev:question');
    triaged.act({ type: 'start', workItemId: 1 });
    expect(triaged.store.ticketHistory(1)!.workItems).toMatchObject([{ prompt: null }]);
  });

  it('reads the prompt of a work item without a playbook', () => {
    expect(ownPrompt({ playbook: null, taskPrompt: 'Write hello.txt' })).toBe('Write hello.txt');
    expect(ownPrompt({ playbook: null, taskPrompt: null })).toBeNull();
    expect(ownPrompt({ playbook: 'dev:question', taskPrompt: 'Answer Issue 1.' })).toBeNull();
  });
});
