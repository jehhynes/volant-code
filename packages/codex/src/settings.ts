import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import type { HarnessValues } from '@volant/domain/contract/harness';

/** The modes a background Codex session can finish in; the others need a person to approve each action. */
export const CODEX_PERMISSION_MODES = ['auto', 'plan', 'dontAsk', 'bypassPermissions'] as const;

export type CodexPermissionMode = (typeof CODEX_PERMISSION_MODES)[number];

export function isCodexPermissionMode(mode: string): mode is CodexPermissionMode {
  return (CODEX_PERMISSION_MODES as readonly string[]).includes(mode);
}

/** Codex's sessions default to its sandbox; gh and git work there only with the operator's own Codex and git settings. */
const SANDBOX_HELP = 'On Windows, commands in Codex’s sandbox cannot read your stored sign-ins: gh needs GH_TOKEN passed through Codex’s shell environment, and git needs OpenSSL with gh as its credential helper. Use bypassPermissions for a skill that needs more.';

/** Codex's settings in settings.json's `harnesses.codex` object; `older` names their keys in `sessions` before each harness had its own object. */
export const CODEX_SETTINGS: HarnessSettings = {
  fields: [
    { key: 'path', label: 'Codex path', type: 'path', help: 'Its full path, when Volant Code’s PATH does not include it, as for a Codex installed through nvm.', default: 'codex', advanced: true },
    { key: 'model', label: 'Model', type: 'text', default: '', hint: "Codex's default" },
    { key: 'permissionMode', label: 'Permission mode', type: 'select', help: SANDBOX_HELP, default: 'auto', options: CODEX_PERMISSION_MODES },
  ],
  permissionModes: CODEX_PERMISSION_MODES,
  older: { path: 'codexPath', model: 'codex.model', permissionMode: 'codex.permissionMode' },
  launch: { permissionMode: 'permissionMode', model: 'model' },
};

/** Codex's own settings, as `CODEX_SETTINGS` declares them. */
export interface CodexOwnSettings {
  codexPath: string;
  model: string;
  permissionMode: string;
}

/** Codex's settings from the values settings.json holds for its fields, which settings checks by each field's type. */
export function codexSettings(values: HarnessValues): CodexOwnSettings {
  return { codexPath: values['path'] as string, model: values['model'] as string, permissionMode: values['permissionMode'] as string };
}

/** Whether a model name is Codex's: an OpenAI model name. */
export function codexOwnsModel(model: string): boolean {
  return /^(gpt-|chatgpt-|codex(?:-|$)|o[134](?:-|$))/.test(model.toLowerCase());
}
