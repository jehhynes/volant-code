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
function triage(source: Partial<Source> | undefined, options: { now?: () => number; registered?: boolean; detection?: ConstructorParameters<typeof TriageRunner>[0]['detection']; stopped?: () => boolean } = {}) {
  const sent: FlowEvent[] = [];
  const classified: ClassifyInput[] = [];
  const harnesses = registry<HarnessDeclaration & Pick<HarnessKind, 'classify'>>();

  if (options.registered === true) {
    harnesses.add('acme', { label: 'Acme', settings: { fields: [] }, ownsModel: () => false, classify: async (input: ClassifyInput) => (classified.push(input), { playbook: 'fix', immediacy: null, severity: null, focus: null }) } as unknown as HarnessDeclaration & Pick<HarnessKind, 'classify'>);
  }

  const runner = new TriageRunner({
    detection: options.detection ?? { settled: async () => {}, status: () => 'ready', reason: () => null },
    sources: { source: (name) => (name === 'github' && source !== undefined ? (source as Source) : undefined) },
    harnesses,
    settings: () => ({ models: { default: { harness: 'acme' }, generations: 'newest' }, harnesses: {} }),
    cwd: 'D:/volant',
    send: (event) => sent.push(event),
    stopped: options.stopped ?? (() => false),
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
    expect(t.sent).toEqual([{ type: 'triage-failed', triageId: 3, error: 'Triage needs a harness, and acme is not one. Change Settings › Harnesses and models › Default harness.', context: 'Current time: 2026-11-18 09:30 UTC\n\nIssue 5 text' }]);
  });

  describe('in a harness still Checking', () => {
    /** Detection whose wait takes `waitMs` of the clock and leaves the harness `after`; `waits` records each wait's bound. */
    function checking(clock: { at: number }, waitMs: number, after: 'ready' | 'checking') {
      let status: 'ready' | 'checking' = 'checking';
      const waits: number[] = [];
      const detection = {
        settled: async (_id: string, ms: number) => {
          waits.push(ms);
          clock.at += waitMs;
          status = after;
        },
        status: () => status,
        reason: () => (status === 'ready' ? null : 'Checking Acme.'),
      };

      return { detection, waits };
    }

    it('waits no longer than the time left, then gives the classifier what is left after the wait', async () => {
      const clock = { at: T0 };
      const { detection, waits } = checking(clock, 8_000, 'ready');
      const t = triage({ context: async () => ((clock.at += 50_000), { context: 'Issue 5 text' }) }, { now: () => clock.at, registered: true, detection });

      await t.runner.run(ACTION);
      expect(waits).toEqual([10_000]);
      expect(t.classified.map(({ timeoutSeconds }) => timeoutSeconds)).toEqual([2]);
      expect(t.sent).toMatchObject([{ type: 'triage-succeeded' }]);
    });

    it('fails with the reason when the harness is still Checking after the wait', async () => {
      const clock = { at: T0 };
      const { detection } = checking(clock, 1_000, 'checking');
      const t = triage({ context: async () => ({ context: 'Issue 5 text' }) }, { now: () => clock.at, registered: true, detection });

      await t.runner.run(ACTION);
      expect(t.sent).toMatchObject([{ type: 'triage-failed', error: 'Triage cannot run: Checking Acme.' }]);
      expect(t.classified).toEqual([]);
    });

    it('fails without classifying when the wait took the rest of the time', async () => {
      const clock = { at: T0 };
      const { detection } = checking(clock, 10_000, 'ready');
      const t = triage({ context: async () => ((clock.at += 50_000), { context: 'Issue 5 text' }) }, { now: () => clock.at, registered: true, detection });

      await t.runner.run(ACTION);
      expect(t.sent).toMatchObject([{ type: 'triage-failed', error: 'Triage did not finish within 60 seconds.' }]);
      expect(t.classified).toEqual([]);
    });

    it('sends nothing when the server stops during the wait', async () => {
      let stopped = false;
      const clock = { at: T0 };
      const { detection } = checking(clock, 1_000, 'ready');
      const settled = detection.settled;
      const t = triage({ context: async () => ({ context: 'Issue 5 text' }) }, { now: () => clock.at, registered: true, stopped: () => stopped, detection: { ...detection, settled: async (id, ms) => { await settled(id, ms); stopped = true; } } });

      await t.runner.run(ACTION);
      expect(t.sent).toEqual([]);
      expect(t.classified).toEqual([]);
    });
  });
});
