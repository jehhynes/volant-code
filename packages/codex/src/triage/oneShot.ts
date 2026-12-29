import { t } from '@volant/shared/language/serverTexts';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Exec, Launch, OneShotInput, OneShotResult } from '@volant/domain/contract/harness';
import { READ_ONLY_ARGS } from '../args.js';
import { lastErrorLine, parseRunLog } from './log.js';
import { codexRouting } from './routing.js';

export interface CodexOneShotInput extends OneShotInput {
  launch: Launch;
  env: Record<string, string>;
  /** Codex's config.toml, whose model endpoint the run keeps. */
  configPath: string;
}

export async function oneShotCodex(input: CodexOneShotInput, exec: Exec): Promise<OneShotResult> {
  const routing = codexRouting(input.configPath);

  if ('error' in routing) {
    return routing;
  }

  mkdirSync(input.cwd, { recursive: true });
  const dir = mkdtempSync(join(input.cwd, 'one-shot-'));
  const { task } = input;

  try {
    const schemaPath = join(dir, 'schema.json');
    const outputPath = join(dir, 'answer.json');
    // Codex's strict output schema requires every property to be required.
    writeFileSync(schemaPath, JSON.stringify({ ...input.schema, required: Object.keys(input.schema.properties) }));
    const result = await exec(input.launch.file, [
      ...input.launch.args,
      'exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
      // Before the call's own overrides, so those win.
      ...routing.args,
      ...READ_ONLY_ARGS,
      '-c', 'project_doc_max_bytes=0', '-c', 'web_search="disabled"',
      '--disable', 'shell_tool', '--disable', 'apps', '--disable', 'hooks',
      '--output-schema', schemaPath, '--output-last-message', outputPath,
      ...(input.effort === null ? [] : ['-c', `model_reasoning_effort=${JSON.stringify(input.effort)}`]),
      ...(input.model === null ? [] : ['--model', input.model]), '-',
    ], {
      cwd: dir,
      stdin: `${input.systemPrompt}\n\n${input.message}`,
      env: input.env,
      timeoutMs: input.timeoutSeconds * 1000,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });

    if (result.missing) {
      return { error: t('codex.notFound.error') };
    }

    if (result.timedOut) {
      return { error: t('codex.triage.slow.error', { task, seconds: String(input.timeoutSeconds) }) };
    }

    const log = parseRunLog(result.stdout);

    if (log.end?.state === 'failed') {
      return { error: t('codex.triage.unfinished.error', { task, why: log.end.message }) };
    }

    if (result.code !== 0 || log.end === null) {
      return { error: lastErrorLine(result.stderr) ?? t('codex.triage.exited.error', { task, code: String(String(result.code)) }) };
    }

    try {
      return { value: JSON.parse(readFileSync(outputPath, 'utf8')) };
    } catch {
      return { error: t('codex.triage.notJson.error', { task }) };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
