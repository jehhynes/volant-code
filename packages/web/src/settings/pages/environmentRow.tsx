// Settings › Sessions' This environment rows: the machine's name and the icon every device shows for it, chosen from a menu and kept at once in
// this environment's store, not in settings.json, which several machines may share; then its ID and tailnet address, to copy.
import type { VNode } from 'preact';
import { ENVIRONMENT_ICONS } from '@volant/shared/routes/pageRoutes';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import type { EnvironmentInfo } from '@volant/shared/routes/settingsRoutes';
import { CopyValue } from '../../dialogs/copyValue.js';
import { ICON_LABELS, MachineIcon } from '../../connection/machineIcon.js';
import type { Machine } from '../../connection/machineIcon.js';
import { Menu } from '../../shell/menu.js';
import { Caption, ValueRow } from '../fieldRows.js';

export function EnvironmentBlock({ machine, environment, error, choose }: { machine: Machine | null; environment: EnvironmentInfo | undefined; error: string | null; choose(icon: EnvironmentIcon): void }): VNode {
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
    </>
  );
}

function EnvironmentRow({ machine, error, choose }: { machine: Machine; error: string | null; choose(icon: EnvironmentIcon): void }): VNode {
  return (
    <div class="settings-row environment-row" data-path="environment-icon">
      <Caption id="settings-environment" label="This environment" help="Its machine name, and the icon every device shows for it. A new icon applies at once." />
      <div class="settings-input environment-row-value">
        <span class="environment-row-name">{machine.name}</span>
        <Menu
          as="span"
          class="menu-anchor"
          button={(open, toggle) => (
            <button type="button" class="dialog-select settings-select environment-icon" data-action="environment-icon" aria-haspopup="menu" aria-expanded={open} aria-label={`Icon: ${ICON_LABELS[machine.icon]}`} onClick={(event) => toggle(event)}>
              <MachineIcon icon={machine.icon} />
              <span class="environment-icon-label">{ICON_LABELS[machine.icon]}</span>
              <span class={`codicon codicon-chevron-${open ? 'up' : 'down'}`} aria-hidden="true"></span>
            </button>
          )}
        >
          {(close) => (
            <div class="menu glass" role="menu" aria-label="Icon">
              {ENVIRONMENT_ICONS.map((icon) => (
                <button
                  type="button"
                  class="menu-row"
                  role="menuitemradio"
                  aria-checked={icon === machine.icon}
                  data-value={icon}
                  onClick={() => {
                    close(true);
                    choose(icon);
                  }}
                >
                  <span class="menu-gutter" aria-hidden="true">{icon === machine.icon ? <span class="codicon codicon-check"></span> : null}</span>
                  <MachineIcon icon={icon} />
                  <span class="title">{ICON_LABELS[icon]}</span>
                </button>
              ))}
            </div>
          )}
        </Menu>
      </div>
      {error === null ? null : (
        <div class="settings-row-errors">
          <p class="settings-error" role="alert">{error}</p>
        </div>
      )}
    </div>
  );
}
