import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import { hostPlatform } from '@volant/domain/git/pathCase';
import { ENABLED_KEY, MODEL_COMPANIONS, modelFields, programFields } from '@volant/domain/harnesses/harness';

import { SESSION_MODES } from '@volant/shared/sessionMode';

/** Initial permission mode for new sessions. */
export const AGY_MODE = 'accept-edits';

/** What the On switch adds off Windows, where launches carry no report rule (`launchSettings`). */
export const REPORT_PROMPT_NOTE = 'Reports can ask for permission. Windows terminal sessions include an allow rule for their own reports.';

const PERMISSIONS = ['default', AGY_MODE, 'plan', 'auto'] as const;
export function agySettings(platform: string | undefined = hostPlatform()): HarnessSettings {
  const program = programFields('Antigravity CLI').map((field) => (platform === 'win32' || field.key !== ENABLED_KEY ? field : { ...field, help: `${field.help} ${REPORT_PROMPT_NOTE}` }));

  return {
    fields: [
      { key: 'model', label: 'Default model', type: 'model', default: '', companions: MODEL_COMPANIONS },
      ...modelFields(),
      { key: 'mode', label: 'Mode', type: 'select', default: 'structured', options: SESSION_MODES, help: 'New sessions keep the mode they start in. Terminal includes the Console.' },
      {
        key: 'permissionMode',
        label: 'Permission mode',
        type: 'select',
        default: AGY_MODE,
        options: PERMISSIONS,
        help: 'Default requires structured mode. Auto requires support from Antigravity on this computer.',
      },
      ...program,
    ],
    permissionModes: PERMISSIONS,
    terminalPermissionModes: [AGY_MODE, 'plan', 'auto'],
    launch: { mode: 'mode', permissionMode: 'permissionMode', model: 'model' },
  };
}

/** Whether a model name is one of Antigravity's: a Gemini model or Orchestrator, whose IDs no other harness uses. */
export function agyOwnsModel(model: string): boolean {
  return /^gemini-/.test(model.toLowerCase());
}
