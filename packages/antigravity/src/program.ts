import { posix, win32 } from 'node:path';
import { runLaunch, versionFailure } from '@volant/core/program';
import type { Detection, Exec, HarnessProgram, Launch } from '@volant/domain/contract/harness';

/** `agy --version` prints the bare version, such as `1.5.31`; null for other output. */
export function agyVersion(stdout: string): string | null {
  return /^(\d+\.\d+\.\d+(?:-[\w.]+)?)$/.exec(stdout.trim())?.[1] ?? null;
}

/**
 * The sign-in from `agy login --status`, which exits 0 when signed in and 1 when not, printing "Signed in as <account> (Google OAuth)."; only a
 * known method in its brackets is kept, never the account. Null for another exit code.
 */
export function agySignIn(code: number | null, output: string): Pick<Detection, 'signedIn' | 'method'> | null {
  if (code === 1) return { signedIn: false };
  if (code !== 0) return null;

  const method = /\((Google OAuth|API key|Vertex AI)\)\.?\s*$/m.exec(output)?.[1];

  return { signedIn: true, ...(method === undefined ? {} : { method }) };
}

/** Antigravity's version and sign-in through its launch. */
export async function detectAntigravity(launch: Launch, ports: { exec: Exec }): Promise<Detection | { error: string }> {
  const version = await runLaunch(ports.exec, launch, ['--version']);
  const found = version.code === 0 ? agyVersion(version.stdout) : null;

  if (found === null) return { error: versionFailure('Antigravity', version) };

  const status = await runLaunch(ports.exec, launch, ['login', '--status']);
  const signIn = status.missing || status.timedOut ? null : agySignIn(status.code, `${status.stdout}\n${status.stderr}`);

  return { version: found, signedIn: signIn?.signedIn ?? null, ...(signIn?.method === undefined ? {} : { method: signIn.method }) };
}

/** Where Antigravity's install scripts put `agy` on `platform`: `%LOCALAPPDATA%\agy\bin` on Windows, `~/.local/bin` elsewhere. */
export function agyCandidates(platform: string, env: Readonly<Record<string, string | undefined>>, home: string): string[] {
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'];

    return local ? [win32.join(local, 'agy', 'bin', 'agy.exe')] : [];
  }

  return [posix.join(home, '.local', 'bin', 'agy')];
}

/** Antigravity's program. 1.5.30 is the version the AG15 to AG27 experiments were run on. */
export const AGY_PROGRAM: HarnessProgram = {
  name: 'Antigravity CLI',
  command: 'agy',
  candidates: agyCandidates,
  minVersion: '1.5.30',
  install: { url: 'https://antigravity.google/docs/cli' },
  update: ['agy', 'update'],
  signIn: ['agy', 'login'],
  detect: detectAntigravity,
};
