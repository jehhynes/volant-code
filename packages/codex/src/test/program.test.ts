import { describe, expect, it, vi } from 'vitest';
import type { Exec, ExecResult, Launch } from '@volant/domain/contract/harness';
import { codexCandidates, codexSignIn, codexVersion, detectCodex } from '../program.js';

// `codex login status` writes these lines to stderr, as Codex 0.177.1 printed them; the API key is synthetic.
const CHATGPT = 'Logged in using ChatGPT\n';
const NOT_LOGGED_IN = 'Not logged in\n';
const API_KEY = 'Logged in using an API key - sk-proj-SYNTHETIC\n';

describe('codexVersion', () => {
  it('reads the version Codex prints', () => {
    expect(codexVersion('codex-cli 0.177.1\n')).toBe('0.177.1');
  });

  it('keeps a prerelease suffix', () => {
    expect(codexVersion('codex-cli 0.178.0-alpha.2')).toBe('0.178.0-alpha.2');
  });

  it('refuses other output', () => {
    expect(codexVersion('0.177.1')).toBeNull();
    expect(codexVersion('error: unknown flag')).toBeNull();
  });
});

describe('codexSignIn', () => {
  it('reads a ChatGPT sign-in', () => {
    expect(codexSignIn(CHATGPT)).toEqual({ signedIn: true, method: 'ChatGPT' });
  });

  it('reads a signed-out status', () => {
    expect(codexSignIn(NOT_LOGGED_IN)).toEqual({ signedIn: false });
  });

  it('reads an API key sign-in and nothing of the key', () => {
    const signIn = codexSignIn(API_KEY);

    expect(signIn).toEqual({ signedIn: true, method: 'API key' });
    expect(JSON.stringify(signIn)).not.toContain('SYNTHETIC');
  });

  it('gives no method for an unknown one', () => {
    expect(codexSignIn('Logged in using Something\n')).toEqual({ signedIn: true });
  });

  it('refuses other output', () => {
    expect(codexSignIn('')).toBeNull();
    expect(codexSignIn('error: config.toml is invalid')).toBeNull();
  });
});

describe('detectCodex', () => {
  const launch: Launch = { file: '/opt/codex/bin/codex', args: [], program: '/opt/codex/bin/codex' };
  const result = (change: Partial<ExecResult>): ExecResult => ({ code: 0, stdout: '', stderr: '', missing: false, timedOut: false, ...change });
  const exec = (version: ExecResult, status: ExecResult) => vi.fn<Exec>(async (_file, args) => (args.includes('--version') ? version : status));

  it('reads the version and the sign-in from stderr', async () => {
    const run = exec(result({ stdout: 'codex-cli 0.177.1\n' }), result({ stderr: CHATGPT }));

    await expect(detectCodex(launch, { exec: run })).resolves.toEqual({ version: '0.177.1', signedIn: true, method: 'ChatGPT' });
    expect(run).toHaveBeenCalledWith(launch.file, ['login', 'status'], expect.anything());
  });

  it('reads a signed-out status, which exits 1', async () => {
    const run = exec(result({ stdout: 'codex-cli 0.177.1' }), result({ code: 1, stderr: NOT_LOGGED_IN }));

    await expect(detectCodex(launch, { exec: run })).resolves.toEqual({ version: '0.177.1', signedIn: false });
  });

  it('leaves the sign-in unknown when the status times out', async () => {
    const run = exec(result({ stdout: 'codex-cli 0.177.1' }), result({ code: null, timedOut: true }));

    await expect(detectCodex(launch, { exec: run })).resolves.toEqual({ version: '0.177.1', signedIn: null });
  });

  it.each([
    ['fails', result({ code: 1 })],
    ['times out', result({ code: null, timedOut: true })],
    ['is missing', result({ code: null, missing: true })],
  ])('names Codex when --version %s', async (_case, version) => {
    await expect(detectCodex(launch, { exec: exec(version, result({ stderr: CHATGPT })) })).resolves.toEqual({ error: expect.stringContaining('Codex') });
  });
});

describe('codexCandidates', () => {
  it("lists the Windows installer's and npm's on Windows", () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', APPDATA: 'C:\\Users\\me\\AppData\\Roaming' };

    expect(codexCandidates('win32', env, 'C:\\Users\\me')).toEqual(['C:\\Users\\me\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe', 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd']);
  });

  it('lists none on Windows without its folder variables', () => {
    expect(codexCandidates('win32', {}, 'C:\\Users\\me')).toEqual([]);
  });

  it('lists the home folder on Linux and Homebrew on macOS', () => {
    expect(codexCandidates('linux', {}, '/home/me')).toEqual(['/home/me/.local/bin/codex', '/usr/local/bin/codex']);
    expect(codexCandidates('darwin', {}, '/Users/me')).toEqual(['/opt/homebrew/bin/codex', '/usr/local/bin/codex']);
  });
});
