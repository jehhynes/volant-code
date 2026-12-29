import { t } from '@volant/shared/language/serverTexts';
import { posix, win32 } from 'node:path';
import { runLaunch, versionFailure } from '@volant/core/program';
import type { Detection, Exec, HarnessProgram, Launch } from '@volant/domain/contract/harness';

/**
 * Codex's sign-in from `codex login status`, which writes "Logged in using ChatGPT", "Logged in using an API key - …" or "Not logged in" to
 * stderr; only a known method is kept, never the key. Null for any other output.
 */
export function codexSignIn(output: string): Pick<Detection, 'signedIn' | 'method'> | null {
  if (/^Not logged in\b/m.test(output)) return { signedIn: false };
  if (/^Logged in using ChatGPT\s*$/m.test(output)) return { signedIn: true, method: 'ChatGPT' };
  if (/^Logged in using an API key\b/m.test(output)) return { signedIn: true, method: t('harness.apiKey.label') };

  return /^Logged in\b/m.test(output) ? { signedIn: true } : null;
}

/** Codex's version from `codex --version`, as `codex-cli 0.177.1`, with a prerelease suffix kept; null for other output. */
export function codexVersion(stdout: string): string | null {
  return /^codex-cli (\d+\.\d+\.\d+(?:-[\w.]+)?)$/.exec(stdout.trim())?.[1] ?? null;
}

/** Codex's version and sign-in through its launch. */
export async function detectCodex(launch: Launch, ports: { exec: Exec }): Promise<Detection | { error: string }> {
  const version = await runLaunch(ports.exec, launch, ['--version']);
  const found = version.code === 0 ? codexVersion(version.stdout) : null;

  if (found === null) return { error: versionFailure('Codex', version) };

  const status = await runLaunch(ports.exec, launch, ['login', 'status']);
  const signIn = status.missing || status.timedOut ? null : codexSignIn(`${status.stdout}\n${status.stderr}`);

  return { version: found, signedIn: signIn?.signedIn ?? null, ...(signIn?.method === undefined ? {} : { method: signIn.method }) };
}

/** Where Codex's installers put it on `platform`: its Windows installer's folder, then npm's and Homebrew's. */
export function codexCandidates(platform: string, env: Readonly<Record<string, string | undefined>>, home: string): string[] {
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'];
    const appData = env['APPDATA'];

    return [...(local ? [win32.join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')] : []), ...(appData ? [win32.join(appData, 'npm', 'codex.cmd')] : [])];
  }

  return [...(platform === 'darwin' ? ['/opt/homebrew/bin/codex'] : [posix.join(home, '.local', 'bin', 'codex')]), '/usr/local/bin/codex'];
}

/** Codex's program. 0.177.1 is the version approvals through the app-server (M189) were measured on. */
export const CODEX_PROGRAM: HarnessProgram = {
  name: 'Codex',
  command: 'codex',
  candidates: codexCandidates,
  minVersion: '0.177.1',
  install: { url: 'https://developers.openai.com/codex/cli', command: 'npm install -g @openai/codex' },
  update: ['codex', 'update'],
  signIn: ['codex', 'login'],
  detect: detectCodex,
};
