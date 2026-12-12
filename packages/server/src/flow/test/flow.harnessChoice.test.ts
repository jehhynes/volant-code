import { describe, expect, it } from 'vitest';
import { Rig, playbooks, settings } from './flowRig.js';
import type { FlowEvent } from '../flow.js';
import { threadRecord } from '../../../../domain/src/harnesses/test/harnesses.js';

describe('session harness choice', () => {
  it.each(['claude', 'codex'] as const)('starts a standalone %s session independently of the default', harness => {
    const h = new Rig({ settings: settings({ harness: harness === 'claude' ? 'codex' : 'claude', harnesses: { claude: { codeMode: true } } }) });
    const actions = h.act({ type: 'new-session', repoRoot: 'D:/folder', harness });
    expect(actions).toMatchObject([{ type: 'start-session', harness }]);
    expect(h.store.sessions.session('s1')?.harness).toBe(harness);
    expect(h.item(1).harness).toBe(harness);
    expect(h.settings.models.default.harness).toBe(harness === 'claude' ? 'codex' : 'claude');
    h.store.close();
  });

  it('checks the chosen harness prerequisites and refuses invalid input before creating work', () => {
    const h = new Rig({ settings: settings({ harness: 'codex', sessions: { installHooks: false }, harnesses: { claude: { codeMode: false } } }) });
    const event = { type: 'new-session', repoRoot: 'D:/folder' } as const;
    expect(h.send({ ...event, harness: 'claude' }).refused).toBe('Claude sessions need Install hooks turned on in Settings › Advanced.');
    expect(h.send({ ...event, harness: 'other' } as unknown as FlowEvent).refused).toBe('Choose Claude or Codex.');
    expect(h.store.sessions.activeSessions()).toHaveLength(0);
    expect(h.act({ ...event, harness: 'codex' })).toMatchObject([{ harness: 'codex', harnessRecord: threadRecord(null) }]);
    expect(h.item(1).id).toBe(1);
    h.store.close();
  });

  it('keeps an ad-hoc choice through a delayed start, failure and retry', () => {
    const h = new Rig({ settings: settings({ harness: 'codex' }) });
    h.act({ type: 'adhoc', prompt: 'Work', repoRoot: 'D:/folder', harness: 'codex' });
    expect(h.item(1)).toMatchObject({ harness: 'codex', status: 'unstarted' });
    h.settings.models.default.harness = 'claude';
    expect(h.act({ type: 'start', workItemId: 1 })).toMatchObject([{ type: 'start-session', harness: 'codex' }]);
    h.act({ type: 'session-start-failed', sessionId: 's1', message: 'temporary failure' });
    expect(h.act({ type: 'retry', workItemId: 1 })).toMatchObject([{ type: 'start-session', harness: 'codex' }]);
    expect(h.send({ type: 'adhoc', prompt: 'No', repoRoot: 'D:/folder', harness: null } as unknown as FlowEvent).refused).toBe('Choose Claude or Codex.');
    h.store.close();
  });

  it('starts a playbook set on a chosen Codex work item in the harness its options were checked against', () => {
    const h = new Rig({
      settings: settings({ harness: 'claude' }),
      playbooks: playbooks([], { 'dev:review': { description: 'Review', template: 'Review.', permissionMode: 'acceptEdits', model: 'claude-sonnet-5' } }),
    });
    h.started(h.act({ type: 'adhoc', prompt: 'Implement', repoRoot: 'D:/git/widgets', start: true, harness: 'codex' })[0]);
    expect(h.store.sessions.session('s1')?.harness).toBe('codex');
    h.store.work.updateWorkItem(1, { playbook: 'dev:review' });
    h.act({ type: 'report', sessionId: 's1', report: { kind: 'approval', prompt: 'Publish', summary: 'Ready', report: null } });
    h.act({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    expect(h.item(1)).toMatchObject({ playbook: 'dev:review', harness: 'codex' });
    expect(h.act({ type: 'approve', workItemId: 1 })).toMatchObject([
      { type: 'stop-session', sessionId: 's1', harness: 'codex' },
      { type: 'start-session', sessionId: 's2', harness: 'claude', permissionMode: 'acceptEdits', model: 'claude-sonnet-5' },
    ]);
    h.store.close();
  });

  it('keeps an explicit harness while waiting for a free slot', () => {
    const h = new Rig({ settings: settings({ harness: 'codex', sessions: { concurrency: 1 }, harnesses: { claude: { codeMode: true } } }) });
    const first = h.act({ type: 'new-session', repoRoot: 'D:/folder', harness: 'claude' })[0];
    h.started(first);
    h.act({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
    expect(h.act({ type: 'adhoc', prompt: 'Wait', repoRoot: 'D:/folder', start: true, harness: 'claude' })).toEqual([]);
    expect(h.item(2)).toMatchObject({ status: 'queued', harness: 'claude' });
    expect(h.act({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null })).toMatchObject([{ type: 'start-session', harness: 'claude' }]);
    h.store.close();
  });
});
