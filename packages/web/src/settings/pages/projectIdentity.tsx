// The project's General page's Identity card: its key with Rename…, and its managing environment: a choice among the environments the page reaches
// that run the project, applied to all of them at once, or with no other, Use this environment while `managedBy` leaves it out or names it wrongly; and, while another environment manages it and this one is not paired with it, the code that pairs them.
import { ValueRow } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import { fieldMessage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';
import { CodeEntry, codeFrom, ErrorLine, pairedWith } from './links.js';
import type { LinkState } from './links.js';
import { managerOf } from './projects.js';
import { showWorking } from '../../shell/working.js';

/** Why the choice, which applies at once on every environment, waits. */
const SAVE_FIRST = 'Select "Save" or "Discard" before you choose a managing environment.';

export function ProjectIdentityBlock({ state, links, project, on }: { state: EditorState; links: LinkState; project: string; on: Handlers }) {
  const manager = managerOf(state, project);
  const environment = state.config.environment;
  const path = `projects.${project}.managedBy`;
  const errors = state.errors.filter((issue) => issue.path === path || issue.path.startsWith(`${path}.`)).map(fieldMessage);
  const others = environment === undefined ? [] : state.runners(project);
  const nameOf = (id: string): string => (id === environment?.id ? 'this environment' : (others.find((one) => one.id === id)?.name ?? (id === manager.id ? manager.value : `environment ${id}`)));
  // Those that name another than this environment does, or none, which leaves two managing environments, or a ticket that starts in one alone.
  const differ = manager.id === '' ? [] : others.filter((one) => one.managedBy !== manager.id);
  const oldAddress = manager.stale && !manager.other && manager.id !== '';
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
        value={others.length === 0 ? manager.value : null}
        errors={errors}
      >
        {environment === undefined || others.length === 0 ? null : (
          <select
            class="dialog-select settings-select"
            aria-label="Managing environment"
            disabled={state.dirty}
            data-tip={state.dirty ? SAVE_FIRST : undefined}
            onChange={(event) => {
              const chosen = event.currentTarget.value;

              // The confirmation decides, so the select shows what is in force.
              event.currentTarget.value = manager.id;
              on.chooseManager(project, chosen);
            }}
          >
            {[environment.id, ...others.map((one) => one.id)].includes(manager.id) ? null : (
              <option value={manager.id} selected disabled>
                {manager.id === '' ? 'Not named' : manager.value}
              </option>
            )}
            <option value={environment.id} selected={manager.id === environment.id}>
              This environment
            </option>
            {others.map((one) => (
              <option value={one.id} selected={manager.id === one.id}>
                {one.name}
              </option>
            ))}
          </select>
        )}
        {environment === undefined || !(others.length === 0 ? manager.stale : oldAddress) ? null : (
          <button type="button" class="dialog-button" data-command="manage-here" data-tip="Name this environment's ID and address as the project's managing environment." onClick={() => on.button({ command: 'manage-here', label: 'Use this environment', argument: project })}>
            Use this environment
          </button>
        )}
        {differ.length === 0 ? null : (
          <>
            <span class="settings-value-text warning">{differ.map((one) => (one.managedBy === null ? `Not set on ${one.name}` : `Set to ${nameOf(one.managedBy)} on ${one.name}`)).join(', ')}</span>
            <button type="button" class="dialog-button" data-command="manager-everywhere" disabled={state.dirty} data-tip={state.dirty ? SAVE_FIRST : undefined} onClick={() => on.chooseManager(project, manager.id)}>
              Set on every environment
            </button>
          </>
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
