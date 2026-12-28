import { SESSIONS_FIELDS } from '@volant/domain/settings/sections';
import { t } from '../../language/pageTexts.js';
import { type Section, declaredAt } from '../fields.js';
import { ValueRow } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';

/** The Advanced page: the Node.js hooks run with, and where settings.json is. */
function advancedFields(): Section[] {
  return [
    { heading: '', fields: [declaredAt(SESSIONS_FIELDS, 'sessions', 'nodePath')] },
    { heading: t('settings.file.label'), block: 'file', fields: [] },
  ];
}

export const ADVANCED = fixedPage('environment', 'advanced', 'settings.advanced.page.label', 'settings.advanced.page.help', advancedFields, ['web']);

/** Where settings.json and the config folder are, which the server keeps outside settings.json. */
export function FileBlock({ state }: { state: EditorState }) {
  return (
    <>
      <ValueRow id="settings-file" label="settings.json" help="" value={state.config.settings.path} mono />
      <ValueRow id="settings-config-folder" label={t('settings.configFolder.label')} help={t('settings.configFolder.help')} value={state.config.configDir} mono />
    </>
  );
}
