import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Exec, ExecResult } from '../exec.js';
import { parseModels, readModels } from '../models.js';
import { claudeOwnsModel } from '../settings.js';
import { launchedId, modelsShown } from '@volant/domain/harnesses/models';

// Claude Code 2.1.346, Max sign-in, initialize only; all fields outside models removed.
const recorded = readFileSync(new URL('./fixtures/models.jsonl', import.meta.url), 'utf8');
const answer = (models: unknown): string => JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'models', response: { models } } });
const launch = { file: 'claude-wrapper', args: ['cli'], program: '/tools/claude' };
const result = (overrides: Partial<ExecResult> = {}): ExecResult => ({ code: 0, stdout: recorded, stderr: '', missing: false, timedOut: false, ...overrides });

describe('parseModels', () => {
  it('uses the recorded CLI offers, resolved IDs and per-model capabilities, without inventing Mythos', () => {
    const list = parseModels(recorded, 3);
    expect(list).toMatchObject({ from: 'listed', at: 3, providers: [{ id: 'anthropic', label: 'Anthropic' }] });
    expect(list.models.filter((one) => one.family === 'opus').map((one) => one.id)).toEqual(['opus', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6']);
    expect(list.models.filter((one) => one.isDefault).map((one) => one.id)).toEqual(['claude-opus-5-5']);
    expect(list.models.find((one) => one.id === 'claude-haiku-5-5')).toMatchObject({ efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium', contextWindow: 1_000_000 });
    expect(list.models.find((one) => one.id === 'claude-haiku-4-5-20251001')).toMatchObject({ efforts: [], contextWindow: 200_000 });
    expect(list.models.find((one) => one.id === 'claude-opus-4-6')!.efforts).toEqual(['low', 'medium', 'high', 'max']);
    expect(list.models.some((one) => one.id === 'default' || one.family === 'mythos')).toBe(false);
    expect(list.models.filter((one) => one.alias).every((one) => claudeOwnsModel(one.id))).toBe(true);
  });

  it('deduplicates resolved IDs, sorts versions numerically and keeps unknown models without guessed capabilities', () => {
    const entries = [
      { value: 'opus', resolvedModel: 'claude-opus-5-9', displayName: 'Opus' },
      { value: 'claude-opus-5-10', displayName: 'New Opus', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
      { value: 'claude-opus-5-9', displayName: 'Duplicate' },
      { value: 'custom-model', displayName: 'Custom' },
      { value: 'claude-haiku-4-5', displayName: 'Haiku', supportsEffort: false, supportedEffortLevels: ['medium'] },
    ];
    const list = parseModels(answer(entries), 1);
    expect(list.models.map((one) => one.id)).toEqual(['opus', 'claude-opus-5-10', 'claude-opus-5-9', 'custom-model', 'claude-haiku-4-5']);
    expect(list.models[1]).toMatchObject({ isDefault: true, efforts: ['low', 'high'] });
    expect(list.models[1]!.defaultEffort).toBe('low');
    expect(list.models[3]).toMatchObject({ label: 'Custom', efforts: [], via: null });
    expect(list.models[3]!.contextWindow).toBeUndefined();
    expect(list.models[4]!.efforts).toEqual([]);
    expect(parseModels(answer([]), 1).models).toEqual([]);
    expect(parseModels(answer([{ value: 'sonnet', resolvedModel: 'custom-sonnet', displayName: 'Custom Sonnet' }]), 1).models).toMatchObject([{ id: 'sonnet', family: 'sonnet', alias: true }, { id: 'custom-sonnet', family: 'sonnet' }]);
  });

  it('keeps a custom alias target ahead of older overflow models when following or marking a family', () => {
    const list = parseModels(answer([
      { value: 'opus', resolvedModel: 'us.anthropic.claude-opus-5-5-v1:0', displayName: 'Opus' },
      { value: 'claude-opus-5', displayName: 'Old Opus' },
      { value: 'sonnet', resolvedModel: 'custom-sonnet', displayName: 'Sonnet' },
      { value: 'claude-sonnet-5', displayName: 'Old Sonnet' },
    ]), 1);
    expect(list.models.filter((one) => !one.alias).map((one) => one.id)).toEqual(['us.anthropic.claude-opus-5-5-v1:0', 'claude-opus-5', 'custom-sonnet', 'claude-sonnet-5']);
    expect(list.models.filter((one) => one.isDefault).map((one) => one.id)).toEqual(['us.anthropic.claude-opus-5-5-v1:0']);
    expect(launchedId({ follow: 'sonnet' }, list.models)).toBe('custom-sonnet');
    expect(launchedId({ id: 'opus' }, list.models)).toBe('us.anthropic.claude-opus-5-5-v1:0');
    expect(modelsShown(list.models, { models: {}, providers: {} }, 'anthropic').filter((one) => one.shown).map((one) => one.id)).toEqual(['us.anthropic.claude-opus-5-5-v1:0', 'custom-sonnet']);
  });

  it('fails clearly on refusals, absent responses and malformed entries instead of using a catalog', () => {
    expect(() => parseModels('not json\n{}', 1)).toThrow('did not answer');
    expect(() => parseModels(recorded.replace('"request_id":"models"', '"request_id":"other"'), 1)).toThrow('did not answer');
    expect(() => parseModels(JSON.stringify({ type: 'control_response', response: { request_id: 'models', subtype: 'error', error: 'Unsupported' } }), 1)).toThrow(/^Claude Code refused the model request: Unsupported\.$/);
    expect(() => parseModels(JSON.stringify({ type: 'control_response', response: { request_id: 'models', subtype: 'error', error: 'Not signed in.' } }), 1)).toThrow(/^Claude Code refused the model request: Not signed in\.$/);
    for (const models of [null, {}, [null], [{ value: 'opus' }], [{ value: 'opus', displayName: 'Opus', resolvedModel: 3 }], [{ value: 'opus', displayName: 'Opus', supportedEffortLevels: [3] }]]) {
      expect(() => parseModels(answer(models), 1)).toThrow('in a form Volant Code does not read');
    }
  });
});

describe('readModels', () => {
  it('reads with session routing and restrictions, no hooks or plugins, and cleans up the discovery folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'models-test-'));
    const path = join(dir, 'settings.json');
    writeFileSync(path, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_API_KEY: 'test-key' }, availableModels: ['sonnet'], modelOverrides: { sonnet: 'custom-sonnet' }, hooks: { SessionStart: [] }, enabledPlugins: { example: true } }));
    const exec = vi.fn<Exec>(async (file, args, options) => {
      expect(file).toBe('claude-wrapper');
      expect(args.slice(0, 1)).toEqual(['cli']);
      expect(args).toContain('--no-session-persistence');
      expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
      expect(JSON.parse(args[args.indexOf('--settings') + 1]!)).toEqual({ availableModels: ['sonnet'], modelOverrides: { sonnet: 'custom-sonnet' }, disableAllHooks: true });
      expect(options.replaceEnv).toBe(true);
      expect(options.env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_API_KEY: 'test-key', CLAUDE_CONFIG_DIR: '/injected/config' });
      expect(args.join(' ')).not.toContain('test-key');
      expect(options.env).not.toHaveProperty('VOLANT_LAUNCH');
      expect(options.env).not.toHaveProperty('CLAUDECODE');
      expect(options.stdin!.trim().split('\n').map((line) => JSON.parse(line))).toEqual([{ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }]);
      expect(readdirSync(options.cwd!)).toEqual([]);
      return result();
    });
    try {
      expect((await readModels(launch, path, exec, {}, 7, { CLAUDE_CONFIG_DIR: '/injected/config' })).at).toBe(7);
      expect(existsSync(exec.mock.calls[0]![2].cwd!)).toBe(false);
      const modeExec = vi.fn<Exec>(async (_file, args, options) => {
        const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
        expect(settings.env).toMatchObject({ ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_BASE_URL: 'https://api.anthropic.com', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' });
        expect(options.env).not.toHaveProperty('ANTHROPIC_API_KEY');
        expect(settings.availableModels).toEqual(['sonnet']);
        return result();
      });
      await readModels(launch, path, modeExec, { codeMode: true }, 8);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('reports process, protocol and settings failures and cleans up even when exec throws', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'models-test-'));
    const path = join(dir, 'settings.json');
    const cwds: string[] = [];
    try {
      for (const failure of [result({ timedOut: true, code: null }), result({ code: 1, stderr: 'Signed out' }), result({ stdout: '{}' }), new Error('spawn failed')]) {
        const exec: Exec = async (_file, _args, options) => { cwds.push(options.cwd!); if (failure instanceof Error) throw failure; return failure; };
        await expect(readModels(launch, path, exec, {}, 1)).rejects.toThrow();
      }
      expect(cwds.every((cwd) => !existsSync(cwd))).toBe(true);
      writeFileSync(path, '{secret bad JSON');
      const exec = vi.fn<Exec>();
      await expect(readModels(launch, path, exec, {}, 1)).rejects.toThrow(/^Could not read Claude's settings at .+ as JSON/);
      expect(exec).not.toHaveBeenCalled();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('claudeOwnsModel', () => {
  it('owns Claude aliases and IDs without accepting other model names', () => {
    for (const id of ['fable', 'opus[1m]', 'claude-opus-5-5']) expect(claudeOwnsModel(id)).toBe(true);
    for (const id of ['gpt-6-sol', 'fablex']) expect(claudeOwnsModel(id)).toBe(false);
  });
});
