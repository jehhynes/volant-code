// Settings › This environment › General: the machine's name and the icon every device shows for it, chosen from the icon grid and kept at once in
// this environment's store, not in settings.json, which several machines may share; its ID and tailnet address, to copy; the build and
// system it runs; Connect your process; and its version, with the update check. A paired device gets no ID, address or system (`EnvironmentInfo`), so it shows the name, icon and build.
import type { VNode } from 'preact';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import type { EnvironmentInfo } from '@volant/shared/routes/settingsRoutes';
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

export const ENVIRONMENT = fixedPage('This environment', 'environment', 'General', "This environment's name and icon, where it is reached, and the build and system it runs.", environmentSections, ['updates']);

/** Connect your process and the Updates section show on this computer's page alone, as the environment's ID does; a server built from source has no update check to turn off. */
function environmentSections({ config: { environment } }: EditorState): Section[] {
  return [
    { heading: '', block: 'environment', fields: [] },
    ...(environment === undefined ? [] : [{ heading: '', block: 'connect-process' as const, fields: [] }]),
    ...(environment === undefined ? [] : [{ heading: 'Updates', block: 'updates' as const, fields: environment.update === undefined ? [] : [declaredAt(UPDATES_FIELDS, 'updates', 'check')] }]),
  ];
}

export function ConnectProcessBlock({ on }: { on: Pick<Handlers, 'connectProcess'> }): VNode {
  return (
    <ValueRow id="settings-connect-process" label="Connect your process" help="An agent connects the tickets, repositories and skills you work with, and keeps what is set up here. You review its setup before anything is applied." value={null}>
      <button type="button" class="dialog-button" data-action="connect-process" onClick={on.connectProcess}>
        Start…
      </button>
    </ValueRow>
  );
}

/** The version, whether a newer one is out, Check now and Update…. */
export function UpdatesBlock({ update, checking, on }: { update: UpdateInfo | undefined; checking: boolean; on: Pick<Handlers, 'checkUpdate' | 'installUpdate'> }): VNode {
  if (update === undefined) {
    return <ValueRow id="settings-version" label="Version" help="A server built from source is updated from its repository." value="Built from source" />;
  }

  const { version, latest, installed, checkedAt, error } = update;
  const state = latest !== null ? `, ${latest} is available` : installed !== null ? `, ${installed} starts once the server is quiet` : checkedAt !== null && error === null ? ', the latest' : '';

  return (
    <ValueRow id="settings-version" label="Version" help="Check now asks the npm registry, also while Check for updates is off." value={`${version}${state}`} errors={error === null ? [] : [error]}>
      <button type="button" class="dialog-button" data-action="update-check" disabled={checking} onClick={(event) => showWorking(event.currentTarget, on.checkUpdate)}>
        Check now
      </button>
      {latest === null ? null : (
        <button type="button" class="dialog-button primary" data-action="update-install" onClick={() => on.installUpdate(latest)}>
          Update…
        </button>
      )}
    </ValueRow>
  );
}

export function EnvironmentBlock({ machine, build, environment, error, choose }: { machine: Machine | null; build: string | null; environment: EnvironmentInfo | undefined; error: string | null; choose(icon: EnvironmentIcon): void }): VNode {
  const copied = environment?.copiedFrom == null ? '' : ` This Volant Code folder was copied from environment ${environment.copiedFrom} on another computer, so it has its own ID.`;

  return (
    <>
      {machine === null ? null : <EnvironmentRow machine={machine} error={error} choose={choose} />}
      {environment === undefined ? null : (
        <>
          <ValueRow id="settings-environment-id" label="Environment ID" help={`The ID this environment's server gave itself, which a project's managing environment names.${copied}`} value={null}>
            <CopyValue value={environment.id} label="the environment ID" />
          </ValueRow>
          <ValueRow
            id="settings-environment-address"
            label="Tailnet address"
            help={environment.address === null ? 'Where other environments and devices reach this one: none while Tailscale is off or has not answered.' : 'Where other environments and devices reach this one.'}
            value={environment.address === null ? 'None' : null}
            errors={environment.unserved === null ? [] : [environment.unserved]}
          >
            {environment.address === null ? null : <CopyValue value={environment.address} label="the address" />}
          </ValueRow>
        </>
      )}
      {build === null ? null : <ValueRow id="settings-environment-build" label="Build" help="The build of Volant Code this environment's server runs." value={build} mono />}
      {environment === undefined ? null : <ValueRow id="settings-environment-os" label="Operating system" help="The system and processor this environment's server runs on." value={environment.os} />}
    </>
  );
}

function EnvironmentRow({ machine, error, choose }: { machine: Machine; error: string | null; choose(icon: EnvironmentIcon): void }): VNode {
  return (
    <div class="settings-row environment-row" data-path="environment-icon">
      <Caption id="settings-environment" label="This environment" help="Its machine name, and the icon every device shows for it: its system's mark until another is chosen. A new icon applies at once." />
      <div class="settings-input environment-row-value">
        <span class="environment-row-name">{machine.name}</span>
        <IconSelect icons={MACHINE_ICON_CHOICES} value={machine.icon} label="Icon" action="environment-icon" class="settings-select environment-icon" choose={(icon) => choose(icon as EnvironmentIcon)} />
      </div>
      {error === null ? null : (
        <div class="settings-row-errors">
          <p class="settings-error" role="alert">{error}</p>
        </div>
      )}
    </div>
  );
}
