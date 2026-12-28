// The project's Auto-start on its General page: applied at once, outside the draft, since the database keeps it and settings.json does not.
import { inputId, SwitchRow } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import type { Handlers } from '../settingsView.js';
import { AUTO_START_HELD } from './sessions.js';

const HELP = "Work from triage or a schedule starts by itself when its playbook says so; off, it waits in Not started. The list header's switch sets the same. A change applies at once, on this environment only. On by default.";

export function ProjectAutoStartRow({ state, project, on }: { state: EditorState; project: string; on: Handlers }) {
  const path = `projects.${project}.autoStart`;
  // The value in force, not the draft's or a refused file's, since this switch shows and sets what holds now.
  const allowed = state.config.autoStartAllowed !== false;
  // Undefined for a project the server does not run yet, as one not saved.
  const kept = state.config.autoStart?.[project];
  const help = !allowed ? AUTO_START_HELD : kept === undefined ? 'Select "Save" to add the project before you change "Auto-start".' : HELP;

  return (
    <div class="settings-row boolean" data-path={path}>
      <SwitchRow id={inputId(path)} label="Auto-start" required={false} help={help} checked={allowed && kept !== false} disabled={!allowed || kept === undefined} onChange={(checked) => on.projectAutoStart(project, checked)} />
    </div>
  );
}
