import { describe, expect, it } from 'vitest';
import { modelName } from '../models.js';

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
