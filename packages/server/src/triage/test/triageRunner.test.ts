import { describe, expect, it } from 'vitest';
import { registry } from '@volant/shared/registry';
import type { HarnessDeclaration, HarnessKind, OneShotInput } from '@volant/domain/contract/harness';
import type { FlowAction, FlowEvent } from '../../flow/flow.js';
import type { Settings } from '@volant/domain/settings/settings';
import type { Source } from '@volant/domain/contract/source';
import type { Ticket } from '@volant/domain/model';
import type { HarnessModels } from '@volant/shared/models';
import { TriageRunner } from '../triageRunner.js';

const T0 = Date.UTC(2026, 10, 18, 9, 30);
const ACTION: Extract<FlowAction, { type: 'triage' }> = { type: 'triage', triageId: 3, workItemId: 1, ticket: { source: 'github', ref: '#5' } as Ticket, systemPrompt: 's', choices: [{ name: 'fix', description: 'Fix it', focus: null }], rates: false, timeoutSeconds: 60, actedOn: null };

/** Acme's settings: its model and effort in Models and harnesses. */
const ACME_SETTINGS = { acme: { model: 'acme-1', effort: 'low' } };

/**
 * A triage runner over the `github` source `source` answers for, with `sessions.harness` set to `acme`, which is registered with a classifier
 * that records each input when `registered`, built from its declared ports alone; Acme's settings name `harnesses`, else `ACME_SETTINGS`.
 */
