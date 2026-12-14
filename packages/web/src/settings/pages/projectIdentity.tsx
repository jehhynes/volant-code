// The project's General page's Identity card: its key with Rename…, its managing environment with Use this environment while `managedBy`
// leaves it out or names it wrongly, and for a project another environment manages, this environment's pairing with it.
import { ValueRow } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import { fieldMessage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';
import type { LinkState } from './links.js';
import { managerOf } from './projects.js';

export function ProjectIdentityBlock({ state, links, project, on }: { state: EditorState; links: LinkState; project: string; on: Handlers }) {
  const manager = managerOf(state, project);
  const environment = state.config.environment;
  const path = `projects.${project}.managedBy`;
  const errors = state.errors.filter((issue) => issue.path === path || issue.path.startsWith(`${path}.`)).map(fieldMessage);

  return (
    <>
      <ValueRow id="settings-project-key" label="Key" help="Environments that run the project know it by this key. Rename… changes it on this environment only." value={project} mono>
        <button
          type="button"
          class="dialog-button"
          data-command="rename-project"
          title="Give the project a new key on this environment."
          onClick={() => on.button({ command: 'rename-project', label: 'Rename…', argument: project })}
        >
          Rename…
        </button>
      </ValueRow>
      <ValueRow id="settings-project-manager" label="Managing environment" help={manager.help} value={manager.value} errors={errors}>
        {environment === undefined || !manager.stale ? null : (
          <button type="button" class="dialog-button" data-command="manage-here" title="Name this environment's ID and address as the project's managing environment." onClick={() => on.button({ command: 'manage-here', label: 'Use this environment', argument: project })}>
            Use this environment
          </button>
        )}
      </ValueRow>
      {manager.other && environment !== undefined ? <PairingRow links={links} project={project} dirty={state.dirty} on={on} /> : null}
    </>
  );
}

/** Whether this environment is paired with the environment that manages the project, its notices waiting, and Pair by code or Forget pairing. */
function PairingRow({ links, project, dirty, on }: { links: LinkState; project: string; dirty: boolean; on: Handlers }) {
  const peer = links.view?.peers.find((one) => one.project === project) ?? null;
  const typed = links.typed[project] ?? '';
  const error = links.error === null ? null : (
    <p class="settings-error" role="alert">
      {links.error}
    </p>
  );

  if (links.view === null) {
    return (
      <ValueRow id="settings-project-pairing" label="Pairing" help="" value={links.error === null ? 'Loading…' : null}>
        {error}
        {links.error === null ? null : (
          <button type="button" class="dialog-button" disabled={links.busy} onClick={on.reloadLinks}>
            Try again
          </button>
        )}
      </ValueRow>
    );
  }

  // A managing environment not saved yet has no pairing: Pair saves it first.
  const at = peer === null ? 'The managing environment' : `Environment ${peer.manager}${peer.address === null ? '' : ` at ${peer.address}`}`;
  const saves = dirty ? ' Pair saves your changes first.' : '';
  const paired = peer?.paired === true;
  const waiting = peer === null || peer.waiting === 0 ? null : `${peer.waiting === 1 ? '1 notice waits' : `${peer.waiting} notices wait`}${peer.lastError === null ? '.' : `: ${peer.lastError}`}`;

  return (
    <ValueRow
      id="settings-project-pairing"
      label="Pairing"
      help={paired ? `${at}, which is told of the work started here.` : `${at}. Work started here still runs; the notices that tell it wait for the pairing.${saves}`}
      value={paired ? 'Paired' : 'Not paired'}
      warning={!paired}
    >
      {paired ? (
        <button type="button" class="dialog-button danger" title="Forget this pairing; pair again with a new code" disabled={links.busy} onClick={() => on.forgetPairing(project)}>
          Forget pairing
        </button>
      ) : (
        <span class="pair-code-entry">
          <input
            class="settings-text"
            aria-label="Code from the managing environment"
            placeholder="ABCD-EFGH"
            autocomplete="one-time-code"
            spellcheck={false}
            value={typed}
            onInput={(event) => on.typeLinkCode(project, (event.currentTarget as HTMLInputElement).value)}
          />
          <button type="button" class="dialog-button emphasis" title="Pair with the managing environment by the code from Pair an environment… in its Settings › Devices" disabled={links.busy || typed.trim() === ''} onClick={() => on.pairWith(project)}>
            Pair
          </button>
        </span>
      )}
      {waiting === null ? null : <span class="settings-value-text warning">{waiting}</span>}
      {error}
    </ValueRow>
  );
}
