import { t } from '@volant/shared/language/serverTexts';
import type { Field, HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import type { HarnessValues } from '@volant/domain/contract/harness';
import { modelFields, MODEL_COMPANIONS, PERMISSION_MODES, programFields } from '@volant/domain/harnesses/harness';
import type { PermissionModeId } from '@volant/domain/harnesses/harness';

export function isCodexPermissionMode(mode: string): mode is PermissionModeId {
  return (PERMISSION_MODES as readonly string[]).includes(mode);
}

/** Codex's settings in settings.json's `harnesses.codex` object. */
export const CODEX_SETTINGS: HarnessSettings = {
  get fields(): readonly Field[] {
    return [
    ...programFields('Codex'),
    { key: 'model', label: t('settings.codex.model.label'), type: 'model', default: '', companions: MODEL_COMPANIONS },
    ...modelFields(),
    { key: 'permissionMode', label: t('settings.codex.permissionMode.label'), type: 'select', help: t('settings.codex.permissionMode.help'), default: 'auto', options: PERMISSION_MODES },
  ];
  },
  permissionModes: PERMISSION_MODES,
  launch: { permissionMode: 'permissionMode', model: 'model' },
};

/** Codex's own settings, as `CODEX_SETTINGS` declares them. */
export interface CodexOwnSettings {
  permissionMode: string;
}

/** Codex's settings from the values settings.json holds for its fields, which settings checks by each field's type. */
export function codexSettings(values: HarnessValues): CodexOwnSettings {
  return { permissionMode: values['permissionMode'] as string };
}

/** Whether a model name is Codex's: an OpenAI model name. */
export function codexOwnsModel(model: string): boolean {
  return /^(gpt-|chatgpt-|codex(?:-|$)|o[134](?:-|$))/.test(model.toLowerCase());
}
