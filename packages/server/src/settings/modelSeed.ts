// Fills in a harness's model and effort in Settings once, from the model its list marks, so every start names its model; from then on they are
// the operator's choice, which a newer list never changes (operator decision 2026-12-14).
import type { HarnessDeclarations } from '@volant/domain/contract/harness';
import type { LogLevel } from '@volant/domain/contract/log';
import { EFFORT_KEY } from '@volant/domain/harnesses/harness';
import { modelRefOf, storedModelRef } from '@volant/shared/models';
import { launchedId, pickedRef } from '@volant/domain/harnesses/models';
import type { HarnessModels } from '@volant/shared/models';
import type { PluginSet } from '../sources/plugins.js';
import { readSettingsFile, saveSettings } from './config.js';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Sets `harnesses.<id>`'s model to the model `list` marks while settings.json names none (absent, empty, or an older build's `"default"`), as a
 * pick of it is stored, and its effort while it names none to its model's listed one. A value it cannot read is left for Settings to report.
 * Written against the file's version, so an edit saved meanwhile wins and the next detection tries again; a file that cannot be read or saved
 * is left alone, with why in the log.
 */
export function seedModel(
  deps: { configDir: string; harnesses: HarnessDeclarations; plugins: PluginSet; enabled: ReadonlySet<string>; recorded: Readonly<Record<string, string>>; loadNow(): void; log(line: string, level?: LogLevel): void },
  id: string,
  list: Pick<HarnessModels, 'models'>,
): void {
  const declaration = deps.harnesses.find(([one]) => one === id)?.[1];

  if (declaration === undefined) return;

  try {
    const file = readSettingsFile(deps.configDir);
    const root = isObject(file.value) ? file.value : {};
    const harnesses = isObject(file.value) ? (root['harnesses'] ?? {}) : null;
    const values = isObject(harnesses) ? (harnesses[id] ?? {}) : null;
    const key = declaration.settings.launch.model;
    const unset = (value: unknown): boolean => value === undefined || (typeof value === 'string' && (value.trim() === '' || value.trim() === 'default'));

    if (!isObject(harnesses) || !isObject(values) || (!unset(values[key]) && !unset(values[EFFORT_KEY]))) return;

    const named = unset(values[key]) ? undefined : modelRefOf(values[key]);
    const model = named === undefined ? list.models.find((one) => one.isDefault && one.alias !== true) : list.models.find((one) => one.id === launchedId(named, list.models));
    const effort = unset(values[EFFORT_KEY]) ? model?.defaultEffort : undefined;

    if (model === undefined || (!unset(values[key]) && (named === undefined || effort === undefined))) return;

    const next = { ...root, harnesses: { ...harnesses, [id]: { ...values, ...(named === undefined ? { [key]: storedModelRef(pickedRef(model, list.models)) } : {}), ...(effort === undefined ? {} : { [EFFORT_KEY]: effort }) } } };
    const saved = saveSettings(deps.configDir, next, file.version, deps.harnesses, deps.enabled, deps.recorded, deps.plugins);

    if (saved.version === null) throw new Error(saved.errors.join(' '));
    deps.loadNow();
    deps.log(`harnesses: set ${declaration.label}'s ${named === undefined ? `model to ${[model.label, effort].filter((one) => one !== undefined).join(' · ')}` : `effort to ${effort}`}; change it in Settings › Models and harnesses.`);
  } catch (error) {
    deps.log(`harnesses: ${declaration.label}'s model was not set: ${(error as Error).message}`, 'warn');
  }
}
