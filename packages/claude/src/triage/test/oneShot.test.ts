import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { oneShot, oneShotArgs, parseOneShotOutput } from '../oneShot.js';
import type { ClaudeOneShotInput } from '../oneShot.js';
import type { Exec, ExecResult } from '../../exec.js';

const OUTPUT = readFileSync(join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'classifier-output.json'), 'utf8');
const SCHEMA = { type: 'object', properties: { playbook: { type: 'string', enum: ['dev:develop', 'dev:question'] } }, required: ['playbook'], additionalProperties: false };
const INPUT: ClaudeOneShotInput = { launch: { file: 'claude', args: [], program: 'claude' }, settingsPath: join(tmpdir(), 'volant-no-such-dir', 'settings.json'), systemPrompt: 'Classify the issue.', schema: SCHEMA, message: 'Issue #1 text', model: 'claude-sonnet-5', effort: null, timeoutSeconds: 180, cwd: 'C:/home/.volant', task: 'triage' };

const ran = (patch: Partial<ExecResult>): ExecResult => ({ code: 0, stdout: '', stderr: '', missing: false, timedOut: false, ...patch });

describe('oneShotArgs', () => {
  it('runs one-shot with the schema and prompt, and no tools, settings, MCP servers or transcript', () => {
    expect(oneShotArgs(INPUT)).toEqual([
      '-p',
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(SCHEMA),
      '--no-session-persistence',
      '--setting-sources',
      '',
      '--tools',
      '',
      '--strict-mcp-config',
      '--system-prompt',
      'Classify the issue.',
      '--model',
      'claude-sonnet-5',
    ]);
    expect(oneShotArgs({ ...INPUT, model: null }).at(-1)).toBe('Classify the issue.');
  });

  it('passes the effort after the model', () => {
    expect(oneShotArgs({ ...INPUT, effort: 'low' }).slice(-4)).toEqual(['--model', 'claude-sonnet-5', '--effort', 'low']);
  });
});

describe('parseOneShotOutput', () => {
  it('reads structured_output from recorded CLI output', () => {
    expect(parseOneShotOutput(OUTPUT, 'triage')).toEqual({ value: { playbook: 'dev:develop', summary: expect.stringContaining('dev:develop playbook applies') } });
  });

  it.each([
    ['not JSON', 'oops', { error: 'Claude returned output that is not JSON.' }],
    ['an error body', JSON.stringify({ is_error: true, subtype: 'error_max_turns', result: 'limit' }), { error: 'Claude did not finish grouping (error_max_turns): limit' }],
    ['no structured output', JSON.stringify({ subtype: 'success', result: 'text' }), { value: undefined }],
  ])('answers %s', (_case, stdout, answer) => {
    expect(parseOneShotOutput(stdout, 'grouping')).toEqual(answer);
  });
});

describe('oneShot', () => {
  it('sends the message on stdin in the given directory', async () => {
    const exec = vi.fn<Exec>(async () => ran({ stdout: OUTPUT }));

    expect(await oneShot(INPUT, exec)).toMatchObject({ value: { playbook: 'dev:develop' } });
    expect(exec).toHaveBeenCalledWith('claude', oneShotArgs(INPUT), { cwd: 'C:/home/.volant', stdin: 'Issue #1 text', timeoutMs: 180_000, env: {} });
  });

  it('passes the signal that ends the call', async () => {
    const exec = vi.fn<Exec>(async () => ran({ stdout: OUTPUT }));
    const signal = new AbortController().signal;

    await oneShot({ ...INPUT, signal }, exec);

    expect(exec.mock.calls[0]![2].signal).toBe(signal);
  });

  it("runs an absolute claude path with its directory first on PATH", async () => {
    const exec = vi.fn<Exec>(async () => ran({ stdout: OUTPUT }));
    const claudePath = join(tmpdir(), 'nvm', 'bin', 'claude');

    await oneShot({ ...INPUT, launch: { file: claudePath, args: [], program: claudePath } }, exec);

    const env = exec.mock.calls[0]![2].env!;
    expect(env[Object.keys(env).find((name) => name.toUpperCase() === 'PATH')!]!.split(delimiter)[0]).toBe(join(tmpdir(), 'nvm', 'bin'));
  });

  it("passes the routing variables from Claude's user settings, which --setting-sources skips", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'classify-settings-'));
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318', ENABLE_LSP_TOOL: '1' } }));
    const exec = vi.fn<Exec>(async () => ran({ stdout: OUTPUT }));

    try {
      expect(await oneShot({ ...INPUT, settingsPath }, exec)).toMatchObject({ value: { playbook: 'dev:develop' } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    expect(exec.mock.calls[0]![2].env).toEqual({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318' });
  });

  it('fails without running Claude when its settings are not valid JSON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'classify-settings-'));
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, '{ "env": ');
    const exec = vi.fn<Exec>(async () => ran({ stdout: OUTPUT }));

    try {
      expect(await oneShot({ ...INPUT, settingsPath }, exec)).toEqual({ error: expect.stringMatching(/^Claude's settings at .+ are not valid JSON\.$/) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    expect(exec).not.toHaveBeenCalled();
  });

  it('fails with the CLI error, a timeout, or a missing CLI', async () => {
    expect(await oneShot(INPUT, async () => ran({ code: 1, stderr: 'API Error: 529 Overloaded\n' }))).toEqual({ error: 'API Error: 529 Overloaded' });
    expect(await oneShot(INPUT, async () => ran({ code: null, timedOut: true }))).toEqual({ error: 'Claude Code did not finish within 180 seconds.' });
    expect(await oneShot({ ...INPUT, cwd: tmpdir() }, async () => ran({ code: null, missing: true }))).toEqual({ error: 'Claude Code was not found. Install Claude Code, or set its path in Settings.' });
    expect(await oneShot(INPUT, async () => ran({ code: 2 }))).toEqual({ error: 'Claude Code exited with code 2.' });
  });
});
