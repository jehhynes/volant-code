// Settings › This environment › General: the machine's name and the icon every device shows for it, chosen from the icon grid and kept at once in
// this environment's store, not in settings.json, which several machines may share; its ID and tailnet address, to copy; the build and
// system it runs; Connect your process; and its version, with the update check. A paired device gets no ID, address or system (`EnvironmentInfo`), so it shows the name, icon and build.
import type { VNode } from 'preact';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import type { EnvironmentInfo } from '@volant/shared/routes/settingsRoutes';
import { t } from '../../language/pageTexts.js';
import { CopyValue } from '../../dialogs/copyValue.js';
import { MACHINE_ICON_CHOICES } from '../../connection/machineIcon.js';
import type { Machine } from '../../connection/machineIcon.js';
import { IconSelect } from '../../shell/iconGrid.js';
import { showWorking } from '../../shell/working.js';
import { Caption, ValueRow } from '../fieldRows.js';
import { UPDATES_FIELDS } from '@volant/domain/settings/sections';
import type { UpdateInfo } from '@volant/shared/routes/updateRoutes';
import { declaredAt } from '../fields.js';
import type { Section } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';

export const ENVIRONMENT = fixedPage('environment', 'environment', 'settings.environment.page.label', 'settings.environment.page.help', environmentSections, ['updates']);

/** Connect your process and the Updates section show on this computer's page alone, as the environment's ID does; a server built from source has no update check to turn off. */
function environmentSections({ config: { environment } }: EditorState): Section[] {
  return [
    { heading: '', block: 'environment', fields: [] },
    ...(environment === undefined ? [] : [{ heading: '', block: 'connect-process' as const, fields: [] }]),
    ...(environment === undefined ? [] : [{ heading: t('settings.updates.label'), block: 'updates' as const, fields: environment.update === undefined ? [] : [declaredAt(UPDATES_FIELDS, 'updates', 'check')] }]),
  ];
}

export function ConnectProcessBlock({ on }: { on: Pick<Handlers, 'connectProcess'> }): VNode {
  return (
    <ValueRow id="settings-connect-process" label={t('settings.connectProcess.label')} help={t('settings.connectProcess.help')} value={null}>
      <button type="button" class="dialog-button" data-action="connect-process" onClick={on.connectProcess}>
        {t('settings.connectProcess.start.label')}
      </button>
    </ValueRow>
  );
}

/** The version, whether a newer one is out, Check now and Update…. */
export function UpdatesBlock({ update, checking, on }: { update: UpdateInfo | undefined; checking: boolean; on: Pick<Handlers, 'checkUpdate' | 'installUpdate'> }): VNode {
  if (update === undefined) {
    return <ValueRow id="settings-version" label={t('settings.version.label')} help={t('settings.version.fromSource.help')} value={t('settings.version.fromSource.label')} />;
  }

  const { version, latest, installed, checkedAt, error } = update;
  const state = latest !== null ? t('settings.version.available.status', { version, latest }) : installed !== null ? t('settings.version.starting.status', { version, installed }) : checkedAt !== null && error === null ? t('settings.version.isLatest.status', { version }) : version;

  return (
    <ValueRow id="settings-version" label={t('settings.version.label')} help={t('settings.version.help')} value={state} errors={error === null ? [] : [error]}>
      <button type="button" class="dialog-button" data-action="update-check" disabled={checking} onClick={(event) => showWorking(event.currentTarget, on.checkUpdate)}>
        {t('settings.version.checkNow.label')}
      </button>
      {latest === null ? null : (
        <button type="button" class="dialog-button primary" data-action="update-install" onClick={() => on.installUpdate(latest)}>
          {t('settings.version.update.label')}
        </button>
      )}
    </ValueRow>
  );
}

export function EnvironmentBlock({ machine, build, environment, error, choose }: { machine: Machine | null; build: string | null; environment: EnvironmentInfo | undefined; error: string | null; choose(icon: EnvironmentIcon): void }): VNode {
  const copied = environment?.copiedFrom == null ? '' : ` ${t('settings.environmentId.copiedFrom.help', { id: environment.copiedFrom })}`;

  return (
    <>
      {machine === null ? null : <EnvironmentRow machine={machine} error={error} choose={choose} />}
      {environment === undefined ? null : (
        <>
          <ValueRow id="settings-environment-id" label={t('settings.environmentId.label')} help={`${t('settings.environmentId.help')}${copied}`} value={null}>
            <CopyValue value={environment.id} label={t('settings.environmentId.copied.label')} />
          </ValueRow>
          <ValueRow
            id="settings-environment-address"
            label={t('settings.tailnetAddress.label')}
            help={environment.address === null ? t('settings.tailnetAddress.none.help') : t('settings.tailnetAddress.help')}
            value={environment.address === null ? t('settings.none.label') : null}
            errors={environment.unserved === null ? [] : [environment.unserved]}
          >
            {environment.address === null ? null : <CopyValue value={environment.address} label={t('settings.address.label')} />}
          </ValueRow>
        </>
      )}
      {build === null ? null : <ValueRow id="settings-environment-build" label={t('settings.build.label')} help={t('settings.build.help')} value={build} />}
      {environment === undefined ? null : <ValueRow id="settings-environment-os" label={t('settings.operatingSystem.label')} help={t('settings.operatingSystem.help')} value={environment.os} />}
    </>
  );
}

function EnvironmentRow({ machine, error, choose }: { machine: Machine; error: string | null; choose(icon: EnvironmentIcon): void }): VNode {
  return (
    <div class="settings-row environment-row" data-path="environment-icon">
      <Caption id="settings-environment" label={t('settings.nav.environment.label')} help={t('settings.machine.help')} />
      <div class="settings-input environment-row-value">
        <span class="environment-row-name">{machine.name}</span>
        <IconSelect icons={MACHINE_ICON_CHOICES} value={machine.icon} label={t('common.icon.label')} action="environment-icon" class="settings-select environment-icon" choose={(icon) => choose(icon as EnvironmentIcon)} />
      </div>
      {error === null ? null : (
        <div class="settings-row-errors">
          <p class="settings-error" role="alert">{error}</p>
        </div>
      )}
    </div>
  );
}
