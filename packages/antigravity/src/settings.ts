import { english } from '@volant/shared/language/texts';
import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import { hostPlatform } from '@volant/domain/git/pathCase';
import { ENABLED_KEY, MODEL_COMPANIONS, modelFields, PERMISSION_MODES, programFields } from '@volant/domain/harnesses/harness';
import type { PermissionModeId } from '@volant/domain/harnesses/harness';

import { SESSION_MODES } from '@volant/shared/sessionMode';

/** Initial permission mode for new sessions. */
export const AGY_MODE: PermissionModeId = 'acceptEdits';

/** `agy`'s flag that approves every permission request; it applies to the whole process, so a session restarts to enter or leave it. */
export const SKIP_PERMISSIONS = '--dangerously-skip-permissions';

/** Each shared permission mode's `agy` mode: Bypass permissions runs accept-edits, with {@link SKIP_PERMISSIONS}. */
const NATIVE: Record<PermissionModeId, string> = { acceptEdits: 'accept-edits', auto: 'auto', bypassPermissions: 'accept-edits' };

/** The `agy` mode of a permission mode; an earlier build's own ID, such as `plan`, which a session started then still holds, as it is. */
export function agyMode(mode: string): string {
  return NATIVE[mode as PermissionModeId] ?? mode;
}

/** The permission mode an `agy` mode is: accept-edits and auto as the shared modes, any other, such as `default` or `plan`, as `agy` names it. */
export function sharedMode(native: string): string {
  return native === 'accept-edits' ? 'acceptEdits' : native;
}

/** What the On switch adds off Windows, where launches carry no report rule (`launchSettings`). */
export const REPORT_PROMPT_NOTE = 'Reports can ask for permission. Windows terminal sessions include an allow rule for their own reports.';

export function agySettings(platform: string | undefined = hostPlatform()): HarnessSettings {
  const program = programFields('Antigravity CLI').map((field) => (platform === 'win32' || field.key !== ENABLED_KEY ? field : { ...field, help: `${field.help} ${REPORT_PROMPT_NOTE}` }));

  return {
    fields: [
      { key: 'model', label: english.t('settings.antigravity.model.label'), type: 'model', default: '', companions: MODEL_COMPANIONS },
      ...modelFields(),
      { key: 'mode', label: english.t('settings.antigravity.mode.label'), type: 'select', default: 'structured', options: SESSION_MODES, help: english.t('settings.harness.mode.help', { harness: 'Antigravity' }) },
      {
        key: 'permissionMode',
        label: english.t('settings.antigravity.permissionMode.label'),
        type: 'select',
        default: AGY_MODE,
        options: PERMISSION_MODES,
        help: english.t('settings.antigravity.permissionMode.help'),
      },
      ...program,
    ],
    permissionModes: PERMISSION_MODES,
    launch: { mode: 'mode', permissionMode: 'permissionMode', model: 'model' },
  };
}

/** Whether a model name is one of Antigravity's: a Gemini model or Orchestrator, whose IDs no other harness uses. */
export function agyOwnsModel(model: string): boolean {
  return /^gemini-/.test(model.toLowerCase());
}
