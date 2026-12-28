// The project's Auto-start on its General page: applied at once, outside the draft, since the database keeps it and settings.json does not.
import { t } from '../../language/pageTexts.js';
import { inputId, SwitchRow } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import type { Handlers } from '../settingsView.js';

export function ProjectAutoStartRow({ state, project, on }: { state: EditorState; project: string; on: Handlers }) {
  const path = `projects.${project}.autoStart`;
  // The value in force, not the draft's or a refused file's, since this switch shows and sets what holds now.
  const allowed = state.config.autoStartAllowed !== false;
  // Undefined for a project the server does not run yet, as one not saved.
  const kept = state.config.autoStart?.[project];
  const help = !allowed ? t('settings.autoStartHeld.note') : kept === undefined ? t('settings.project.autoStart.unsaved.help') : t('settings.project.autoStart.help');

  return (
    <div class="settings-row boolean" data-path={path}>
      <SwitchRow id={inputId(path)} label={t('settings.project.autoStart.label')} required={false} help={help} checked={allowed && kept !== false} disabled={!allowed || kept === undefined} onChange={(checked) => on.projectAutoStart(project, checked)} />
    </div>
  );
}
