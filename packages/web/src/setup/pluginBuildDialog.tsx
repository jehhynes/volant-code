// Settings › Plugins' Build a plugin…: names a service and starts a session that follows the included plugin skill, which builds a ticket
// source for it. The `pluginBuild` slice holds what is entered and what the server listed; only this module writes it.
import type { ModelPreference } from '@volant/shared/models';
import { PLUGIN_BUILD, SERVICE_MAX } from '@volant/shared/routes/setupRoutes';
import { t } from '../language/pageTexts.js';
import { ModalFrame, pressPrimary } from '../dialogs/modalFrame.js';
import type { HeaderDialog } from '../list/headerDialog.js';
import { ModelPicker } from '../models/modelPicker.js';
import type { Store } from '../shell/store.js';
import { HarnessFixes } from './harnessFixes.js';
import type { SetupDialogDeps } from './setupDialog.js';
import { anyReady, readHarnesses, runWith, sentChoice, UNREAD } from './skillStart.js';
import type { SkillStart } from './skillStart.js';

interface PluginBuildForm {
  readonly service: string;
  /** The project its work item is made in; '' before the page shows one. */
  readonly project: string;
  readonly start: SkillStart;
  /** The start's operation ID, kept until what it sends changes, so Start after a lost answer opens the work item already made. */
  readonly opId: string;
  readonly busy: boolean;
  readonly error: string | null;
}

const EMPTY: PluginBuildForm = { service: '', project: '', start: UNREAD, opId: '', busy: false, error: null };

export interface PluginBuildDeps extends Pick<SetupDialogDeps, 'client' | 'select' | 'openHarnesses'> {
  readonly dialogs: HeaderDialog;
  /** The checked projects this environment runs, in the list's order, which its server takes work for. */
  projects(): ReadonlyArray<{ readonly key: string; readonly name: string }>;
}

/** Adds the pluginBuild slice to the store. */
export function pluginBuildDialog(store: Store, { dialogs, client, select, openHarnesses, projects }: PluginBuildDeps) {
  const slice = store.own<'pluginBuild', PluginBuildForm>('pluginBuild', EMPTY);
  const update = (change: Partial<PluginBuildForm>): void => slice.set({ ...slice.get(), ...change });
  /** Counts the dialog's openings, so an answer for one closed since changes nothing. */
  let opening = 0;

  const read = async (refresh: 'stale' | 'all'): Promise<void> => {
    const mine = opening;

    update({ start: { ...slice.get().start, checking: true } });

    const answer = await readHarnesses(client, refresh);

    if (mine === opening) update({ start: { ...slice.get().start, ...answer, checking: false } });
  };
  const close = (): void => {
    opening++;
    if (dialogs.shown() === 'plugin-build') dialogs.close();
    slice.set(EMPTY);
  };

  return {
    get: (): PluginBuildForm => slice.get(),
    subscribe: slice.subscribe,
    projects,
    open: (): void => {
      opening++;
      slice.set({ ...EMPTY, opId: client.newOp(), project: projects()[0]?.key ?? '' });
      dialogs.open('plugin-build');
      void read('stale');
    },
    close: (): void => {
      if (!slice.get().busy) close();
    },
    setService: (service: string): void => update({ service, opId: client.newOp() }),
    setProject: (project: string): void => update({ project, opId: client.newOp() }),
    setChoice: (choice: ModelPreference): void => update({ start: { ...slice.get().start, choice }, opId: client.newOp() }),
    check: (): void => void read('all'),
    go: async (): Promise<void> => {
      const { service, project, start, opId, busy } = slice.get();
      const mine = opening;

      if (busy) return;
      update({ busy: true, error: null });

      const answer = await client.callRoute(PLUGIN_BUILD, { opId, service, project, ...sentChoice(start) });

      if (mine !== opening) return;
      if ('failed' in answer) return update({ busy: false, error: String(answer.failed.body['error'] ?? t('common.serverNoAnswer.error')) });

      close();
      select(answer.value.workItemId);
    },
    openHarnesses: (): void => {
      close();
      openHarnesses();
    },
  };
}

export type PluginBuildDialog = ReturnType<typeof pluginBuildDialog>;

export function PluginBuildView({ dialog }: { dialog: PluginBuildDialog }) {
  const { service, project, start, busy, error } = dialog.get();
  const projects = dialog.projects();
  const stuck = start.read !== null && !anyReady(start);

  return (
    <ModalFrame
      title={t('app.pluginBuild.page.label')}
      titleId="plugin-build-title"
      wide="setup-dialog"
      dismiss={dialog.close}
      escape={dialog.close}
      focus="#plugin-build-service"
      buttons={
        <>
          <button type="button" class="dialog-button" data-dismiss disabled={busy} onClick={dialog.close}>
            {t('common.cancel.label')}
          </button>
          <button type="button" class="dialog-button primary" data-action="plugin-build-start" disabled={busy || service.trim() === '' || project === '' || !anyReady(start)} aria-busy={busy ? 'true' : undefined} onClick={() => void dialog.go()}>
            {t('common.start.label')}
          </button>
        </>
      }
    >
      <p class="setup-lead">{t('app.pluginBuild.page.help')}</p>
      <div class="dialog-field">
        <label class="dialog-label" for="plugin-build-service">
          {t('app.pluginBuild.service.label')}
        </label>
        <input
          type="text"
          id="plugin-build-service"
          class="dialog-input"
          value={service}
          maxLength={SERVICE_MAX}
          placeholder={t('app.pluginBuild.service.placeholder')}
          autocomplete="off"
          disabled={busy}
          onInput={(event) => dialog.setService(event.currentTarget.value)}
          onKeyDown={(event) => event.key === 'Enter' && pressPrimary(event.currentTarget)}
        />
      </div>
      {projects.length > 0 ? null : (
        <p class="dialog-error" role="alert">
          {t('app.pluginBuild.noProject.error')}
        </p>
      )}
      {projects.length < 2 ? null : (
        <div class="dialog-field">
          <label class="dialog-label" for="plugin-build-project">
            {t('app.pluginBuild.project.label')}
          </label>
          <select id="plugin-build-project" class="dialog-select" value={project} disabled={busy} onChange={(event) => dialog.setProject(event.currentTarget.value)}>
            {projects.map((one) => (
              <option key={one.key} value={one.key}>
                {one.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {stuck ? (
        <HarnessFixes states={start.read!.states} checking={start.checking} check={dialog.check} openHarnesses={dialog.openHarnesses} />
      ) : (
        <div class="dialog-field">
          <label class="dialog-label" for="plugin-build-run-with">
            {t('app.harnesses.runWith.label')}
          </label>
          <ModelPicker id="plugin-build-run-with" {...runWith(start, busy, dialog.setChoice)} />
        </div>
      )}
      {(error ?? start.failed) === null ? null : (
        <p class="dialog-error" role="alert">
          {error ?? start.failed}
        </p>
      )}
    </ModalFrame>
  );
}
