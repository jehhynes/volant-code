import { t } from '@volant/shared/language/serverTexts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessModel, HarnessModels, ModelProvider } from '@volant/shared/models';
import type { Exec, HarnessValues, Launch } from '@volant/domain/contract/harness';
import { endSentence } from '@volant/domain/sentence';
import { claudeModel } from './window.js';
import { claudeSettings } from './settings.js';
import { codeModeEnvironment, codeModeSettings } from './sessions/codeMode.js';
import { failureOf } from './exec.js';

export const ANTHROPIC: ModelProvider = { id: 'anthropic', label: 'Anthropic' };
const INPUT = JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }) + '\n';
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** Reads only initialize's models, never its account fields. Default is omitted: Volant always launches an explicit ID. */
export function parseModels(stdout: string, at: number): HarnessModels {
  for (const line of stdout.split('\n')) {
    let message: unknown;
    try { message = JSON.parse(line); } catch { continue; }
    if (!object(message) || message['type'] !== 'control_response' || !object(message['response'])) continue;
    const response = message['response'];
    if (response['request_id'] !== 'models') continue;
    if (response['subtype'] !== 'success') throw new Error(endSentence(t('claude.models.refused.error', { why: text(response['error']) ? response['error'] : t('claude.noReason.error') })));
    const answer = response['response'];
    if (!object(answer) || !Array.isArray(answer['models'])) throw new Error(t('claude.models.badShape.error'));
    const models: HarnessModel[] = [];
    const customTargets = new Set<string>();
    for (const entry of answer['models']) {
      if (!object(entry) || !text(entry['value']) || !text(entry['displayName'])) throw new Error(t('claude.models.badShape.error'));
      if (entry['value'] === 'default') continue;
      const id = entry['resolvedModel'] ?? entry['value'];
      if (!text(id)) throw new Error(t('claude.models.badShape.error'));
      const match = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?$/.exec(id);
      const family = match?.[1] ?? (id !== entry['value'] ? entry['value'] : undefined);
      const generation = match === null ? undefined : [match[2], match[3]].filter((part) => part !== undefined).join('.');
      const levels = entry['supportedEffortLevels'];
      if (levels !== undefined && (!Array.isArray(levels) || !levels.every(text))) throw new Error(t('claude.models.badShape.error'));
      const efforts = entry['supportsEffort'] === false ? [] : (levels as string[] | undefined) ?? [];
      const window = claudeModel(id)?.window;
      const model: HarnessModel = {
        harness: 'claude', id, label: entry['displayName'], provider: ANTHROPIC.id,
        ...(family === undefined ? {} : { family }), ...(generation === undefined ? {} : { generation }), coding: null,
        ...(window === undefined ? {} : { contextWindow: window }), efforts,
        ...(efforts.length === 0 ? {} : { defaultEffort: efforts.includes('medium') ? 'medium' : efforts[0]! }),
        speeds: [], isDefault: false, from: 'listed', hidden: false, via: null,
      };
      if (id !== entry['value'] && family !== undefined) {
        models.push({ ...model, id: entry['value'], alias: true });
        if (generation === undefined) customTargets.add(id);
      }
      if (!models.some((one) => one.id === id)) models.push(model);
    }
    const families = [...new Set(models.map((one) => one.family))];
    // A custom alias target has no comparable version; keep it ahead of that family's older numbered entries.
    const ordered = families.flatMap((family) => models.filter((one) => one.family === family).sort((a, b) => Number(b.alias === true) - Number(a.alias === true) || Number(customTargets.has(b.id)) - Number(customTargets.has(a.id)) || (b.generation ?? '').localeCompare(a.generation ?? '', undefined, { numeric: true })));
    const marked = ordered.find((one) => one.family === 'opus' && one.alias !== true);
    if (marked !== undefined) marked.isDefault = true;
    return { from: 'listed', at, models: ordered, providers: [ANTHROPIC] };
  }
  throw new Error(t('claude.models.noAnswer.error'));
}

/** User routing and model selection settings only; the discovery process must not load hooks or plugins. */
function modelSettings(path: string, codeMode: boolean): { settings: string; env: Record<string, string> } {
  let settings: unknown;
  try { settings = JSON.parse(readFileSync(path, 'utf8')); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(t('claude.models.settingsUnread.error', { file: path }));
    settings = {};
  }
  if (!object(settings)) throw new Error(t('claude.models.settingsShape.error', { file: path }));
  const mode = JSON.parse(codeModeSettings(codeMode)) as { env?: Record<string, string> };
  const selection = Object.fromEntries(['availableModels', 'modelOverrides'].filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]]));
  const env = Object.fromEntries(Object.entries(object(settings['env']) ? settings['env'] : {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  // User env can contain secrets. Only Code Mode's fixed, non-secret overrides belong in argv.
  return { settings: JSON.stringify({ ...selection, env: mode.env, disableAllHooks: true }), env };
}

/** An initialize-only process under the session's routing and Code Mode; no prompt, saved session, tools, hooks or plugins. */
export async function readModels(launch: Launch, settingsPath: string, exec: Exec, values: HarnessValues, at: number, baseEnv: NodeJS.ProcessEnv = process.env): Promise<HarnessModels> {
  const codeMode = claudeSettings(values).codeMode === true;
  const configured = modelSettings(settingsPath, codeMode);
  const cwd = mkdtempSync(join(tmpdir(), 'volant-models-'));
  try {
    const env = codeModeEnvironment({ ...baseEnv, ...configured.env }, 'models', launch.program, null, codeMode);
    delete env['VOLANT_LAUNCH'];
    const result = await exec(launch.file, [...launch.args, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--setting-sources', '', '--tools', '', '--strict-mcp-config', '--settings', configured.settings], { cwd, stdin: INPUT, timeoutMs: 5_000, env, replaceEnv: true });
    if (result.code !== 0 || result.timedOut || result.missing) throw new Error(failureOf(result, 5_000, { cwd }));
    return parseModels(result.stdout, at);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
