import { describe, expect, it } from 'vitest';
import { registry } from '@volant/shared/registry';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessList } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessStatus } from '@volant/shared/routes/harnessRoutes';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { HarnessModel, HarnessModels } from '@volant/shared/models';
import type { Config } from '../../settings/config.js';
import { harnessListRoutes } from '../harnessList.js';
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

const model = (id: string, fields: Partial<HarnessModel> = {}): HarnessModel => ({ harness: 'beta', id, label: id.toUpperCase(), coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', ...fields });
const CONFIG = { settings: { triage: { model: '' }, models: { default: { harness: 'acme' }, generations: 'newest' }, harnesses: { beta: { model: 'b-0', models: { 'b-x': 'hidden' } } } }, playbooks: new Map() } as unknown as Config;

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
    };
    const [list] = harnessListRoutes(harnesses, () => CONFIG, detection);
    const reply = declared(HARNESS_LIST, await list!.answer({}, { key: 'page', remote: false }));

    expect(reply.body).toMatchObject({
      harnesses: [{ id: 'acme' }, { id: 'beta' }],
      warnings: { acme: 'Acme is signed out. Sign in with acme login.' },
      unavailable: { gamma: 'gamma is not installed.' },
      statuses: { acme: 'signed-out', beta: 'ready' },
      models: { acme: '', beta: 'b-0' },
      // The alias b is offered by no setting; the older generation b-0 is not shown, but it is the configured model.
      modelChoices: { acme: [], beta: [{ id: 'b-2', label: 'B-2' }, { id: 'b-0', label: 'B-0' }] },
    });
    const body = reply.body as HarnessList;

    expect(body.lists?.['beta']).toMatchObject({ ownProvider: 'acme-co', models: [{ id: 'b', rule: 'alias' }, { id: 'b-2', shown: true }, { id: 'b-0', shown: false, rule: 'older' }, { id: 'b-x', shown: false, rule: 'you' }] });
    expect(body.lists).not.toHaveProperty('acme');
    expect(reply.body).not.toHaveProperty('error');
  });

  it('offers an alias that settings name, after the shown models, with its list label', async () => {
    const harnesses = registry<HarnessKind>();

    harnesses.add('beta', harness('Beta'));

    const lists: Record<string, HarnessModels> = { beta: { from: 'listed', at: 1, providers: [], models: [model('b', { alias: true, family: 'b', label: 'B latest' }), model('b-2', { family: 'b' })] } };
    const config = { ...CONFIG, settings: { ...CONFIG.settings, models: { default: { harness: 'beta' }, generations: 'newest' }, harnesses: { beta: { model: 'b' } } } } as unknown as Config;
    const detection = { status: () => 'ready' as const, reason: () => null, modelList: (id: string) => lists[id] ?? null };
    const [list] = harnessListRoutes(harnesses, () => config, detection);
    const reply = declared(HARNESS_LIST, await list!.answer({}, { key: 'page', remote: false }));

    expect(reply.body).toMatchObject({ models: { beta: 'b' }, modelChoices: { beta: [{ id: 'b-2', label: 'B-2' }, { id: 'b', label: 'B latest' }] } });
  });
});
