import { t } from '@volant/shared/language/serverTexts';
import { existsSync } from 'node:fs';
import type { ExecResult } from '@volant/domain/contract/harness';
import { executableDirOnPath } from '@volant/core/exec';

export { cliEnvironment, spawnExec } from '@volant/core/exec';
export type { Exec, ExecOptions, ExecResult } from '@volant/domain/contract/harness';

/**
 * The message for a failed run: the CLI's own error output when it gave one. `cwd` is the run's working directory, whose absence also fails
 * with ENOENT. It names no program path, as paired devices read it.
 */
export function failureOf(result: ExecResult, timeoutMs: number, options: { cwd?: string } = {}): string {
  if (result.missing) {
    return options.cwd !== undefined && !existsSync(options.cwd) ? t('claude.noDirectory.error', { folder: options.cwd }) : t('claude.notFound.error');
  }

  if (result.timedOut) {
    return t('claude.slow.error', { seconds: String(timeoutMs / 1000) });
  }

  return result.stderr.trim() || resultText(result.stdout) || result.stdout.trim() || t('claude.exited.error', { code: String(String(result.code)) });
}

/**
 * The `result` text of `--output-format json` output, a result object or, with `--verbose`, an array ending in one, so a failed run such as one
 * at the usage limit shows Claude's message rather than the JSON. Null when the output is not such JSON.
 */
function resultText(stdout: string): string | null {
  let output: unknown;

  try {
    output = JSON.parse(stdout);
  } catch {
    return null;
  }

  const messages: unknown[] = Array.isArray(output) ? output : [output];
  const message = messages.reverse().find((entry) => (entry as { type?: unknown } | null)?.type === 'result') as { result?: unknown } | undefined;
  const text = message?.result;

  return typeof text === 'string' && text.trim() !== '' ? text.trim() : null;
}

/** The variables every Claude Code run gets: an absolute `harnesses.claude.path`'s directory first on PATH. */
export function claudeEnvironment(claudePath: string): Record<string, string> {
  return executableDirOnPath(claudePath);
}
