import { describe, expect, it } from 'vitest';
import type { Session, WorkItem } from '../../model.js';
import type { Playbook } from '../../settings/playbook.js';
import { modelLayers, preference, sessionReports, sessionStarted } from '../sessionStart.js';
import { reportTools } from '../../reports/reports.js';
import { harnessSettings } from '../../harnesses/test/harnesses.js';

const NOW = 1_000_000_000;

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', harness: 'codex', nativeSessionId: null, shortId: null, cwd: 'D:/git/widgets', state: 'starting', stateAt: NOW, stateDetail: null,
    outcome: null, outcomeDetail: null, startedAt: NOW, endedAt: null, released: false, releasing: false, question: null, reports: ['done'], retiredIds: [], ...patch,
  };
}

function item(patch: Partial<WorkItem> = {}): WorkItem {
  return {
    id: 1, ticketId: 1, playbook: 'dev:develop', status: 'running', taskPrompt: null, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null,
    createdAt: NOW, statusAt: NOW, runStartedAt: NOW, readyAt: null, arrivedAt: null, doneAt: null, doneReason: null, ...patch,
  } as WorkItem;
}

const STARTED = { type: 'session-started', sessionId: 's1', nativeSessionId: 'thread-1', shortId: 'thread-1' } as const;
const develop: Playbook = { name: 'dev:develop', description: 'Develop', kind: 'task', autoStart: false, requiresWorktree: false, harness: 'codex', permissionMode: null, model: { follow: 'gpt-sol' }, effort: 'xhigh', speed: null, reports: [], approvalSends: false, returnOf: [], focus: null, template: 'Develop.' };

describe('a start choice ends with the task session it chose for', () => {
  it("clears Start's harness and model, with the guidance, once the task session runs, and keeps them through a setup session", () => {
    const chosen = item({ startChoice: { harness: 'codex', effort: 'high' } });

    expect(sessionStarted(session(), chosen, STARTED, NOW)).toContainEqual({ type: 'work', item: chosen, step: { type: 'patch', patch: { guidance: null, startChoice: null, startPrompt: null } } });
    expect(sessionStarted(session({ kind: 'setup' }), chosen, STARTED, NOW).some((step) => step.type === 'work' && step.step.type === 'patch' && 'startChoice' in step.step.patch)).toBe(false);
    expect(sessionStarted(session(), item(), STARTED, NOW).some((step) => step.type === 'work' && step.step.type === 'patch' && 'startChoice' in step.step.patch)).toBe(false);
  });
});

describe('modelLayers', () => {
  const settings = { harnesses: { codex: { model: { follow: 'gpt-luna' }, effort: 'low', speed: 'priority' }, claude: { model: 'default' } } };

  it("puts a task playbook's model, effort and speed first, then the harness's own, each reference as stored", () => {
    expect(modelLayers(settings, develop, 'task', 'codex', harnessSettings('codex'))).toEqual([
      { model: { follow: 'gpt-sol' }, effort: 'xhigh' },
      { model: { follow: 'gpt-luna' }, effort: 'low', speed: 'priority' },
    ]);
    expect(modelLayers(settings, develop, 'setup', 'codex', harnessSettings('codex'))[0]).toEqual({});
    // An older build's "default" reads as unset.
    expect(modelLayers(settings, null, 'task', 'claude', harnessSettings('claude'))).toEqual([{}, {}]);
  });

  it('builds a preference of the fields set, so an unset one inherits', () => {
    expect(preference(null, '', undefined)).toEqual({});
    expect(preference({ id: 'gpt-6' }, 'high', 'priority', 'codex')).toEqual({ harness: 'codex', model: { id: 'gpt-6' }, effort: 'high', speed: 'priority' });
  });
});

describe('sessionReports', () => {
  const tools = reportTools();
  const playbook = { reports: ['done', 'review'] } as Parameters<typeof sessionReports>[3];

  it("offers the title report only to a session work item's task session", () => {
    expect(sessionReports(tools, 'task', false, null, true)).toEqual(['stage', 'title', 'worktree', 'done', 'review', 'link']);
    expect(sessionReports(tools, 'task', false, null, false)).not.toContain('title');
    expect(sessionReports(tools, 'task', false, playbook, false)).toEqual(['stage', 'done', 'review', 'link']);
    expect(sessionReports(tools, 'setup', false, null, false)).not.toContain('title');
    expect(sessionReports(tools, 'child', false, null, false)).not.toContain('title');
  });
});
