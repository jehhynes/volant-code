import { english } from '@volant/shared/language/texts';
import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import type { HarnessValues } from '@volant/domain/contract/harness';
import { MODEL_COMPANIONS, modelFields, PERMISSION_MODES, programFields } from '@volant/domain/harnesses/harness';
import { SESSION_MODES } from '@volant/shared/sessionMode';
import type { SessionMode } from '@volant/shared/sessionMode';

/** Claude's settings in settings.json's `harnesses.claude` object. */
export const CLAUDE_SETTINGS: HarnessSettings = {
  fields: [
    { key: 'model', label: english.t('settings.claude.model.label'), type: 'model', default: '', companions: MODEL_COMPANIONS },
    ...modelFields(),
    { key: 'permissionMode', label: english.t('settings.claude.permissionMode.label'), type: 'select', default: 'auto', options: PERMISSION_MODES },
    { key: 'mode', label: english.t('settings.claude.mode.label'), type: 'select', default: 'structured', options: SESSION_MODES, help: english.t('settings.harness.mode.help', { harness: 'Claude Code' }) },
    ...programFields('Claude Code'),
    {
      key: 'codeMode',
      label: english.t('settings.claude.codeMode.label'),
      type: 'boolean',
      help: english.t('settings.claude.codeMode.help'),
      default: false,
      advanced: true,
    },
  ],
  permissionModes: PERMISSION_MODES,
  launch: { permissionMode: 'permissionMode', model: 'model', mode: 'mode' },
};

/** Claude's own settings, as `CLAUDE_SETTINGS` declares them. */
export interface ClaudeSettings {
  permissionMode: string;
  codeMode: boolean;
}

/** Claude's settings from the values settings.json holds for its fields, which settings checks by each field's type. */
export function claudeSettings(values: HarnessValues): ClaudeSettings {
  return { permissionMode: values['permissionMode'] as string, codeMode: values['codeMode'] as boolean };
}

/** The mode new Claude sessions start in (`harnesses.claude.mode`), structured when settings.json holds no valid value. */
export function claudeMode(values: HarnessValues): SessionMode {
  return SESSION_MODES.find((one) => one === values['mode']) ?? 'structured';
}

/** The families Claude Code has an alias for, in its order; each alias follows its family's newest model. */
export const CLAUDE_ALIAS_FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];

const OWNED = new RegExp(`^(claude(?:-|$)|(?:${CLAUDE_ALIAS_FAMILIES.join('|')})(?:\\[|$))`);

/** Whether a model name is Claude's: a full Claude model name or one of Claude Code's aliases, with or without a context suffix such as `[1m]`. */
export function claudeOwnsModel(model: string): boolean {
  return OWNED.test(model.toLowerCase());
}
