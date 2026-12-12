import { describe, expect, it } from 'vitest';
import { classifierPrompt, classifierSchema, triageChoice, validateClassification } from '../classifier.js';
import { HARNESSES, STUB_HARNESSES } from './harnesses.js';

const choices = [{ name: 'dev:build', description: 'Build', focus: null }];

/** Triage's settings with `harness`, `model` and `effort` as given, in a file whose default harness is `fallback`. */
const triage = (fallback: string, harness: string, model: string | { follow: string }, effort = '') => ({ models: { default: { harness: fallback }, generations: 'newest' as const }, triage: { harness, model, effort, concurrency: 1, timeoutSeconds: 60 } });

describe('triageChoice', () => {
  it.each(['claude-sonnet-5-5', 'Claude-opus-4-1', 'sonnet', 'opus[1m]', 'haiku'])('defaults a Claude model %s on Codex', (model) => {
    expect(triageChoice(triage('codex', '', model), HARNESSES)).toEqual({ harness: 'codex', preference: {}, dropped: model });
  });
  it.each(['gpt-6.1', 'chatgpt-4o-latest', 'codex-mini-latest', 'o3', 'o4-mini'])('defaults an OpenAI model %s on Claude', (model) => {
    expect(triageChoice(triage('claude', '', model), HARNESSES)).toEqual({ harness: 'claude', preference: {}, dropped: model });
  });
  it('preserves matching and unknown model names and an unset override', () => {
    expect(triageChoice(triage('codex', '', 'gpt-6.1'), HARNESSES).preference).toEqual({ model: { id: 'gpt-6.1' } });
    expect(triageChoice(triage('claude', '', 'custom-model'), HARNESSES).preference).toEqual({ model: { id: 'custom-model' } });
    expect(triageChoice(triage('codex', '', ''), HARNESSES)).toEqual({ harness: 'codex', preference: {}, dropped: null });
  });
  it('defaults a model another registered harness owns, whichever harnesses are registered', () => {
    expect(triageChoice(triage('acme', '', 'beta-1'), STUB_HARNESSES).dropped).toBe('beta-1');
    expect(triageChoice(triage('acme', '', 'acme-1'), STUB_HARNESSES).preference).toEqual({ model: { id: 'acme-1' } });
  });
  it('runs in triage.harness with its model as set, a followed family, the harness default and an effort, never dropping a model there', () => {
    expect(triageChoice(triage('claude', 'codex', 'sonnet', 'high'), HARNESSES)).toEqual({ harness: 'codex', preference: { model: { id: 'sonnet' }, effort: 'high' }, dropped: null });
    expect(triageChoice(triage('claude', 'codex', { follow: 'gpt-sol' }), HARNESSES).preference).toEqual({ model: { follow: 'gpt-sol' } });
    expect(triageChoice(triage('claude', '', 'default'), HARNESSES).preference).toEqual({ model: 'default' });
  });
});

describe('classification contract', () => {
  it('offers only the supplied playbooks, ratings and anchors', () => {
    expect(classifierSchema({ choices, rates: false, focusIds: [] })).toEqual({ type: 'object', properties: { playbook: { type: 'string', enum: ['dev:build'] } }, required: ['playbook'], additionalProperties: false });
    expect(classifierSchema({ choices, rates: true, focusIds: ['ticket'] }).properties).toEqual({
      playbook: { type: 'string', enum: ['dev:build'] }, focus: { type: 'string', enum: ['ticket'] },
      immediacy: { type: 'string', enum: ['URGENT', 'BLOCKING', 'NON-BLOCKING'] }, severity: { type: 'string', enum: ['HIGH', 'MED', 'LOW'] },
    });
    expect(classifierPrompt('Choose.\n', false)).toBe('Choose.\n\nThe ticket follows as the user message.');
    expect(classifierPrompt('Choose.', true)).toContain('Set focus to the bracketed id');
  });
  it('validates playbooks and drops unavailable or invalid ratings and focus', () => {
    expect(validateClassification(null, choices, false, [], 'Codex')).toEqual({ error: 'Codex returned no playbook.' });
    expect(validateClassification({}, choices, false, [], 'Claude')).toEqual({ error: 'Claude returned no playbook.' });
    expect(validateClassification({ playbook: 'other' }, choices, false, [], 'Codex')).toEqual({ error: 'Triage chose an unknown playbook: other.' });
    const value = { playbook: 'dev:build', immediacy: 'URGENT', severity: 'HIGH', focus: 'ticket' };
    expect(validateClassification(value, choices, true, ['ticket'], 'Codex')).toEqual(value);
    expect(validateClassification(value, choices, false, [], 'Codex')).toEqual({ playbook: 'dev:build', immediacy: null, severity: null, focus: null });
    expect(validateClassification({ ...value, immediacy: 'bad', severity: 3, focus: null }, choices, true, ['ticket'], 'Codex')).toEqual({ playbook: 'dev:build', immediacy: null, severity: null, focus: null });
  });
});
