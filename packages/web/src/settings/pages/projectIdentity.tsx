// The project's General page's Identity card: its key with Rename…, and its managing environment with Use this environment while `managedBy`
// leaves it out or names it wrongly, and, while another environment manages it and this one is not paired with it, the code that pairs them.
import { ValueRow } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import { fieldMessage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';
import { CodeEntry, codeFrom, ErrorLine, pairedWith } from './links.js';
import type { LinkState } from './links.js';
import { managerOf } from './projects.js';
import { showWorking } from '../../shell/working.js';

export function ProjectIdentityBlock({ state, links, project, on }: { state: EditorState; links: LinkState; project: string; on: Handlers }) {
  const manager = managerOf(state, project);
  const environment = state.config.environment;
  const path = `projects.${project}.managedBy`;
  const errors = state.errors.filter((issue) => issue.path === path || issue.path.startsWith(`${path}.`)).map(fieldMessage);
  const unpaired = manager.other && environment !== undefined && pairedWith(links, manager.id) === false;

  return (
    <>
      <ValueRow id="settings-project-key" label="Key" help="Environments that run the project know it by this key. Rename… changes it on this environment only." value={project} mono>
        <button
          type="button"
          class="dialog-button"
          data-command="rename-project"
          data-tip="Give the project a new key on this environment."
          onClick={() => on.button({ command: 'rename-project', label: 'Rename…', argument: project })}
        >
          Rename…
        </button>
      </ValueRow>
      <ValueRow
        id="settings-project-manager"
        label="Managing environment"
        help={unpaired ? `${manager.help} Work started here still runs; it is reported to ${manager.value} once they are paired.` : manager.help}
        value={manager.value}
        errors={errors}
      >
        {environment === undefined || !manager.stale ? null : (
          <button type="button" class="dialog-button" data-command="manage-here" data-tip="Name this environment's ID and address as the project's managing environment." onClick={() => on.button({ command: 'manage-here', label: 'Use this environment', argument: project })}>
            Use this environment
          </button>
        )}
        {unpaired ? <span class="settings-value-text warning">Not paired</span> : null}
        {unpaired && manager.address !== null ? <CodeEntry label={codeFrom(manager.value)} value={links.typed[project] ?? ''} busy={links.busy} go="Pair" type={(text) => on.typeLinkCode(project, text)} press={() => on.pairManager(project)} /> : null}
        {unpaired || (manager.other && links.view === null) ? <ErrorLine error={links.error} /> : null}
        {manager.other && links.view === null && links.error !== null ? (
          <button type="button" class="dialog-button" disabled={links.busy} onClick={(event) => showWorking(event.currentTarget, on.reloadLinks)}>
            Try again
          </button>
        ) : null}
      </ValueRow>
    </>
  );
}
