import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import { hostPlatform } from '@volant/domain/git/pathCase';
import { ENABLED_KEY, MODEL_COMPANIONS, modelFields, programFields } from '@volant/domain/harnesses/harness';

/** The one mode Antigravity sessions run in: edits apply, and commands outside the report rule ask in the Console. */
export const AGY_MODE = 'accept-edits';

/** What the On switch adds off Windows, where launches carry no report rule (`launchSettings`). */
export const REPORT_PROMPT_NOTE = 'Each report a session sends asks for permission in the Console; on Windows, reports run without a prompt.';

/**
 * Antigravity's settings in settings.json's `harnesses.antigravity` object: no permission mode, since every session runs in `accept-edits`. Off
 * Windows the On switch's help says that reports ask in the Console.
 */
export function agySettings(platform: string | undefined = hostPlatform()): HarnessSettings {
  const program = programFields('Antigravity CLI').map((field) => (platform === 'win32' || field.key !== ENABLED_KEY ? field : { ...field, help: `${field.help} ${REPORT_PROMPT_NOTE}` }));

  return {
    fields: [{ key: 'model', label: 'Default model', type: 'model', default: '', companions: MODEL_COMPANIONS }, ...modelFields(), ...program],
    permissionModes: [AGY_MODE],
    launch: { permissionMode: '', model: 'model' },
  };
}

/** Whether a model name is one of Antigravity's: a Gemini model or Orchestrator, whose IDs no other harness uses. */
export function agyOwnsModel(model: string): boolean {
  return /^gemini-/.test(model.toLowerCase());
}
