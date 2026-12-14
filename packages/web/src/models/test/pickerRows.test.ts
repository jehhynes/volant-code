import { describe, expect, it } from 'vitest';
import type { ModelProvider, ShownModel } from '@volant/shared/models';
import { choiceText, modelOf, pickerGroups, picked, refOf } from '../pickerRows.js';
import type { PickerHarness } from '../pickerRows.js';

const model = (harness: string, id: string, patch: Partial<ShownModel> = {}): ShownModel => ({
  harness, id, label: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest', ...patch,
});
const anthropic: ModelProvider = { id: 'anthropic', label: 'Anthropic' };
const openai: ModelProvider = { id: 'openai', label: 'OpenAI' };
const harness = (id: string, label: string, providers: ModelProvider[], models: ShownModel[], patch: Partial<PickerHarness> = {}): PickerHarness => ({ id, mark: { id, label, icon: '' }, list: { providers, models }, ...patch });

// Claude lists its alias, Opus 5.5 (its default), an older Opus and Sonnet.
const claude = harness('claude', 'Claude', [anthropic], [
  model('claude', 'opus', { label: 'Opus', family: 'opus', alias: true, shown: false, rule: 'alias' }),
  model('claude', 'claude-opus-5-5', { label: 'Opus 5.5', family: 'opus', provider: 'anthropic', model: 'opus-5.5', efforts: ['low', 'high'], speeds: ['standard', 'fast'], speedLabels: { fast: 'Fast' }, isDefault: true }),
  model('claude', 'claude-opus-5-1', { label: 'Opus 5.1', family: 'opus', provider: 'anthropic', shown: false, rule: 'older' }),
  model('claude', 'claude-sonnet-5', { label: 'Sonnet 5', family: 'sonnet', provider: 'anthropic', efforts: ['high'] }),
]);
// Codex lists GPT and Opus 5.5, and one model hidden by each rule.
const codex = harness('codex', 'Codex', [openai, anthropic], [
  model('codex', 'gpt-6.2', { label: 'GPT 6.2', family: 'gpt', provider: 'openai', isDefault: true }),
  model('codex', 'cx-opus', { label: 'Opus 5.5', family: 'opus', provider: 'anthropic', model: 'opus-5.5' }),
  model('codex', 'gpt-6.1', { label: 'GPT 6.1', family: 'gpt', provider: 'openai', shown: false, rule: 'older' }),
  model('codex', 'mine', { provider: 'openai', shown: false, rule: 'you' }),
  model('codex', 'theirs', { provider: 'openai', shown: false, rule: 'provider' }),
  model('codex', 'routed', { provider: 'openai', shown: false, rule: 'endpoint' }),
  model('codex', 'gpt', { family: 'gpt', alias: true, shown: false, rule: 'alias' }),
  model('codex', 'image', { provider: 'openai', coding: false, shown: false, rule: 'not-coding' }),
  model('codex', 'secret', { provider: 'openai', hidden: true, shown: false, rule: 'harness-hidden' }),
]);

const ids = (groups: ReturnType<typeof pickerGroups>) => groups.flatMap((group) => group.rows.map((row) => row.model.id));

describe('pickerGroups', () => {
  it("lists a harness's shown models under no heading while they span one model provider, and under each provider once they span two, each with what picking it stores", () => {
    expect(pickerGroups(claude)).toEqual([{ provider: null, rows: [{ model: claude.list!.models[1], ref: { follow: 'opus' } }, { model: claude.list!.models[3], ref: { follow: 'sonnet' } }] }]);
    expect(pickerGroups(codex).map((group) => [group.provider, group.rows.map((row) => row.model.label)])).toEqual([
      [{ id: 'openai', label: 'OpenAI' }, ['GPT 6.2']],
      [{ id: 'anthropic', label: 'Anthropic' }, ['Opus 5.5']],
    ]);
  });

  it('adds with Show all what the operator, the endpoint or the generation rule hides, never an alias, a model not for coding or one its harness hides', () => {
    expect(ids(pickerGroups(codex))).toEqual(['gpt-6.2', 'cx-opus']);
    expect(ids(pickerGroups(codex, { all: true }))).toEqual(['gpt-6.2', 'gpt-6.1', 'mine', 'theirs', 'routed', 'cx-opus']);
  });

  it('filters by every word typed, over the model, its family and its model provider, and lists nothing of a harness that cannot run', () => {
    expect(ids(pickerGroups(codex, { query: 'opus anthropic' }))).toEqual(['cx-opus']);
    expect(ids(pickerGroups(codex, { query: 'OpenAI' }))).toEqual(['gpt-6.2']);
    expect(pickerGroups(claude, { query: 'gemini' })).toEqual([]);
    expect(pickerGroups({ ...codex, unavailable: 'Codex is not installed.' })).toEqual([]);
  });
});

