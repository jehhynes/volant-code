import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import { MODEL_COMPANIONS, modelFields, programFields } from '@volant/domain/harnesses/harness';

/** The one mode Antigravity sessions run in: edits apply, and commands outside the report rule ask in the Console. */
export const AGY_MODE = 'accept-edits';

/** Antigravity's settings in settings.json's `harnesses.antigravity` object: no permission mode, since every session runs in `accept-edits`. */
export const AGY_SETTINGS: HarnessSettings = {
  fields: [{ key: 'model', label: 'Default model', type: 'model', default: '', companions: MODEL_COMPANIONS }, ...modelFields(), ...programFields('Antigravity CLI')],
  permissionModes: [AGY_MODE],
  launch: { permissionMode: '', model: 'model' },
};

/** Whether a model name is one of Antigravity's: a Gemini model or Orchestrator, whose IDs no other harness uses. */
export function agyOwnsModel(model: string): boolean {
  return /^gemini-/.test(model.toLowerCase());
}
