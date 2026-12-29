import { describe, expect, it, vi } from 'vitest';
import type { HarnessDeclaration, HarnessKind, OneShotInput } from '@volant/domain/contract/harness';
import { registry } from '@volant/shared/registry';
import { triageCall } from '../triageCall.js';

const INPUT = { systemPrompt: 'Group.', message: 'The diff.', schema: { properties: {} }, timeoutSeconds: 300 };

/** A triage call's deps with `acme` as Settings › Triage's harness, its status and its one-shot call as given. */
function deps(acme: Partial<HarnessDeclaration & Pick<HarnessKind, 'oneShot'>>, status: 'ready' | 'signed-out' = 'ready', effort = '') {
  const harnesses = registry<HarnessDeclaration & Pick<HarnessKind, 'oneShot'>>();

  harnesses.add('acme', { label: 'Acme', settings: { fields: [], launch: { permissionMode: 'permissionMode', model: 'model' } }, ownsModel: () => false, ...acme } as never);
  return {
    settings: () => ({ triage: { harness: 'acme', model: '', effort }, models: { default: { harness: 'acme' } }, harnesses: { acme: { model: 'acme-1' } } }) as never,
    harnesses,
    detection: { status: () => status, reason: () => 'Acme is signed out.', modelList: () => ({ from: 'listed', at: 0, providers: [], models: [{ id: 'acme-1', label: 'Acme 1', efforts: [], speeds: [] }] }) as never },
    cwd: 'C:/home/.volant',
  };
}

describe('triageCall', () => {
  it("runs the call on triage's harness and model in a folder with no project instructions, naming the model", async () => {
    const oneShot = vi.fn(async (_input: OneShotInput) => ({ value: { intents: [] } }));
    const call = triageCall(deps({ oneShot }), 'grouping', INPUT);

    expect(call).toMatchObject({ model: 'Acme 1' });
    expect('answer' in call && (await call.answer)).toEqual({ value: { intents: [] } });
    expect(oneShot.mock.calls[0]![0]).toMatchObject({ ...INPUT, model: 'acme-1', cwd: 'C:/home/.volant', task: 'grouping' });
  });

  it("passes the effort Settings › Triage resolves, never the CLI's default", async () => {
    const oneShot = vi.fn(async (_input: OneShotInput) => ({ value: {} }));
    const efforts = deps({ oneShot }, 'ready', 'low');

    efforts.detection.modelList = () => ({ from: 'listed', at: 0, providers: [], models: [{ id: 'acme-1', label: 'Acme 1', efforts: ['low', 'medium', 'high'], speeds: [] }] }) as never;
    triageCall(efforts, 'grouping', INPUT);
    expect(oneShot.mock.calls[0]![0]).toMatchObject({ model: 'acme-1', effort: 'low' });
  });

  it('says why it cannot run: a harness with no one-shot call, one not Ready, or a call that throws', async () => {
    expect(triageCall(deps({ noTriage: () => 'Acme does not triage yet.' }), 'grouping', INPUT)).toEqual({ error: 'Acme does not triage yet. Change Settings › Triage › Model and harness.' });
    expect(triageCall(deps({ oneShot: vi.fn() }, 'signed-out'), 'grouping', INPUT)).toEqual({ error: 'Acme is signed out.' });

    const thrown = triageCall(deps({ oneShot: async () => Promise.reject(new Error('spawn failed')) }), 'grouping', INPUT);

    expect('answer' in thrown && (await thrown.answer)).toEqual({ error: 'grouping failed: spawn failed' });
  });
});
