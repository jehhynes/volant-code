// The project's General page's Identity card: its key with Rename…, and its managing environment: a choice among the environments the page reaches
// that run the project, applied to all of them at once, or with no other, Use this environment while `managedBy` leaves it out or names it wrongly; and, while another environment manages it and this one is not paired with it, the code that pairs them.
import { t } from '../../language/pageTexts.js';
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
  const others = environment === undefined ? [] : state.runners(project);
  const nameOf = (id: string): string => (id === environment?.id ? t('settings.thisEnvironment.label') : (others.find((one) => one.id === id)?.name ?? (id === manager.id ? manager.value : t('settings.environmentNamed.label', { id }))));
  // Those that name another than this environment does, or none, which leaves two managing environments, or a ticket that starts in one alone.
  const differ = manager.id === '' ? [] : others.filter((one) => one.managedBy !== manager.id);
  const oldAddress = manager.stale && !manager.other && manager.id !== '';
  const unpaired = manager.other && environment !== undefined && pairedWith(links, manager.id) === false;

  return (
    <>
      <ValueRow id="settings-project-key" label={t('settings.projectKey.label')} help={t('settings.projectKey.help')} value={project} mono>
        <button
          type="button"
          class="dialog-button"
          data-command="rename-project"
          data-tip={t('settings.renameKey.tip')}
          onClick={() => on.button({ command: 'rename-project', label: t('settings.renameKey.open.label'), argument: project })}
        >
          {t('settings.renameKey.open.label')}
        </button>
      </ValueRow>
      <ValueRow
        id="settings-project-manager"
        label={t('settings.manager.label')}
        help={unpaired ? t('settings.manager.startedHere.help', { duties: manager.help, manager: manager.value }) : manager.help}
        value={others.length === 0 ? manager.value : null}
        errors={errors}
      >
        {environment === undefined || others.length === 0 ? null : (
          <select
            class="dialog-select settings-select"
            aria-label={t('settings.manager.label')}
            disabled={state.dirty}
            data-tip={state.dirty ? t('settings.manager.saveFirst.tip') : undefined}
            onChange={(event) => {
              const chosen = event.currentTarget.value;

              // The confirmation decides, so the select shows what is in force.
              event.currentTarget.value = manager.id;
              on.chooseManager(project, chosen);
            }}
          >
            {[environment.id, ...others.map((one) => one.id)].includes(manager.id) ? null : (
              <option value={manager.id} selected disabled>
                {manager.id === '' ? t('settings.manager.unnamed.label') : manager.value}
              </option>
            )}
            <option value={environment.id} selected={manager.id === environment.id}>
              {t('settings.nav.environment.label')}
            </option>
            {others.map((one) => (
              <option value={one.id} selected={manager.id === one.id}>
                {one.name}
              </option>
            ))}
          </select>
        )}
        {environment === undefined || !(others.length === 0 ? manager.stale : oldAddress) ? null : (
          <button type="button" class="dialog-button" data-command="manage-here" data-tip={t('settings.manager.useThis.tip')} onClick={() => on.button({ command: 'manage-here', label: t('settings.manager.useThis.label'), argument: project })}>
            {t('settings.manager.useThis.label')}
          </button>
        )}
        {differ.length === 0 ? null : (
          <>
            <span class="settings-value-text warning">{differ.map((one) => (one.managedBy === null ? t('settings.manager.notSetOn.status', { name: one.name }) : t('settings.manager.setTo.status', { manager: nameOf(one.managedBy), name: one.name }))).join(', ')}</span>
            <button type="button" class="dialog-button" data-command="manager-everywhere" disabled={state.dirty} data-tip={state.dirty ? t('settings.manager.saveFirst.tip') : undefined} onClick={() => on.chooseManager(project, manager.id)}>
              {t('settings.manager.setEverywhere.label')}
            </button>
          </>
        )}
        {unpaired ? <span class="settings-value-text warning">{t('settings.manager.notPaired.status')}</span> : null}
        {unpaired && manager.address !== null ? <CodeEntry label={codeFrom(manager.value)} value={links.typed[project] ?? ''} busy={links.busy} go={t('settings.link.pair.label')} type={(text) => on.typeLinkCode(project, text)} press={() => on.pairManager(project)} /> : null}
        {unpaired || (manager.other && links.view === null) ? <ErrorLine error={links.error} /> : null}
        {manager.other && links.view === null && links.error !== null ? (
          <button type="button" class="dialog-button" disabled={links.busy} onClick={(event) => showWorking(event.currentTarget, on.reloadLinks)}>
            {t('common.tryAgain.label')}
          </button>
        ) : null}
      </ValueRow>
    </>
  );
}
