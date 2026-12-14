import { describe, expect, it } from 'vitest';
import { modelName, modelPreferenceSchema, modelRefOf, modelRefSchema, switchRequestSchema } from '../models.js';

describe('modelName', () => {
  it.each([
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ['claude-haiku-5', 'Haiku 5'],
    ['claude-opus-5-5-20261101', 'Opus 5.5'],
    ['gpt-5.5-codex', 'GPT-5.5 Codex'],
    ['gpt-5.5-codex-mini', 'GPT-5.5 Codex Mini'],
    ['gpt-4o', 'GPT-4o'],
  ])('names %s as %s', (id, name) => {
    expect(modelName(id)).toBe(name);
  });

  it.each(['opus', 'acme-large-2', 'claude-opus-5-5[1m]', 'gemini-3-pro'])('keeps %s, which it cannot name', (id) => {
    expect(modelName(id)).toBe(id);
  });
});

describe('model references', () => {
  it('reads a setting\'s ID or followed family, and an older build\'s "default", an empty or an absent value as unset', () => {
    expect(modelRefOf(' claude-opus-5-5 ')).toEqual({ id: 'claude-opus-5-5' });
    expect(modelRefOf({ follow: 'opus' })).toEqual({ follow: 'opus' });
    expect([modelRefOf('default'), modelRefOf(' '), modelRefOf(undefined)]).toEqual([undefined, undefined, undefined]);
  });

  it('refuses "default" on the wire, as only an older page sends it', () => {
    expect(modelRefSchema.parse('default')).toEqual({ error: 'Expected a model: {id} or {follow}.' });
    expect('error' in switchRequestSchema.parse({ model: 'default' })).toBe(true);
    expect(modelRefSchema.parse({ id: 'opus' })).toEqual({ value: { id: 'opus' } });
  });

  it('reads an older environment\'s preference holding "default" without its model', () => {
    expect(modelPreferenceSchema.parse({ harness: 'claude', model: 'default', effort: 'high' })).toEqual({ value: { harness: 'claude', effort: 'high' } });
  });
});
