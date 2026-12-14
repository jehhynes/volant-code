import { describe, expect, it } from 'vitest';
import { claudeCatalog } from '../models.js';
import { claudeOwnsModel } from '../settings.js';

describe('claudeCatalog', () => {
  it('lists each family under its alias, newest first, from 4.5 on', () => {
    const { models, from, providers } = claudeCatalog(3);
    const opus = models.filter((one) => one.family === 'opus');

    expect(from).toBe('catalog');
    expect(providers).toEqual([{ id: 'anthropic', label: 'Anthropic' }]);
    expect(opus.map((one) => one.id)).toEqual(['opus', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-opus-4-5']);
    expect(opus[0]).toMatchObject({ alias: true, label: 'Opus (newest)' });
    expect(opus[1]).toMatchObject({ label: 'Opus 5.5', generation: '5.5', contextWindow: 1_000_000, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], via: 'sign-in', provider: 'anthropic' });
    expect(models.find((one) => one.id === 'claude-haiku-5-5')!.efforts).toEqual([]);
    expect(models.some((one) => one.id === 'claude-sonnet-4')).toBe(false);
    expect([...new Set(models.map((one) => one.family))]).toEqual(['fable', 'opus', 'sonnet', 'haiku', 'mythos']);
    expect(models.filter((one) => one.family === 'mythos').every((one) => one.alias !== true)).toBe(true);
  });

  it('marks the newest Opus alone, and lists Medium as the effort of each model that takes efforts (operator decision 2026-12-14)', () => {
    const { models } = claudeCatalog(3);

    expect(models.filter((one) => one.isDefault).map((one) => one.id)).toEqual(['claude-opus-5-5']);
    expect(models.filter((one) => one.efforts.length > 0).every((one) => one.defaultEffort === 'medium')).toBe(true);
    expect(models.find((one) => one.id === 'claude-haiku-5-5')!.defaultEffort).toBeUndefined();
  });
});

describe('claudeOwnsModel', () => {
  it("owns every catalog alias, a 1M alias and a full Claude ID, and no other harness's model", () => {
    expect(claudeCatalog(1).models.filter((one) => one.alias === true).every((one) => claudeOwnsModel(one.id))).toBe(true);

    expect(claudeOwnsModel('fable')).toBe(true);
    expect(claudeOwnsModel('opus[1m]')).toBe(true);
    expect(claudeOwnsModel('claude-opus-5-5')).toBe(true);
    expect(claudeOwnsModel('gpt-6-sol')).toBe(false);
    expect(claudeOwnsModel('fablex')).toBe(false);
  });
});
