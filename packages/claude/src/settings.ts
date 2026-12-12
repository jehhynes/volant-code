import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import type { HarnessValues } from '@volant/domain/contract/harness';
import { MODEL_COMPANIONS, modelFields, programFields } from '@volant/domain/harnesses/harness';
import { SESSION_MODES } from '@volant/shared/sessionMode';
import type { SessionMode } from '@volant/shared/sessionMode';

/** Claude Code's `--permission-mode` choices. */
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'] as const;

/** Claude's settings in settings.json's `harnesses.claude` object; `older` names their keys in `sessions` before each harness had its own object. */
export const CLAUDE_SETTINGS: HarnessSettings = {
  fields: [
    { key: 'model', label: 'Default model', type: 'model', default: '', hint: "Claude's default", companions: MODEL_COMPANIONS },
    ...modelFields(),
    { key: 'permissionMode', label: 'Permission mode', type: 'select', default: 'auto', options: PERMISSION_MODES },
    // `terminal` stays the default until a real usage limit is observed in structured mode (gate G-L).
    { key: 'mode', label: 'Mode', type: 'select', default: 'terminal', options: SESSION_MODES, help: 'New Claude sessions run in this mode. A session keeps its mode until you switch it on its Console tab.' },
    ...programFields('Claude Code'),
    {
      key: 'codeMode',
      label: 'Code Mode',
      type: 'boolean',
      help: 'New Claude sessions use Claude Code’s Code Mode, with your subscription sign-in rather than your Claude settings’ gateway. Sessions already started keep their mode.',
      default: false,
      advanced: true,
    },
  ],
  permissionModes: PERMISSION_MODES,
  older: { model: 'model', permissionMode: 'permissionMode', mode: 'claude.mode', path: 'claudePath', codeMode: 'codeMode' },
  launch: { permissionMode: 'permissionMode', model: 'model', mode: 'mode' },
};

/** Claude's own settings, as `CLAUDE_SETTINGS` declares them. */
export interface ClaudeSettings {
  model: string;
  permissionMode: string;
  codeMode: boolean;
}

/** Claude's settings from the values settings.json holds for its fields, which settings checks by each field's type. */
export function claudeSettings(values: HarnessValues): ClaudeSettings {
  return { model: values['model'] as string, permissionMode: values['permissionMode'] as string, codeMode: values['codeMode'] as boolean };
}

/** The mode new Claude sessions start in (`harnesses.claude.mode`), terminal when settings.json holds no valid value. */
export function claudeMode(values: HarnessValues): SessionMode {
  return SESSION_MODES.find((one) => one === values['mode']) ?? 'terminal';
}

/** The families Claude Code has an alias for, in its order; each alias follows its family's newest model. */
export const CLAUDE_ALIAS_FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];

/** Claude Code's stable model aliases, with the 1M-context ones. */
export const CLAUDE_ALIASES = [...CLAUDE_ALIAS_FAMILIES, 'opus[1m]', 'sonnet[1m]'];

const OWNED = new RegExp(`^(claude(?:-|$)|(?:${CLAUDE_ALIAS_FAMILIES.join('|')})(?:\\[|$))`);

/** Whether a model name is Claude's: a full Claude model name or one of Claude Code's aliases, with or without a context suffix such as `[1m]`. */
export function claudeOwnsModel(model: string): boolean {
  return OWNED.test(model.toLowerCase());
}
