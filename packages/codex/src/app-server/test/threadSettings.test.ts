import { describe, expect, it } from 'vitest';
import { answeredSettings, settingsDifferences, startSettings, threadSettings } from '../threadSettings.js';

describe('thread settings', () => {
  it("reads a settings update as thread/start names it, and Volant Code's start settings from its permission mode", () => {
    expect(threadSettings({ model: 'gpt-a', effort: 'high', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandboxPolicy: { type: 'workspaceWrite', networkAccess: true }, serviceTier: 'priority', collaborationMode: { mode: 'plan' } })).toEqual({ model: 'gpt-a', effort: 'high', serviceTier: 'priority', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write', network: true, mode: 'plan' });
    expect(threadSettings({ approvalPolicy: { granular: { rules: true } }, sandboxPolicy: { type: 'readOnly' } })).toEqual({ model: null, effort: null, serviceTier: null, approvalPolicy: 'granular', approvalsReviewer: 'user', sandbox: 'read-only', network: null, mode: 'default' });
    expect(startSettings('auto', '')).toEqual({ model: null, effort: null, serviceTier: null, approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write', network: null, mode: 'default' });
    expect(startSettings('bypassPermissions', 'gpt-a')).toEqual({ model: 'gpt-a', effort: null, serviceTier: null, approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access', network: null, mode: 'default' });
    // A thread/start answer as Codex 0.171 gave it; one without settings gives none.
    expect(answeredSettings({ model: 'gpt-6.2-astra', approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'readOnly', networkAccess: false }, serviceTier: null, reasoningEffort: 'xhigh' })).toEqual({ model: 'gpt-6.2-astra', effort: 'xhigh', serviceTier: null, approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'read-only', network: false, mode: 'default' });
    expect(answeredSettings({ thread: { id: 't' } })).toBeNull();
    expect(startSettings('acceptEdits', null)).toMatchObject({ approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write' });
  });

  it('names what differs from the start, and the model against the first one seen when the start set none', () => {
    const start = startSettings('bypassPermissions', null);
    expect(settingsDifferences(start, { ...start, model: 'gpt-a' }, null)).toEqual([]);
    expect(settingsDifferences(start, { ...start, model: 'gpt-a' }, 'gpt-a')).toEqual([]);
    expect(settingsDifferences(start, { ...start, model: 'gpt-b' }, 'gpt-a')).toEqual(['model gpt-b (was gpt-a)']);
    expect(settingsDifferences({ ...start, model: 'gpt-a' }, { ...start, model: 'gpt-b' }, null)).toEqual(['model gpt-b (started with gpt-a)']);
    expect(settingsDifferences({ ...start, model: 'gpt-6.1-sol' }, { ...start, model: 'gpt-6.2-sol' }, null)).toEqual(['model GPT-6.2 Sol (started with GPT-6.1 Sol)']);
    expect(settingsDifferences({ ...start, sandbox: 'workspace-write', network: false }, { ...start, sandbox: 'workspace-write', network: true }, null)).toEqual(['network access on (started off)']);
    expect(settingsDifferences({ ...start, sandbox: 'workspace-write', network: null }, { ...start, sandbox: 'workspace-write', network: true }, null)).toEqual([]);
    expect(settingsDifferences(start, { ...start, approvalsReviewer: 'auto_review', sandbox: 'read-only', mode: 'plan' }, null)).toEqual(['approvals never, reviewed by auto_review (started with never, reviewed by user)', 'sandbox read-only (started with danger-full-access)', 'Plan mode']);
  });
});
