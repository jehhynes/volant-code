import { describe, expect, it } from 'vitest';
import { registry } from '@volant/shared/registry';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessList } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { HarnessModel, HarnessModels, ShownModel } from '@volant/shared/models';
import type { Config } from '../../settings/config.js';
import { harnessListRoutes, listedChoices } from '../harnessList.js';
import { declared } from '../../routes/test/declared.js';

/** A registered harness whose model is at the `model` key. */
function harness(label: string): HarnessKind {
  return {
    label,
    icon: '',
    program: { name: label, command: label.toLowerCase(), candidates: () => [], install: { url: 'https://example.com' }, signIn: [label.toLowerCase(), 'login'], detect: async () => ({ version: '1.0.0', signedIn: true }) },
    modes: { run: 'only', mode: 'terminal' },
    settings: { fields: [], permissionModes: [], launch: { permissionMode: '', model: 'model' } },
    ownsModel: () => false,
    ownProvider: 'acme-co',
  } as unknown as HarnessKind;
}

const model = (id: string, fields: Partial<HarnessModel> = {}): HarnessModel => ({ harness: 'beta', id, label: id.toUpperCase(), family: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', ...fields });
const CONFIG = { settings: { triage: { model: '' }, models: { default: { harness: 'acme' } }, ui: { extremeEffort: true }, harnesses: { beta: { model: 'b-0', models: { 'b-x': 'hidden' } } } }, playbooks: new Map() } as unknown as Config;

describe('the New session harness list', () => {
  it("offers the harnesses a manual start may use, with each one's shown models, then its configured model", async () => {
    const statuses: Record<string, HarnessStatus> = { acme: 'signed-out', beta: 'ready', gamma: 'not-found' };
    const harnesses = registry<HarnessKind>();

    harnesses.add('acme', harness('Acme'));
    harnesses.add('beta', harness('Beta'));
    harnesses.add('gamma', harness('Gamma'));

    const lists: Record<string, HarnessModels> = { beta: { from: 'listed', at: 1, providers: [], models: [model('b', { alias: true, family: 'b' }), model('b-2', { family: 'b' }), model('b-0', { family: 'b' }), model('b-x')] } };
    const detection = {
      status: (id: string) => statuses[id]!,
      reason: (id: string) => (statuses[id] === 'ready' ? null : statuses[id] === 'signed-out' ? `${id} is signed out.` : `${id} is not installed.`),
      modelList: (id: string) => lists[id] ?? null,
      settled: async () => undefined,
      recheck: async () => undefined,
    };
    const [list] = harnessListRoutes(harnesses, () => CONFIG, detection);
    const reply = declared(HARNESS_LIST, await list!.answer({}, { key: 'page', remote: false }));

    expect(reply.body).toMatchObject({
      harnesses: [{ id: 'acme' }, { id: 'beta' }],
      warnings: { acme: 'Acme is signed out. Sign in with acme login.' },
      unavailable: { gamma: 'gamma is not installed.' },
      statuses: { acme: 'signed-out', beta: 'ready' },
      models: { acme: '', beta: 'b-0' },
      // The alias b stands for its family's newest shown model, b-2; the older generation b-0 is not shown, but it is the configured model.
      modelChoices: { acme: [], beta: [{ id: 'b', label: 'B-2 (newest)' }, { id: 'b-0', label: 'B-0' }] },
      defaults: { acme: { harness: 'acme' }, beta: { harness: 'beta', model: { id: 'b-0' } } },
      extremeEffort: true,
    });
    const body = reply.body as HarnessList;

    expect(body.lists?.['beta']).toMatchObject({ ownProvider: 'acme-co', models: [{ id: 'b', rule: 'alias' }, { id: 'b-2', shown: true }, { id: 'b-0', shown: false, rule: 'older' }, { id: 'b-x', shown: false, rule: 'you' }] });
    expect(body.lists).not.toHaveProperty('acme');
    expect(reply.body).not.toHaveProperty('error');
  });

  it("offers an alias that settings name once, in place of its family's newest shown model", async () => {
    const harnesses = registry<HarnessKind>();

    harnesses.add('beta', harness('Beta'));

    const lists: Record<string, HarnessModels> = { beta: { from: 'listed', at: 1, providers: [], models: [model('b', { alias: true, family: 'b', label: 'B latest' }), model('b-2', { family: 'b' })] } };
    const config = { ...CONFIG, settings: { ...CONFIG.settings, models: { default: { harness: 'beta' } }, harnesses: { beta: { model: 'b' } } } } as unknown as Config;
    const detection = { status: () => 'ready' as const, reason: () => null, modelList: (id: string) => lists[id] ?? null, settled: async () => undefined, recheck: async () => undefined };
    const [list] = harnessListRoutes(harnesses, () => config, detection);
    const reply = declared(HARNESS_LIST, await list!.answer({}, { key: 'page', remote: false }));

    expect(reply.body).toMatchObject({ models: { beta: 'b' }, modelChoices: { beta: [{ id: 'b', label: 'B-2 (newest)' }] }, defaults: { beta: { harness: 'beta', model: { id: 'b' } } } });
  });

  it("offers each family's alias for its newest shown model, other shown models after it, and the harness's own followed model, effort and speed as its defaults", async () => {
    const harnesses = registry<HarnessKind>();

    harnesses.add('beta', harness('Beta'));

    const lists: Record<string, HarnessModels> = {
      beta: { from: 'listed', at: 1, providers: [], models: [model('c', { alias: true, family: 'c' }), model('c-3', { family: 'c', generation: '3' }), model('c-2', { family: 'c', generation: '2' }), model('d-1', { family: 'd' }), model('e')] },
    };
    const config = { ...CONFIG, settings: { ...CONFIG.settings, models: { default: { harness: 'beta' } }, harnesses: { beta: { model: { follow: 'c' }, effort: 'high', speed: 'fast', models: { 'c-2': 'shown' } } } } } as unknown as Config;
    const detection = { status: () => 'ready' as const, reason: () => null, modelList: (id: string) => lists[id] ?? null, settled: async () => undefined, recheck: async () => undefined };
    const [list] = harnessListRoutes(harnesses, () => config, detection);
    const reply = declared(HARNESS_LIST, await list!.answer({}, { key: 'page', remote: false }));

    expect(reply.body).toMatchObject({
      // A followed family names no ID for the legacy configured model.
      models: { beta: '' },
      modelChoices: { beta: [{ id: 'c', label: 'C-3 (newest)' }, { id: 'c-2', label: 'C-2' }, { id: 'd-1', label: 'D-1' }, { id: 'e', label: 'E' }] },
      defaults: { beta: { harness: 'beta', model: { follow: 'c' }, effort: 'high', speed: 'fast' } },
    });
  });

  it("waits for a harness's first detection, so a page that asks as the server starts gets its model list", async () => {
    const harnesses = registry<HarnessKind>();

    harnesses.add('beta', harness('Beta'));

    let status: HarnessStatus = 'checking';
    const lists: Record<string, HarnessModels> = {};
    const waited: Array<[string, number]> = [];
    const detection = {
      status: () => status,
      reason: () => null,
      modelList: (id: string) => lists[id] ?? null,
      settled: async (id: string, ms: number) => {
        waited.push([id, ms]);
        // Detection reads the list after the route asked.
        await new Promise((resolve) => setTimeout(resolve, 0));
        lists[id] = { from: 'listed', at: 1, providers: [], models: [model('b-2', { family: 'b' })] };
        status = 'ready';
      },
      recheck: async () => undefined,
    };
    const [list] = harnessListRoutes(harnesses, () => CONFIG, detection);
    const reply = declared(HARNESS_LIST, await list!.answer({}, { key: 'page', remote: false }));

    expect(waited).toHaveLength(1);
    expect(waited[0]![1]).toBeLessThan(HARNESS_LIST.timeoutMs);
    expect((reply.body as HarnessList).lists?.['beta']?.models).toMatchObject([{ id: 'b-2', label: 'B-2' }]);
  });

  it('looks again at a harness that is not Ready, so one installed since the server started is offered', async () => {
    const statuses: Record<string, HarnessStatus> = { beta: 'not-found' };
    const harnesses = registry<HarnessKind>();

    harnesses.add('beta', harness('Beta'));

    const detection = {
      status: (id: string) => statuses[id]!,
      reason: () => null,
      modelList: () => null,
      settled: async () => undefined,
      recheck: async (id: string) => void (statuses[id] = 'ready'),
    };
    const [list] = harnessListRoutes(harnesses, () => CONFIG, detection);

    expect((await list!.answer({}, { key: 'page', remote: false })).body).toMatchObject({ harnesses: [{ id: 'beta' }], unavailable: {} });
  });
});

describe('listedChoices', () => {
  const shown = (id: string, patch: Partial<ShownModel>): ShownModel => ({ harness: 'claude', id, label: id, family: 'opus', coding: true, efforts: [], speeds: [], isDefault: false, from: 'catalog', hidden: false, via: 'sign-in', shown: true, rule: 'newest', ...patch });

  it("offers a family's alias for its newest, but an older generation shown alone as its own ID", () => {
    const alias = shown('opus', { alias: true, shown: false, rule: 'alias' });

    expect(listedChoices([alias, shown('opus-2', { label: 'Opus 2' }), shown('opus-1', { label: 'Opus 1', shown: false, rule: 'older' })])).toEqual([{ id: 'opus', label: 'Opus 2 (newest)' }]);
    // The newest hidden by the operator: the older one shown is pinned, never offered as the alias that launches the newest.
    expect(listedChoices([alias, shown('opus-2', { label: 'Opus 2', shown: false, rule: 'you' }), shown('opus-1', { label: 'Opus 1', rule: 'you' })])).toEqual([{ id: 'opus-1', label: 'Opus 1' }]);
  });
});

