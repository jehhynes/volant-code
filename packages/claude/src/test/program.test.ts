import { describe, expect, it, vi } from 'vitest';
import type { Exec, ExecOptions, ExecResult, HarnessValues, Launch } from '@volant/domain/contract/harness';
import { claudeCandidates, claudeSignIn, claudeVersion, detectClaude } from '../program.js';

// `claude auth status --json` as Claude Code 2.1.346 printed it, with the account fields replaced by synthetic values.
const SIGNED_IN = JSON.stringify({
  loggedIn: true,
  authMethod: 'claude.ai',
  apiProvider: 'firstParty',
  analyticsDisabled: false,
  projectsDirectory: '/home/me/.claude/projects',
  configDirectory: '/home/me/.claude',
  loginExpiresAt: '2027-01-06T21:45:08.952Z',
  consoleProfileSignInOffered: true,
  email: 'someone@example.test',
  orgId: '00000000-0000-0000-0000-000000000000',
  orgName: 'Example Org',
  subscriptionType: 'team',
  storedClaudeAiLogin: true,
  planTier: 'other',
}, null, 2);
const SIGNED_OUT = JSON.stringify({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }, null, 2);

describe('claudeVersion', () => {
  it('reads the version Claude Code prints', () => {
    expect(claudeVersion('2.1.346 (Claude Code)\n')).toBe('2.1.346');
  });

  it('keeps a prerelease suffix', () => {
    expect(claudeVersion('2.2.0-beta.1 (Claude Code)')).toBe('2.2.0-beta.1');
  });

  it('refuses other output', () => {
    expect(claudeVersion('command not found: claude')).toBeNull();
    expect(claudeVersion('2.1.346')).toBeNull();
    expect(claudeVersion('')).toBeNull();
  });
});

describe('claudeSignIn', () => {
  it('reads a subscription sign-in and nothing of the account', () => {
    const signIn = claudeSignIn(SIGNED_IN);
    const shown = JSON.stringify(signIn);

    expect(signIn).toEqual({ signedIn: true, method: 'Claude subscription' });
    for (const account of ['someone@example.test', 'Example Org', '00000000-0000-0000-0000-000000000000', 'team']) expect(shown).not.toContain(account);
  });

  it('reads a signed-out status', () => {
    expect(claudeSignIn(SIGNED_OUT)).toEqual({ signedIn: false });
  });

  it('gives no method for an unknown one', () => {
    expect(claudeSignIn(JSON.stringify({ loggedIn: true, authMethod: 'something-new' }))).toEqual({ signedIn: true });
  });

  it('refuses output that is not the status JSON', () => {
    expect(claudeSignIn('Not logged in')).toBeNull();
    expect(claudeSignIn('{"authMethod": "claude.ai"}')).toBeNull();
    expect(claudeSignIn('null')).toBeNull();
  });
});

describe('detectClaude', () => {
  const launch: Launch = { file: '/opt/claude/bin/claude', args: [], program: '/opt/claude/bin/claude' };
  const result = (change: Partial<ExecResult>): ExecResult => ({ code: 0, stdout: '', stderr: '', missing: false, timedOut: false, ...change });
  const values = (codeMode: boolean): HarnessValues => ({ enabled: true, path: '', model: '', permissionMode: 'default', codeMode });

  /** An exec answering `--version` and `auth status --json` with the given results. */
  function exec(version: ExecResult, status: ExecResult) {
    return vi.fn<Exec>(async (_file, args) => (args.includes('--version') ? version : status));
  }

  it('reads the version and sign-in', async () => {
    const run = exec(result({ stdout: '2.1.346 (Claude Code)\n' }), result({ stdout: SIGNED_IN }));

    await expect(detectClaude(launch, { exec: run, env: { PATH: '/usr/bin' }, values: values(false) })).resolves.toEqual({ version: '2.1.346', signedIn: true, method: 'Claude subscription' });
  });

  it('reads a signed-out status, which exits 1', async () => {
    const run = exec(result({ stdout: '2.1.346 (Claude Code)' }), result({ code: 1, stdout: SIGNED_OUT }));

    await expect(detectClaude(launch, { exec: run, env: {}, values: values(false) })).resolves.toEqual({ version: '2.1.346', signedIn: false });
  });

  it('leaves the sign-in unknown when the status times out', async () => {
    const run = exec(result({ stdout: '2.1.346 (Claude Code)' }), result({ code: null, timedOut: true }));

    await expect(detectClaude(launch, { exec: run, env: {}, values: values(false) })).resolves.toEqual({ version: '2.1.346', signedIn: null });
  });

  it.each([
    ['fails', result({ code: 1, stderr: 'error' })],
    ['times out', result({ code: null, timedOut: true })],
    ['is missing', result({ code: null, missing: true })],
    ['prints something else', result({ stdout: 'hello' })],
  ])('names Claude Code when --version %s', async (_case, version) => {
    const run = exec(version, result({ stdout: SIGNED_IN }));
    const found = await detectClaude(launch, { exec: run, env: {}, values: values(false) });

    expect(found).toEqual({ error: expect.stringContaining('Claude Code') });
  });

  /** The environments the probes ran with. */
  const envs = (run: ReturnType<typeof exec>): ExecOptions[] => run.mock.calls.map(([, , options]) => options);

  it("leaves out the API key that Code Mode's sessions do not get", async () => {
    const run = exec(result({ stdout: '2.1.346 (Claude Code)' }), result({ stdout: SIGNED_IN }));

    await detectClaude(launch, { exec: run, env: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-ant-SYNTHETIC' }, values: values(true) });

    expect(envs(run)).toHaveLength(2);
    for (const options of envs(run)) {
      expect(options.replaceEnv).toBe(true);
      expect(options.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    }
  });

  it('keeps the API key without Code Mode', async () => {
    const run = exec(result({ stdout: '2.1.346 (Claude Code)' }), result({ stdout: SIGNED_IN }));

    await detectClaude(launch, { exec: run, env: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-ant-SYNTHETIC' }, values: values(false) });

    for (const options of envs(run)) {
      expect(options.replaceEnv).toBe(true);
      expect(options.env).toHaveProperty('ANTHROPIC_API_KEY', 'sk-ant-SYNTHETIC');
    }
  });
});

describe('claudeCandidates', () => {
  it("lists the native installer's and npm's on Windows", () => {
    expect(claudeCandidates('win32', { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'C:\\Users\\me')).toEqual(['C:\\Users\\me\\.local\\bin\\claude.exe', 'C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd']);
  });

  it('leaves out npm on Windows without APPDATA', () => {
    expect(claudeCandidates('win32', {}, 'C:\\Users\\me')).toEqual(['C:\\Users\\me\\.local\\bin\\claude.exe']);
  });

  it('lists Homebrew on macOS only', () => {
    const linux = claudeCandidates('linux', {}, '/home/me');
    const mac = claudeCandidates('darwin', {}, '/Users/me');

    expect(linux).toEqual(['/home/me/.local/bin/claude', '/home/me/.claude/local/claude', '/usr/local/bin/claude']);
    expect(mac).toEqual(['/Users/me/.local/bin/claude', '/Users/me/.claude/local/claude', '/opt/homebrew/bin/claude', '/usr/local/bin/claude']);
  });
});
