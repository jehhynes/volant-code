import { describe, expect, it } from 'vitest';
import { registry } from '@volant/shared/registry';
import type { ClassifyInput, HarnessDeclaration, HarnessKind } from '@volant/domain/contract/harness';
import type { FlowAction, FlowEvent } from '../../flow/flow.js';
import type { Settings } from '@volant/domain/settings/settings';
import type { Source } from '@volant/domain/contract/source';
import type { Ticket } from '@volant/domain/model';
import { TriageRunner } from '../triageRunner.js';

const T0 = Date.UTC(2026, 10, 18, 9, 30);
const ACTION: Extract<FlowAction, { type: 'triage' }> = { type: 'triage', triageId: 3, workItemId: 1, ticket: { source: 'github', ref: '#5' } as Ticket, systemPrompt: 's', choices: [], rates: false, model: null, timeoutSeconds: 60, actedOn: null };

/**
 * A triage runner over the `github` source `source` answers for, with `sessions.harness` set to `acme`, which is registered with a classifier
 * that records each input when `registered`, built from its declared ports alone.
 */
function triage(source: Partial<Source> | undefined, options: { now?: () => number; registered?: boolean } = {}) {
  const sent: FlowEvent[] = [];
  const classified: ClassifyInput[] = [];
  const harnesses = registry<HarnessDeclaration & Pick<HarnessKind, 'classify'>>();

  if (options.registered === true) {
    harnesses.add('acme', { label: 'Acme', settings: { fields: [] }, ownsModel: () => false, classify: async (input: ClassifyInput) => (classified.push(input), { playbook: 'fix', immediacy: null, severity: null, focus: null }) } as unknown as HarnessDeclaration & Pick<HarnessKind, 'classify'>);
  }

  const runner = new TriageRunner({
    sources: { source: (name) => (name === 'github' && source !== undefined ? (source as Source) : undefined) },
    harnesses,
    settings: () => ({ models: { default: { harness: 'acme' } }, harnesses: {} }),
    cwd: 'D:/volant',
    send: (event) => sent.push(event),
    stopped: () => false,
    now: options.now ?? (() => T0),
    log: () => {},
  });

  return { runner, sent, classified };
}

describe('running a triage', () => {
  it('fails a triage whose source is not enabled, with no context', async () => {
    const t = triage(undefined, { registered: true });

    await t.runner.run(ACTION);
    expect(t.sent).toEqual([{ type: 'triage-failed', triageId: 3, error: 'The github source is not enabled.', context: null }]);
    expect(t.classified).toEqual([]);
  });

  it('fails a triage whose context read took the whole timeout without asking the harness to classify', async () => {
    let clock = T0;
    const t = triage({ context: async () => ((clock += 60_000), { context: 'Issue 5 text' }) }, { now: () => clock, registered: true });

    await t.runner.run(ACTION);
    expect(t.sent).toEqual([{ type: 'triage-failed', triageId: 3, error: 'Triage did not finish within 60 seconds: reading #5 took all of it.', context: 'Current time: 2026-11-18 09:31 UTC\n\nIssue 5 text' }]);
    expect(t.classified).toEqual([]);
  });

  it('gives the classifier what is left of the timeout after the context read', async () => {
    let clock = T0;
    const t = triage({ context: async () => ((clock += 20_500), { context: 'Issue 5 text' }) }, { now: () => clock, registered: true });

    await t.runner.run(ACTION);
    expect(t.classified.map(({ timeoutSeconds, context }) => ({ timeoutSeconds, context }))).toEqual([{ timeoutSeconds: 40, context: 'Current time: 2026-11-18 09:30 UTC\n\nIssue 5 text' }]);
    expect(t.sent).toMatchObject([{ type: 'triage-succeeded', triageId: 3, playbook: 'fix' }]);
  });

  it('fails a triage in a harness that is not registered, saying which setting to change', async () => {
    const t = triage({ context: async () => ({ context: 'Issue 5 text' }) });

    await t.runner.run(ACTION);
    expect(t.sent).toEqual([{ type: 'triage-failed', triageId: 3, error: 'Triage needs a harness, and acme is not one. Change Settings › Sessions › Default harness.', context: 'Current time: 2026-11-18 09:30 UTC\n\nIssue 5 text' }]);
  });
});
