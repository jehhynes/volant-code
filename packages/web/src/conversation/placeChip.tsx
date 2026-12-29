// The composer's chip that says where a message goes: the environment that holds the shown work item and its project, with the repository,
// folder and playbook behind a press.
import type { VNode } from 'preact';
import { t } from '../language/pageTexts.js';
import { MachineIcon } from '../connection/machineIcon.js';
import type { Machine } from '../connection/machineIcon.js';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import type { ListRow, ProjectLook } from '../list/listState.js';
import { ProjectTile } from '../list/projectsMenu.js';
import { copyText } from '../shell/clipboard.js';
import { CopyButton } from '../shell/copyButton.js';
import { MenuButton } from '../shell/menu.js';

/** What the chip shows: its icon's machine, its two names, each null while the list's rule leaves it out, and the facts its details list. */
export interface PlaceView {
  readonly machine: Machine;
  /** The environment's name, while two or more environments run a checked project. */
  readonly environment: string | null;
  /** The project's name, while several projects are checked. */
  readonly project: string | null;
  readonly facts: {
    readonly project: ProjectLook | null;
    readonly repository: { readonly name: string; readonly folder: string | null } | null;
    /** The session's folder, only for the work item's current session. */
    readonly folder: string | null;
    readonly playbook: string | null;
  };
}

/** What `placeOf` reads of the page. */
export interface PlaceSource {
  /** The environment that holds the shown work item. */
  readonly machine: Machine;
  /** How many environments run a checked project. */
  readonly environments: number;
  /** The shown work item's row; null while the list lacks it, as for an older Done work item opened from search. */
  readonly row: ListRow | null;
  /** A project as its tile draws it. */
  look(project: string): ProjectLook;
  /** The repositories of the environment that supplied the row. */
  readonly repos: PageHeader['repos'];
  readonly scope: Pick<ScopeView, 'workItemId' | 'cwd' | 'earlier'> | null;
  readonly session: Pick<SessionView, 'parent'> | null;
}

/**
 * The chip for the shown work item, null with none shown or while it would name nothing: it names the environment while two or more run a checked project, and
 * the project while several are checked (the row's `shownProject`). The folder is the scope's, which stays the current session's, so an
 * earlier or a child session shows none, and neither does a work item with no session.
 */
export function placeOf({ machine, environments, row, look, repos, scope, session }: PlaceSource): PlaceView | null {
  const environment = environments >= 2 ? machine.name : null;
  const project = row?.shownProject?.name ?? null;

  if (scope === null || scope.workItemId === null || (environment === null && project === null)) {
    return null;
  }

  // With no session the scope's folder is the checkout, which no session runs in yet.
  const current = session !== null && scope.earlier !== true && session.parent === undefined;

  return {
    machine,
    environment,
    project,
    facts: {
      project: row === null ? null : (row.shownProject ?? (row.project === undefined ? null : look(row.project))),
      repository: row?.repo === undefined ? null : { name: row.repo.title, folder: repos.find((one) => one.name === row.repo!.title)?.folder ?? null },
      folder: current ? scope.cwd : null,
      playbook: row === null || row.playbook === '' || row.standIn === true ? null : row.playbook,
    },
  };
}

/** The details: each fact only with a value. */
function PlaceFacts({ view }: { view: PlaceView }): VNode {
  const { project, repository, folder, playbook } = view.facts;

  return (
    <dl class="place-facts">
      <dt>{t('common.environment.label')}</dt>
      <dd>
        <MachineIcon icon={view.machine.icon} />
        {view.machine.name}
      </dd>
      {project === null ? null : (
        <>
          <dt>{t('common.project.label')}</dt>
          <dd>
            <ProjectTile project={project} size="row" />
            {project.name}
          </dd>
        </>
      )}
      {repository === null ? null : (
        <>
          <dt>{t('common.repository.label')}</dt>
          <dd>
            <span class="codicon codicon-repo" aria-hidden="true"></span>
            {repository.name}
            {repository.folder === null || repository.folder === repository.name ? null : <span class="place-muted">{repository.folder}</span>}
          </dd>
        </>
      )}
      {folder === null ? null : (
        <>
          <dt>{t('common.folder.label')}</dt>
          <dd class="place-folder">
            <code>{folder}</code>
            <CopyButton key={folder} class="icon" label={t('conversation.place.copyFolder.label')} data={{ 'data-action': 'place-copy-folder' }} onCopy={() => copyText(folder)} />
          </dd>
        </>
      )}
      {playbook === null ? null : (
        <>
          <dt>{t('common.playbook.label')}</dt>
          <dd>
            <i>{playbook}</i>
          </dd>
        </>
      )}
    </dl>
  );
}

/**
 * The chip, drawn as the Model and harness chip beside it: the environment's icon and one label of its name and the project's, with no border or chevron. A press opens
 * the details, a panel on a desktop and a sheet on a phone.
 */
export function PlaceChip({ view }: { view: PlaceView }): VNode {
  const shown = [view.environment, view.project].filter((one) => one !== null).join(' · ');
  const named = t('conversation.place.chip.label', { place: shown });

  return (
    <MenuButton
      anchor="menu-anchor place-anchor"
      look="bar"
      class="place-chip"
      action="place"
      popup="dialog"
      chevron={false}
      name={named}
      title={shown}
      face={
        <>
          <MachineIcon icon={view.machine.icon} />
          <span class="place-label part-line">
            {view.environment === null ? null : <span class="place-environment part-text">{view.environment}</span>}
            {/* The project's name follows the environment's as the smaller part, or stands alone as the main one. */}
            {view.project === null ? null : view.environment === null ? (
              <span class="place-project part-text">{view.project}</span>
            ) : (
              <span class="place-project">
                <span class="part-dot"> · </span>
                <span class="part-text">{view.project}</span>
              </span>
            )}
          </span>
        </>
      }
      sheet={{ title: t('conversation.place.runsIn.label'), class: 'place-sheet' }}
    >
      {(_close, inSheet) =>
        inSheet ? (
          <PlaceFacts view={view} />
        ) : (
          <div class="glass menu place-panel" role="dialog" aria-label={t('conversation.place.runsIn.label')}>
            <PlaceFacts view={view} />
          </div>
        )
      }
    </MenuButton>
  );
}
