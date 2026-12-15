import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExecResult } from '@volant/domain/contract/harness';
import { classifierSchema } from '@volant/domain/harnesses/classifier';
import { oneShotCodex } from '../oneShot.js';
import type { CodexOneShotInput } from '../oneShot.js';

let tempFolder: string;
let configDir: string;
let input: CodexOneShotInput;
const CHOICES = [{ name: 'dev:build', description: 'Build', focus: null }];
const ok: ExecResult = { code: 0, stdout: readFileSync(join(import.meta.dirname, '../../test/fixtures/classifier-output.jsonl'), 'utf8'), stderr: '', missing: false, timedOut: false };
beforeEach(() => {
  tempFolder = mkdtempSync(join(tmpdir(), 'triage-codex-'));
  configDir = mkdtempSync(join(tmpdir(), 'triage-codex-config-'));
  input = { launch: { file: 'custom-codex', args: [], program: 'custom-codex' }, env: { CODEX_HOME: join(tempFolder, 'auth') }, configPath: join(configDir, 'config.toml'), cwd: tempFolder, systemPrompt: 'Classify.', schema: classifierSchema({ choices: CHOICES, rates: true, focusIds: ['ticket'] }), message: '[ticket] Fix a typo.', model: null, effort: null, timeoutSeconds: 12, task: 'triage' };
});
afterEach(() => {
  rmSync(tempFolder, { recursive: true, force: true });
  rmSync(configDir, { recursive: true, force: true });
});

describe('oneShotCodex', () => {
  it('runs an isolated ephemeral call with stdin, a strict schema, the configured environment and timeout', async () => {
    const result = await oneShotCodex(input, async (file, args, options) => {
      expect(file).toBe('custom-codex');
      expect(args).toEqual(['exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '-c', 'approval_policy="never"', '-c', 'sandbox_mode="read-only"', '-c', 'project_doc_max_bytes=0', '-c', 'web_search="disabled"', '--disable', 'shell_tool', '--disable', 'apps', '--disable', 'hooks', '--output-schema', join(options.cwd!, 'schema.json'), '--output-last-message', join(options.cwd!, 'answer.json'), '-']);
      expect(options.env).toEqual({ CODEX_HOME: join(tempFolder, 'auth') });
      expect(options.timeoutMs).toBe(12000);
      expect(options.stdin).toContain('Classify.');
      expect(options.stdin).toContain('[ticket] Fix a typo.');
      const schema = JSON.parse(readFileSync(args[args.indexOf('--output-schema') + 1]!, 'utf8'));
      expect(schema.required).toEqual(['playbook', 'focus', 'immediacy', 'severity']);
      expect(schema.additionalProperties).toBe(false);
      writeFileSync(args[args.indexOf('--output-last-message') + 1]!, '{"playbook":"dev:build","immediacy":"NON-BLOCKING","severity":"LOW","focus":"ticket"}');
      return ok;
    });
    expect(result).toEqual({ value: { playbook: 'dev:build', immediacy: 'NON-BLOCKING', severity: 'LOW', focus: 'ticket' } });
    expect(readdirSync(tempFolder)).toEqual([]);
  });
  it("keeps the model endpoint from config.toml ahead of the classifier's own overrides", async () => {
    writeFileSync(input.configPath, 'model_provider = "openai"\nopenai_base_url = "http://127.0.0.1:8319/v1"\n');
    await oneShotCodex(input, async (_file, args) => {
      expect(args.slice(6, 14)).toEqual(['-c', 'model_provider="openai"', '-c', 'openai_base_url="http://127.0.0.1:8319/v1"', '-c', 'approval_policy="never"', '-c', 'sandbox_mode="read-only"']);
      writeFileSync(args[args.indexOf('--output-last-message') + 1]!, '{"playbook":"dev:build","immediacy":"NON-BLOCKING","severity":"LOW","focus":"ticket"}');
      return ok;
    });
  });
  it('fails without running Codex when config.toml cannot be read', async () => {
    let ran = false;
    expect(await oneShotCodex({ ...input, configPath: configDir }, async () => {
      ran = true;
      return ok;
    })).toEqual({ error: expect.stringMatching(/^Codex's config at .+ could not be read/) });
    expect(ran).toBe(false);
  });
  it('passes an explicit model, effort and signal', async () => {
    const signal = new AbortController().signal;

    expect(await oneShotCodex({ ...input, model: 'custom-model', effort: 'low', signal }, async (_file, args, options) => {
      expect(options.signal).toBe(signal);
      expect(args.slice(-5)).toEqual(['-c', 'model_reasoning_effort="low"', '--model', 'custom-model', '-']);
      writeFileSync(args[args.indexOf('--output-last-message') + 1]!, '{"playbook":"dev:build"}');
      return ok;
    })).toEqual({ value: { playbook: 'dev:build' } });
  });
  it.each([
    [{ ...ok, missing: true }, 'Codex was not found. Install it or set its path in Settings.'],
    [{ ...ok, timedOut: true }, 'Codex did not finish triage within 12 seconds.'],
    [{ ...ok, stdout: '{"type":"turn.failed","error":{"message":"Quota exhausted"}}' }, 'Codex did not finish triage: Quota exhausted'],
    [{ ...ok, code: 1, stderr: 'API refused' }, 'API refused'],
    [{ ...ok, code: 1 }, 'Codex did not finish triage (exit code 1).'],
    [{ ...ok, stdout: '' }, 'Codex did not finish triage (exit code 0).'],
    [ok, 'Codex returned no valid JSON triage result.'],
  ] as const)('reports CLI failures and missing output, then removes temporary files (%j)', async (output, error) => {
    expect(await oneShotCodex(input, async () => output)).toEqual({ error });
    expect(readdirSync(tempFolder)).toEqual([]);
  });
  it('answers the JSON as written, unchecked, and fails on text that is not JSON', async () => {
    const answer = (text: string) => oneShotCodex(input, async (_file, args) => {
      writeFileSync(args[args.indexOf('--output-last-message') + 1]!, text);
      return ok;
    });

    expect(await answer('{"playbook":"unknown"}')).toEqual({ value: { playbook: 'unknown' } });
    expect(await answer('bad json')).toEqual({ error: 'Codex returned no valid JSON triage result.' });
    expect(readdirSync(tempFolder)).toEqual([]);
  });
  it('cleans temporary files after a spawn exception', async () => {
    await expect(oneShotCodex(input, async () => { throw new Error('spawn failed'); })).rejects.toThrow('spawn failed');
    expect(readdirSync(tempFolder)).toEqual([]);
  });
});