function triage(source: Partial<Source> | undefined, options: { now?: () => number; registered?: boolean; detection?: ConstructorParameters<typeof TriageRunner>[0]['detection']; stopped?: () => boolean; triage?: Partial<Settings['triage']>; harnesses?: Settings['harnesses']; logged?: string[] } = {}) {
  const sent: FlowEvent[] = [];
  const classified: OneShotInput[] = [];
  const harnesses = registry<HarnessDeclaration & Pick<HarnessKind, 'oneShot'>>();

  if (options.registered === true) {
    harnesses.add('acme', { label: 'Acme', settings: { fields: [], launch: { permissionMode: 'permissionMode', model: 'model' } }, ownsModel: () => false, oneShot: async (input: OneShotInput) => (classified.push(input), { value: { playbook: 'fix' } }) } as unknown as HarnessDeclaration & Pick<HarnessKind, 'oneShot'>);
  }

  const runner = new TriageRunner({
    detection: options.detection ?? { settled: async () => {}, status: () => 'ready', reason: () => null, modelList: () => null },
    sources: { source: (name) => (name === 'github' && source !== undefined ? (source as Source) : undefined) },
    harnesses,
    settings: () => ({ models: { default: { harness: 'acme' } }, harnesses: options.harnesses ?? ACME_SETTINGS, triage: { harness: '', model: '', effort: '', concurrency: 1, timeoutSeconds: 60, ...options.triage } }),
    cwd: 'D:/volant',
    send: (event) => sent.push(event),
    stopped: options.stopped ?? (() => false),
    now: options.now ?? (() => T0),
    log: (line) => options.logged?.push(line),
  });

  return { runner, sent, classified, harnesses };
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
    expect(t.sent).toEqual([{ type: 'triage-failed', triageId: 3, error: 'Triage did not finish within 60 seconds: reading #5 took all the time.', context: 'Current time: 2026-11-18 09:31 UTC\n\nIssue 5 text' }]);
    expect(t.classified).toEqual([]);
  });

  it('gives the classifier what is left of the timeout after the context read', async () => {
    let clock = T0;
    const t = triage({ context: async () => ((clock += 20_500), { context: 'Issue 5 text' }) }, { now: () => clock, registered: true });

    await t.runner.run(ACTION);
    expect(t.classified.map(({ timeoutSeconds, message }) => ({ timeoutSeconds, context: message }))).toEqual([{ timeoutSeconds: 40, context: 'Current time: 2026-11-18 09:30 UTC\n\nIssue 5 text' }]);
    expect(t.sent).toMatchObject([{ type: 'triage-succeeded', triageId: 3, playbook: 'fix' }]);
  });

  it('fails a triage in a harness that is not registered, saying which setting to change', async () => {
    const t = triage({ context: async () => ({ context: 'Issue 5 text' }) });

    await t.runner.run(ACTION);
    expect(t.sent).toEqual([{ type: 'triage-failed', triageId: 3, error: 'Triage needs a harness, and acme is not a harness. Change Settings › Models and harnesses › Default model and harness.', context: 'Current time: 2026-11-18 09:30 UTC\n\nIssue 5 text' }]);
  });

  it("classifies in the triage settings' model and effort, a followed family resolved against the harness's list", async () => {
    const opus = { harness: 'acme', label: 'Opus', family: 'opus', coding: true, speeds: [], isDefault: false, from: 'listed', hidden: false, via: null } as const;
    const list: HarnessModels = { from: 'listed', at: T0, providers: [], models: [{ ...opus, id: 'opus', alias: true, efforts: [], speeds: [] }, { ...opus, id: 'opus-9', efforts: ['low', 'high'], speeds: [] }] };
    const t = triage({ context: async () => ({ context: 'Issue 5 text' }) }, { registered: true, triage: { model: { follow: 'opus' }, effort: 'high' }, detection: { settled: async () => {}, status: () => 'ready', reason: () => null, modelList: (id) => (id === 'acme' ? list : null) } });

    await t.runner.run(ACTION);
    // The followed family launches its newest listed ID, never the alias.
    expect(t.classified.map(({ model, effort }) => ({ model, effort }))).toEqual([{ model: 'opus-9', effort: 'high' }]);
  });

  it("classifies in the harness's model and effort in Settings while triage sets none", async () => {
    const t = triage({ context: async () => ({ context: 'Issue 5 text' }) }, { registered: true });

    await t.runner.run(ACTION);
    expect(t.classified.map(({ model, effort }) => ({ model, effort }))).toEqual([{ model: 'acme-1', effort: 'low' }]);
  });

  it('fails a triage with no model chosen anywhere, without asking the harness to classify', async () => {
    const t = triage({ context: async () => ({ context: 'Issue 5 text' }) }, { registered: true, harnesses: {} });

    await t.runner.run(ACTION);
    expect(t.sent).toMatchObject([{ type: 'triage-failed', error: expect.stringMatching(/^Triage cannot run: No model is chosen/) }]);
    expect(t.classified).toEqual([]);
  });

  it("classifies in the harness's model in Settings, warning once, when a model set without a harness belongs to another harness", async () => {
    const logged: string[] = [];
    const t = triage({ context: async () => ({ context: 'Issue 5 text' }) }, { registered: true, triage: { model: 'gpt-9' }, logged });

    t.harnesses.add('other', { label: 'Other', ownsModel: (id: string) => id === 'gpt-9' } as unknown as HarnessDeclaration & Pick<HarnessKind, 'oneShot'>);
    await t.runner.run(ACTION);
    await t.runner.run(ACTION);
    expect(t.classified.map(({ model }) => model)).toEqual(['acme-1', 'acme-1']);
    expect(logged).toEqual(["triage: the model gpt-9 is not a Acme model, so triage uses Acme's model in Settings › Models and harnesses. Change Settings › Triage › Model and harness."]);
  });

  it('fails a triage in a harness that does not triage, with its reason, and asks nothing to classify', async () => {
    const t = triage({ context: async () => ({ context: 'Issue 5 text' }) }, { triage: { harness: 'quiet' } });

    t.harnesses.add('quiet', { label: 'Quiet', ownsModel: () => false, noTriage: () => 'Quiet does not triage yet.' } as unknown as HarnessDeclaration & Pick<HarnessKind, 'oneShot'>);
    await t.runner.run(ACTION);
    expect(t.sent).toMatchObject([{ type: 'triage-failed', error: 'Triage cannot run: Quiet does not triage yet. Change Settings › Triage › Model and harness.' }]);
  });

  it('fails a triage in the harness the triage settings name when it is not registered', async () => {
    const t = triage({ context: async () => ({ context: 'Issue 5 text' }) }, { registered: true, triage: { harness: 'beta' } });

    await t.runner.run(ACTION);
    expect(t.sent).toMatchObject([{ type: 'triage-failed', error: expect.stringContaining('beta is not a harness') }]);
    expect(t.classified).toEqual([]);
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
        modelList: () => null,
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