describe('refOf and modelOf', () => {
  it("follows only the family's newest in the whole list, even one Models shown hides, and pins any other", () => {
    const models = claude.list!.models;

    expect(refOf(models[1]!, models)).toEqual({ follow: 'opus' });
    expect(refOf(models[2]!, models)).toEqual({ id: 'claude-opus-5-1' });
    expect(refOf({ id: 'custom' }, models)).toEqual({ id: 'custom' });

    // The newest GPT is hidden by a switch, so the shown older one pins its ID rather than following to the hidden one.
    const hiddenNewest = [model('codex', 'gpt-6.3', { family: 'gpt', shown: false, rule: 'you' }), model('codex', 'gpt-6.2', { family: 'gpt' })];

    expect(refOf(hiddenNewest[1]!, hiddenNewest)).toEqual({ id: 'gpt-6.2' });
    expect(pickerGroups(harness('codex', 'Codex', [], hiddenNewest))[0]!.rows[0]!.ref).toEqual({ id: 'gpt-6.2' });
  });

  it("finds the model a reference runs: its ID, an alias's family's newest, the family's newest, or the harness's default", () => {
    const models = claude.list!.models;

    expect(modelOf({ id: 'claude-opus-5-1' }, models)?.label).toBe('Opus 5.1');
    expect(modelOf({ id: 'opus' }, models)?.id).toBe('claude-opus-5-5');
    expect(modelOf({ follow: 'sonnet' }, models)?.id).toBe('claude-sonnet-5');
    expect(modelOf({ follow: 'haiku' }, models)).toBeUndefined();
    expect(modelOf('default', models)?.id).toBe('claude-opus-5-5');
    expect(modelOf(undefined, models)?.id).toBe('claude-opus-5-5');
  });
});

describe('picked', () => {
  it('replaces the harness and model, and keeps the effort and speed only where the new model takes them', () => {
    const [opus, sonnet] = [claude.list!.models[1]!, claude.list!.models[3]!];
    const chosen = { harness: 'codex', model: { id: 'x' }, effort: 'low', speed: 'fast' };

    expect(picked(chosen, 'claude', { follow: 'opus' }, opus)).toEqual({ harness: 'claude', model: { follow: 'opus' }, effort: 'low', speed: 'fast' });
    expect(picked(chosen, 'claude', { follow: 'sonnet' }, sonnet)).toEqual({ harness: 'claude', model: { follow: 'sonnet' } });
    expect(picked({ ...chosen, effort: 'high' }, 'claude', { follow: 'sonnet' }, sonnet)).toEqual({ harness: 'claude', model: { follow: 'sonnet' }, effort: 'high' });
    // A model no list describes, such as a typed ID, keeps both.
    expect(picked(chosen, 'claude', { id: 'typed' }, undefined)).toEqual({ harness: 'claude', model: { id: 'typed' }, effort: 'low', speed: 'fast' });
  });
});

describe('choiceText', () => {
  const text = (value: Parameters<typeof choiceText>[0], fallback?: string) => {
    const shown = choiceText(value, [claude, codex], fallback);

    return { harness: shown.harness?.id, model: shown.model, levels: shown.levels, note: shown.note };
  };

  it('names a followed family by its newest, a pinned ID by its label, the default by its model, and each level by its label', () => {
    expect(text({ harness: 'claude', model: { follow: 'opus' }, effort: 'high', speed: 'fast' })).toEqual({ harness: 'claude', model: 'Opus 5.5', levels: 'High · Fast', note: null });
    expect(text({ harness: 'claude', model: { id: 'claude-sonnet-5' }, speed: 'standard' })).toEqual({ harness: 'claude', model: 'Sonnet 5', levels: 'Standard', note: null });
    // The default names the model it resolves to; with no list, the harness.
    expect(text({ harness: 'codex', model: 'default' })).toEqual({ harness: 'codex', model: 'GPT 6.2', levels: '', note: null });
    // No model chosen names the harness's default model; the fallback names the harness.
    expect(text({}, 'claude')).toEqual({ harness: 'claude', model: 'Opus 5.5', levels: '', note: null });
    // An alias runs its family's newest, which shows.
    expect(text({ harness: 'claude', model: { id: 'opus' } }).note).toBeNull();
  });

  it('notes a model its harness does not list, one Models shown hides, and a harness that cannot run', () => {
    expect(text({ harness: 'claude', model: { id: 'claude-x' } })).toEqual({ harness: 'claude', model: 'claude-x', levels: '', note: 'Not listed by Claude' });
    expect(text({ harness: 'claude', model: { follow: 'haiku' } })).toEqual({ harness: 'claude', model: 'Newest Haiku', levels: '', note: 'Not listed by Claude' });
    expect(text({ harness: 'claude', model: { id: 'claude-opus-5-1' } })).toEqual({ harness: 'claude', model: 'Opus 5.1', levels: '', note: 'Not in Models shown' });
    expect(choiceText({ harness: 'codex', model: { id: 'gpt-6.2' } }, [{ ...codex, unavailable: 'Codex is not installed.' }]).note).toBe('Codex is not installed.');
    // A harness whose list has not been read cannot say.
    expect(choiceText({ harness: 'claude', model: { id: 'claude-x' } }, [{ ...claude, list: null }]).note).toBeNull();
  });

  it('names a model no list labels from its ID: one before the list is read, and one its harness does not list', () => {
    expect(choiceText({ harness: 'claude', model: { id: 'claude-opus-5-5' } }, [{ ...claude, list: null }]).model).toBe('Opus 5.5');
    expect(text({ harness: 'claude', model: { id: 'claude-opus-5-5-20261101' } }).model).toBe('Opus 5.5');
    expect(text({ harness: 'codex', model: { id: 'gpt-6.3-luna' } }).model).toBe('GPT-6.3 Luna');
  });
});
