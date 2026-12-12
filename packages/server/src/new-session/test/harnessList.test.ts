import { describe, expect, it } from 'vitest';
import { registry } from '@volant/shared/registry';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessStatus } from '@volant/shared/routes/harnessRoutes';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { Config } from '../../settings/config.js';
import { harnessListRoutes } from '../harnessList.js';
import { declared } from '../../routes/test/declared.js';

/** A registered harness with no models of its own; `models` runs `reading` first, as a CLI's model list may take a while. */
function harness(label: string, reading: () => void = () => {}): HarnessKind {
  return {
    label,
    icon: '',
    program: { name: label, command: label.toLowerCase(), candidates: () => [], install: { url: 'https://example.com' }, signIn: [label.toLowerCase(), 'login'], detect: async () => ({ version: '1.0.0', signedIn: true }) },
    modes: { run: 'only', mode: 'terminal' },
    settings: { fields: [], permissionModes: [], launch: { permissionMode: '', model: '' } },
    ownsModel: () => false,
    models: async () => {
      reading();
      await Promise.resolve();
      return { configured: '', choices: [] };
    },
  } as unknown as HarnessKind;
}

const CONFIG = { settings: { triage: { model: '' }, models: { default: { harness: 'acme' } }, harnesses: {} }, playbooks: new Map() } as unknown as Config;

describe('the New session harness list', () => {
  it('answers from one reading of the statuses, though a status changes while the models are read', async () => {
    const statuses: Record<string, HarnessStatus> = { acme: 'signed-out', beta: 'ready' };
    const harnesses = registry<HarnessKind>();

    // Acme is removed while its models are read; the answer still offers it as it was when the list was asked for.
    harnesses.add('acme', harness('Acme', () => (statuses['acme'] = 'not-found')));
    harnesses.add('beta', harness('Beta'));

    const detection = { status: (id: string) => statuses[id]!, reason: (id: string) => (statuses[id] === 'ready' ? null : statuses[id] === 'signed-out' ? `${id} is signed out.` : `${id} is not installed.`) };
    const [list] = harnessListRoutes(harnesses, () => CONFIG, detection);
    const reply = declared(HARNESS_LIST, await list!.answer({}, { key: 'page', remote: false }));

    expect(reply.body).toMatchObject({
      harnesses: [{ id: 'acme' }, { id: 'beta' }],
      warnings: { acme: 'Acme is signed out. Sign in with acme login.' },
      unavailable: {},
      statuses: { acme: 'signed-out', beta: 'ready' },
    });
    expect(reply.body).not.toHaveProperty('error');
  });
});
