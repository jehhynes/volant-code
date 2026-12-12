import { describe, expect, it } from 'vitest';
import { itemHarness, playbookHarness } from '../starts.js';
import type { Playbook } from '../../settings/playbook.js';

const settings = { models: { default: { harness: 'claude' }, generations: 'newest' as const } };
const task = (harness: string | null): Playbook => ({ name: 'dev:develop', description: 'Develop', kind: 'task', autoStart: false, requiresWorktree: false, harness, permissionMode: null, model: null, effort: null, speed: null, reports: [], approvalSends: false, returnOf: [], focus: null, template: 'Develop.' });
const playbooks = new Map<string, Playbook>([['dev:develop', task('codex')], ['dev:any', { ...task(null), name: 'dev:any' }]]);

describe('playbookHarness and itemHarness', () => {
  it("gives the harness a work item's lasting choice is for: its playbook's, else its own while it has none, else the default", () => {
    expect(playbookHarness(settings, playbooks, { playbook: 'dev:develop', harness: 'claude' })).toBe('codex');
    expect(playbookHarness(settings, playbooks, { playbook: 'dev:any', harness: 'codex' })).toBe('claude');
    expect(playbookHarness(settings, playbooks, { playbook: null, harness: 'codex' })).toBe('codex');
    expect(playbookHarness(settings, playbooks, { playbook: null })).toBe('claude');
  });

  it("starts the next session in Start's harness over the playbook's, and in the playbook's once Start's is gone", () => {
    expect(itemHarness(settings, playbooks, { playbook: 'dev:develop', startChoice: { harness: 'claude', effort: 'high' } })).toBe('claude');
    expect(itemHarness(settings, playbooks, { playbook: 'dev:develop', startChoice: { effort: 'high' } })).toBe('codex');
    expect(itemHarness(settings, playbooks, { playbook: 'dev:develop', startChoice: null })).toBe('codex');
  });
});
