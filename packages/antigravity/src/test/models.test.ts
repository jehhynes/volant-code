import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ExecResult } from '@volant/domain/contract/harness';
import { antigravityModels, familyOf, normalize, parseVariants, reverse, splitVariant, variantOf } from '../models.js';

const LISTED = readFileSync(join(import.meta.dirname, 'fixtures', 'agy-models.txt'), 'utf8');

describe('Antigravity models', () => {
  it('reads `agy models` as one logical model per variant family, with the efforts its variants list, lowest first', () => {
    const models = normalize(parseVariants(LISTED));
    const by = (id: string) => models.find((one) => one.id === id);

    expect(models.map((one) => one.id)).toEqual(['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon', 'claude-opus-5-5', 'claude-sonnet-5-5']);
    expect(by('gemini-4-hydrogen')).toMatchObject({ label: 'Gemini 4 Hydrogen', provider: 'google', family: 'gemini-hydrogen', generation: '4', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium', hidden: false, via: 'sign-in', isDefault: false });
    expect(by('gemini-4-carbon')?.efforts).toEqual(['low', 'medium', 'high']);
    // The first Gemini model listed is the one the harness marks.
    expect(models.filter((one) => one.isDefault).map((one) => one.id)).toEqual(['gemini-4-neon']);
  });

  it('hides Orchestrator, which takes no effort, and counts another company’s models as served through an endpoint', () => {
    const models = normalize(parseVariants(LISTED));

    expect(models.find((one) => one.id === 'gemini-pro-orchestrator')).toMatchObject({ label: 'Orchestrator (Carbon)', efforts: [], hidden: true });
    expect(models.find((one) => one.id === 'claude-opus-5-5')).toMatchObject({ provider: 'anthropic', family: 'claude-opus', generation: '5.5', via: 'endpoint', hidden: false });
  });

  it('maps a logical model and effort to the variant and back, refusing a name no listed variant gives', () => {
    const models = normalize(parseVariants(LISTED));

    expect(variantOf('gemini-4-hydrogen', 'low')).toBe('gemini-4-hydrogen-low');
    expect(variantOf('gemini-pro-orchestrator', null)).toBe('gemini-pro-orchestrator');
    expect(reverse('gemini-4-neon-xhigh', models)).toEqual({ model: 'gemini-4-neon', effort: 'xhigh' });
    expect(reverse('gemini-4-carbon-xhigh', models)).toBeNull();
    expect(reverse('gemini-9-iron-low', models)).toBeNull();
    expect(splitVariant('gemini-pro-orchestrator-argon')).toEqual({ model: 'gemini-pro-orchestrator-argon', effort: null });
    expect(familyOf('gemini-pro-orchestrator')).toBeNull();
  });

  it('reads the list through the launch, and fails when it lists none', async () => {
    const answer = (stdout: string, code = 0): ExecResult => ({ code, stdout, stderr: '', missing: false, timedOut: false });
    const exec = vi.fn(async () => answer(LISTED));
    const list = await antigravityModels(exec, { file: 'agy', args: [], program: 'agy' }, 5);

    expect(exec).toHaveBeenCalledWith('agy', ['models'], expect.objectContaining({ timeoutMs: expect.any(Number) }));
    expect(list).toMatchObject({ from: 'listed', at: 5, providers: [{ id: 'google', label: 'Google' }, { id: 'anthropic', label: 'Anthropic' }] });
    await expect(antigravityModels(async () => answer('Fetching available models...\n'), { file: 'agy', args: [], program: 'agy' }, 5)).rejects.toThrow('agy models listed no models.');
    await expect(antigravityModels(async () => answer('', 1), { file: 'agy', args: [], program: 'agy' }, 5)).rejects.toThrow('(exit code 1)');
  });
});
