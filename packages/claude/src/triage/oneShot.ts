import { t } from '@volant/shared/language/serverTexts';
import type { Launch, OneShotInput, OneShotResult } from '@volant/domain/contract/harness';
import type { Exec } from '../exec.js';
import { claudeEnvironment, failureOf } from '../exec.js';
import { claudeRouting } from '../routing.js';

export interface ClaudeOneShotInput extends OneShotInput {
  launch: Launch;
  /** Claude's user settings, whose routing variables the run gets. */
  settingsPath: string;
}

/** A one-shot call with no tools, settings, MCP servers or saved transcript. */
export function oneShotArgs(input: OneShotInput): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(input.schema),
    '--no-session-persistence',
    // Each variadic option is followed by another flag, so later values are not read as its arguments.
    '--setting-sources',
    '',
    '--tools',
    '',
    '--strict-mcp-config',
    '--system-prompt',
    input.systemPrompt,
    ...(input.model === null ? [] : ['--model', input.model]),
    ...(input.effort === null ? [] : ['--effort', input.effort]),
  ];
}

/** Reads `structured_output` from `--output-format json`. A body-level error fails even when the process exits 0. */
export function parseOneShotOutput(stdout: string, task: string): OneShotResult {
  let output: { is_error?: boolean; subtype?: string; result?: string; structured_output?: unknown };

  try {
    output = JSON.parse(stdout);
  } catch {
    return { error: t('claude.triage.notJson.error') };
  }

  if (output?.is_error === true || (output?.subtype !== undefined && output.subtype !== 'success')) {
    return { error: t('claude.triage.unfinished.error', { task, kind: output.subtype ?? 'error', why: output.result ?? '' }).trim() };
  }

  return { value: output?.structured_output };
}

export async function oneShot(input: ClaudeOneShotInput, exec: Exec): Promise<OneShotResult> {
  const timeoutMs = input.timeoutSeconds * 1000;
  const routing = claudeRouting(input.settingsPath);

  if ('error' in routing) {
    return routing;
  }

  const env = { ...routing.env, ...claudeEnvironment(input.launch.program) };
  const result = await exec(input.launch.file, [...input.launch.args, ...oneShotArgs(input)], { cwd: input.cwd, stdin: input.message, timeoutMs, env, ...(input.signal === undefined ? {} : { signal: input.signal }) });

  if (result.code !== 0) {
    return { error: failureOf(result, timeoutMs, { cwd: input.cwd }) };
  }

  return parseOneShotOutput(result.stdout, input.task);
}
