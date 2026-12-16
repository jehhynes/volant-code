// Settings › This environment › General: the machine's name and the icon every device shows for it, chosen from the icon grid and kept at once in
// this environment's store, not in settings.json, which several machines may share; its ID and tailnet address, to copy; and the build and
// system it runs. A paired device gets no ID, address or system (`EnvironmentInfo`), so it shows the name, icon and build.
import type { VNode } from 'preact';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import type { EnvironmentInfo } from '@volant/shared/routes/settingsRoutes';
import { CopyValue } from '../../dialogs/copyValue.js';
import { MACHINE_ICON_CHOICES } from '../../connection/machineIcon.js';
import type { Machine } from '../../connection/machineIcon.js';
import { IconSelect } from '../../shell/iconGrid.js';
import { Caption, ValueRow } from '../fieldRows.js';
import { fixedPage } from '../settingsPage.js';

export const ENVIRONMENT = fixedPage('This environment', 'environment', 'General', "This environment's name and icon, where it is reached, and the build and system it runs.", () => [{ heading: '', block: 'environment', fields: [] }]);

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
