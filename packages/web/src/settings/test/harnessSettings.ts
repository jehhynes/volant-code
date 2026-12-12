import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';

/** Claude's and Codex's settings as the server sends them from their declarations; the server's tests check it. */
export const HARNESS_SETTINGS = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/harnessSettings.json'), 'utf8')) as Record<string, HarnessSettings>;

/** The harnesses' settings with the permission modes a test offers, by harness. */
export function harnessSettings(modes: Record<string, string[]>): Record<string, HarnessSettings> {
  return Object.fromEntries(
    Object.entries(HARNESS_SETTINGS).map(([id, settings]) => {
      const own = modes[id];

      return [id, own === undefined ? settings : { ...settings, permissionModes: own, fields: settings.fields.map((field) => (field.key === settings.launch.permissionMode ? { ...field, options: own } : field)) }];
    }),
  );
}
