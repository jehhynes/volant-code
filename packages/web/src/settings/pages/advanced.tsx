import { SESSIONS_FIELDS } from '@volant/domain/settings/sections';
import { type Section, declaredAt } from '../fields.js';
import { ValueRow } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';

/** The Advanced page: the Node.js hooks run with, the hooks' install, and where settings.json is. */
function advancedFields(): Section[] {
  return [
    { heading: '', fields: [declaredAt(SESSIONS_FIELDS, 'sessions', 'nodePath'), declaredAt(SESSIONS_FIELDS, 'sessions', 'installHooks')] },
    { heading: 'Settings file', block: 'file', fields: [] },
  ];
}

export const ADVANCED = fixedPage('App', 'advanced', 'Advanced', 'The Node.js that hooks run with, and where settings.json is.', advancedFields, ['web']);

/** Where settings.json and the config folder are, which the server keeps outside settings.json. */
export function FileBlock({ state }: { state: EditorState }) {
  return (
    <>
      <ValueRow id="settings-file" label="settings.json" help="" value={state.config.settings.path} mono />
      <ValueRow id="settings-config-folder" label="Config folder" help="Change it with server.js config set configDir <folder>; Settings then reads the new folder." value={state.config.configDir} mono />
    </>
  );
}
