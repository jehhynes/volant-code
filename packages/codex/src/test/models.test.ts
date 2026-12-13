import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { codexFamily, codexModel, codexModels, codexVia, newestFirst } from '../models.js';

const recorded = JSON.parse(readFileSync(new URL('./fixtures/model-list.json', import.meta.url), 'utf8')) as { modelList: { data: unknown[] }; modelProviderList: unknown };

const server = (answers: Record<string, unknown | Error>) => ({
  request: async (method: string): Promise<Record<string, unknown>> => {
    const answer = answers[method];

    if (answer instanceof Error) throw answer;
    return answer as Record<string, unknown>;
  },
});

describe('codexModels', () => {
  it('lists every recorded model, hidden ones included, each family newest first', async () => {
    const list = await codexModels(server({ 'model/list': recorded.modelList, 'modelProvider/list': recorded.modelProviderList }), 5);

    expect(list.from).toBe('listed');
    expect(list.at).toBe(5);
    expect(list.models).toHaveLength(14);
    expect(list.providers).toEqual([{ id: 'openai', label: 'OpenAI' }]);
    // gpt-5.6-terra and gpt-5.5 name gpt-6-sol as their successor.
    expect(list.models.filter((one) => one.family === 'gpt-sol').map((one) => one.id)).toEqual(['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.5']);
    expect(list.models[0]).toMatchObject({ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', provider: 'openai', family: 'gpt-sol', generation: '6.2', isDefault: true, hidden: false, coding: null, defaultEffort: 'low', speeds: ['standard', 'priority'], speedLabels: { standard: 'Standard', priority: 'Fast' } });
    expect(list.models[0]!.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    // The recorded provider's base URL is a local endpoint.
    expect(list.models[0]!.via).toBe('endpoint');
    expect(list.models.find((one) => one.id === 'gpt-daybreak-blue-latest')).toMatchObject({ hidden: true, coding: false });
    expect(list.models.find((one) => one.id === 'gpt-5.5')).toMatchObject({ family: 'gpt-sol', generation: '5.5' });
    expect(list.models.find((one) => one.id === 'gpt-6-luna')).toMatchObject({ defaultSpeed: 'priority' });
    expect(list.models[0]).not.toHaveProperty('defaultSpeed');
    expect(codexModel({ model: 'gpt-5.5' }, null)).toMatchObject({ family: 'gpt', generation: '5.5' });
  });

  it('leaves via unknown when the provider list fails, and throws when the model list fails', async () => {
    const list = await codexModels(server({ 'model/list': recorded.modelList, 'modelProvider/list': new Error('no') }), 1);

    expect(list.models[0]!.via).toBeNull();
    await expect(codexModels(server({ 'model/list': new Error('down'), 'modelProvider/list': recorded.modelProviderList }), 1)).rejects.toThrow('down');
  });
});

describe('codexVia', () => {
  it('reads the default provider: its own sign-in, or a configured endpoint', () => {
    expect(codexVia({ data: [{ id: 'openai', baseUrl: null }], defaultProviderId: 'openai' })).toBe('sign-in');
    expect(codexVia({ data: [{ id: 'openai', baseUrl: 'https://api.openai.com/v1' }], defaultProviderId: 'openai' })).toBe('sign-in');
    expect(codexVia({ data: [{ id: 'openai', baseUrl: 'http://127.0.0.1:8319/v1' }], defaultProviderId: 'openai' })).toBe('endpoint');
    expect(codexVia({ data: [{ id: 'proxy', baseUrl: null }], defaultProviderId: 'proxy' })).toBe('endpoint');
    expect(codexVia({ data: [], defaultProviderId: 'x' })).toBeNull();
    expect(codexVia(null)).toBeNull();
  });
});

describe('codexModel', () => {
  it('places other companies by ID, and leaves an unknown one without a provider or family', () => {
    expect(codexModel({ model: 'gemini-4-neon', displayName: 'Gemini 4 Neon' }, 'endpoint')).toMatchObject({ provider: 'google', family: 'gemini-neon', generation: '4', efforts: [], speeds: [] });
    expect(codexModel({ id: 'mystery' }, null)).not.toHaveProperty('provider');
    expect(codexModel({ id: 'mystery' }, null)).not.toHaveProperty('family');
    expect(codexModel({ displayName: 'x' }, null)).toBeNull();
    // Without a display name, the model is named from its ID.
    expect(codexModel({ model: 'gpt-6.3-luna' }, null)?.label).toBe('GPT-6.3 Luna');
  });

  it('keeps a default effort only when the model lists it', () => {
    expect(codexModel({ model: 'gpt-6-sol', supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'high' }, null)).not.toHaveProperty('defaultEffort');
  });
});

describe('codexFamily and newestFirst', () => {
  it('reads families and orders generations numerically', () => {
    expect(codexFamily('gpt-6-luna')).toEqual({ family: 'gpt-luna', generation: '6' });
    expect(codexFamily('codex-auto-review')).toBeNull();

    const model = (id: string) => codexModel({ model: id }, null)!;

    expect(newestFirst(['gpt-5.6-sol', 'x', 'gpt-10-sol', 'gpt-6-sol'].map(model)).map((one) => one.id)).toEqual(['gpt-10-sol', 'gpt-6-sol', 'gpt-5.6-sol', 'x']);
  });
});
