import { t } from '@volant/shared/language/serverTexts';
import { posix, win32 } from 'node:path';
import { cliEnvironment } from '@volant/core/exec';
import { runLaunch, versionFailure } from '@volant/core/program';
import type { PlainKey } from '@volant/shared/language/texts';
import type { Detection, Exec, HarnessProgram, HarnessValues, Launch } from '@volant/domain/contract/harness';
import { codeModeEnvironment } from './sessions/codeMode.js';
import { claudeSettings } from './settings.js';

/** Claude Code's sign-in methods as `auth status --json` names them, by the key of the label Volant Code shows; another method shows no label. */
const METHODS: Readonly<Record<string, PlainKey>> = { 'claude.ai': 'claude.subscription.label', console: 'harness.apiKey.label', apiKey: 'harness.apiKey.label' };

/**
 * Claude Code's sign-in from `claude auth status --json`: only `loggedIn` and `authMethod` are read, never its account fields. Null when the
 * output is not that JSON.
 */
export function claudeSignIn(stdout: string): Pick<Detection, 'signedIn' | 'method'> | null {
  let status: unknown;

  try {
    status = JSON.parse(stdout);
  } catch {
    return null;
  }

  if (typeof status !== 'object' || status === null || typeof (status as { loggedIn?: unknown }).loggedIn !== 'boolean') return null;

  const { loggedIn, authMethod } = status as { loggedIn: boolean; authMethod?: unknown };
  const method = typeof authMethod === 'string' && Object.hasOwn(METHODS, authMethod) ? t(METHODS[authMethod]!) : undefined;

  return loggedIn ? { signedIn: true, ...(method === undefined ? {} : { method }) } : { signedIn: false };
}

/** Claude Code's version from `claude --version`, as `2.1.346 (Claude Code)`, with a prerelease suffix kept; null for other output. */
export function claudeVersion(stdout: string): string | null {
  return /^(\d+\.\d+\.\d+(?:-[\w.]+)?) \(Claude Code\)$/.exec(stdout.trim())?.[1] ?? null;
}

/**
 * Claude Code's version and sign-in through its launch, in the environment a new session gets: with Code Mode on, without the credential
 * variables that mode leaves out, so a sign-in the session cannot use does not count.
 */
export async function detectClaude(launch: Launch, ports: { exec: Exec; env: Readonly<Record<string, string | undefined>>; values: HarnessValues }): Promise<Detection | { error: string }> {
  const env = { ...codeModeEnvironment(cliEnvironment(ports.env as NodeJS.ProcessEnv), 'detect', launch.program, null, claudeSettings(ports.values).codeMode) };

  delete env['VOLANT_LAUNCH'];

  const version = await runLaunch(ports.exec, launch, ['--version'], env);
  const found = version.code === 0 ? claudeVersion(version.stdout) : null;

  if (found === null) return { error: versionFailure('Claude Code', version) };

  // Signed out exits 1 with the same JSON.
  const status = await runLaunch(ports.exec, launch, ['auth', 'status', '--json'], env);
  const signIn = status.missing || status.timedOut ? null : claudeSignIn(status.stdout);

  return { version: found, signedIn: signIn?.signedIn ?? null, ...(signIn?.method === undefined ? {} : { method: signIn.method }) };
}

/** Where Claude Code's installers put it on `platform`: its native installer's folder, then npm's and Homebrew's. */
export function claudeCandidates(platform: string, env: Readonly<Record<string, string | undefined>>, home: string): string[] {
  if (platform === 'win32') {
    const appData = env['APPDATA'];

    return [win32.join(home, '.local', 'bin', 'claude.exe'), ...(appData ? [win32.join(appData, 'npm', 'claude.cmd')] : [])];
  }

  return [posix.join(home, '.local', 'bin', 'claude'), posix.join(home, '.claude', 'local', 'claude'), ...(platform === 'darwin' ? ['/opt/homebrew/bin/claude'] : []), '/usr/local/bin/claude'];
}

/** Claude Code's program. 2.1.346 is the version permission prompts (M188) and structured sessions (M174) were both measured on. */
export const CLAUDE_PROGRAM: HarnessProgram = {
  name: 'Claude Code',
  command: 'claude',
  candidates: claudeCandidates,
  minVersion: '2.1.346',
  install: { url: 'https://docs.anthropic.com/en/docs/claude-code/setup' },
  update: ['claude', 'update'],
  signIn: ['claude', 'auth', 'login'],
  detect: detectClaude,
};
