// Plugin apps (plugin slice 1): each app the reached environments' `hello`s list, one strip button per app ID, and the app shown as a main view
// (mainView.ts), whole beside the icon strip: a head the page draws, with the app's name, the environment picker while several reached
// environments run it, and Reload in its menu, over the app's frame from the environment chosen.
import type { ComponentChild, VNode } from 'preact';
import { useState } from 'preact/hooks';
import type { PluginIcon, PluginSlots } from '@volant/shared/routes/pluginRoutes';
import { environmentName } from '../connection/environment.js';
import { EnvironmentPicker } from '../connection/dialogEnvironment.js';
import type { EnvironmentChoice } from '../connection/dialogEnvironment.js';
import type { EnvironmentClient, PageEnvironments } from '../connection/environments.js';
import { isPhone } from '../shell/layout.js';
import { Menu } from '../shell/menu.js';
import { MenuRow } from '../tabs/strip.js';
import type { Store } from '../shell/store.js';
import { PluginFrame } from './pluginFrame.js';
import type { FrameActions } from './pluginFrame.js';

/** An app the strip offers: its plugin's ID and name and its icon, from the first environment, the page's own first, that lists it. */
export interface PluginApp {
  readonly id: string;
  readonly name: string;
  readonly icon: PluginIcon;
}

/**
 * The app shown, by its plugin's ID, the address of the environment chosen for it, null for the first that runs it, and how many times Reload
 * built its frame anew.
 */
type Shown = { readonly id: string; readonly environment: string | null; readonly loads: number } | null;

export function pluginApps(store: Store, environments: Pick<PageEnvironments, 'all' | 'of' | 'own'>) {
  const slice = store.own<'pluginApp', Shown>('pluginApp', null);
  /** The app's slots in each environment that lists it, the page's own first, with that environment. */
  const listings = (id: string): Array<{ client: EnvironmentClient; slots: PluginSlots }> =>
    environments.all().flatMap((client) => client.link.plugins().filter((one) => one.id === id && one.app !== undefined).map((slots) => ({ client, slots })));
  /** The environment the shown app's view uses: the one chosen while it lists the app, else the first that does, else the page's own. */
  const client = (): EnvironmentClient => {
    const shown = slice.get();
    const listed = shown === null ? [] : listings(shown.id);

    return listed.find((one) => one.client.environment.address === shown?.environment)?.client ?? listed[0]?.client ?? environments.own;
  };

  return {
    subscribe: slice.subscribe,
    /** Every app the reached environments list, once each, in the order they list them, the page's own first. */
    apps: (): PluginApp[] => {
      const seen = new Map<string, PluginApp>();

      for (const one of environments.all()) {
        for (const slots of one.link.plugins()) {
          if (slots.app !== undefined && !seen.has(slots.id)) seen.set(slots.id, { id: slots.id, name: slots.name, icon: slots.app.icon });
        }
      }

      return [...seen.values()];
    },
    /** The ID of the app shown; null with none. */
    shown: (): string | null => slice.get()?.id ?? null,
    /** Shows app `id`, in the environment at `address` where it runs there, else the first that runs it. */
    open: (id: string, address: string | null = null): void => slice.set({ id, environment: address, loads: 0 }),
    /** Builds the shown app's frame anew, as its menu's Reload does. */
    reload: (): void => {
      const shown = slice.get();

      if (shown !== null) slice.set({ ...shown, loads: shown.loads + 1 });
    },
    /** How many times Reload built the shown app's frame anew. */
    loads: (): number => slice.get()?.loads ?? 0,
    close: (): void => slice.set(null),
    client,
    /** The shown app's slots in the environment its view uses; null while that environment does not list it. */
    slots: (): PluginSlots | null => {
      const shown = slice.get();

      return shown === null ? null : (listings(shown.id).find((one) => one.client === client())?.slots ?? null);
    },
    /** The environment picker's choices: each environment that lists the shown app. */
    choice: {
      choices: (): readonly EnvironmentChoice[] => {
        const shown = slice.get();

        return shown === null ? [] : listings(shown.id).map(({ client: one }) => ({ address: one.environment.address, name: environmentName(one.environment), icon: one.link.icon(), local: one.link.local(), reached: one.environment.own || one.link.connected() }));
      },
      client,
      choose: (address: string): void => {
        const shown = slice.get();

        if (shown !== null) slice.set({ ...shown, environment: address });
      },
    },
  };
}

export type PluginApps = ReturnType<typeof pluginApps>;

/** An app's icon: its codicon, or its SVG path in the strip's icon colour. */
export function AppIcon({ icon }: { icon: PluginIcon }): VNode {
  if ('codicon' in icon) {
    return <span class={`codicon codicon-${icon.codicon}`} aria-hidden="true"></span>;
  }

  return (
    <svg class="app-icon" viewBox={icon.viewBox} aria-hidden="true" fill={icon.outline === true ? 'none' : 'currentColor'} stroke={icon.outline === true ? 'currentColor' : 'none'}>
      <path d={icon.path} fill-rule={icon.fillRule ?? 'nonzero'} />
    </svg>
  );
}

/** The app view's head: its name, the environment picker while several reached environments run it, and its menu with Reload. */
export function AppHead({ apps }: { apps: PluginApps }): VNode {
  const app = apps.apps().find((one) => one.id === apps.shown());

  return (
    <div class="header plugin-app-header">
      <h2 class="plugin-app-title">{app?.name ?? apps.shown()}</h2>
      <EnvironmentPicker choice={apps.choice} />
      <Menu
        as="span"
        class="menu-anchor plugin-app-more"
        button={(open, toggle) => (
          <button type="button" class={`icon${open ? ' open' : ''}`} data-action="plugin-app-more" aria-haspopup="menu" aria-expanded={open} title="App actions" aria-label="App actions" onClick={(event) => toggle(event)}>
            <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
          </button>
        )}
      >
        {(close) => (
          <div class="menu glass" role="menu" aria-label="App actions">
            <MenuRow attrs={{ 'data-action': 'plugin-app-reload' }} icon={<span class="codicon codicon-refresh" />} label="Reload" onClick={() => (close(true), apps.reload())} />
          </div>
        )}
      </Menu>
    </div>
  );
}

/** The app view's body: the app's frame from the environment chosen, or why it cannot show. */
export function AppPane({ apps, projects, actions }: { apps: PluginApps; projects: readonly string[]; actions: FrameActions }): ComponentChild {
  const client = apps.client();
  const slots = apps.slots();
  const key = client.link.key();
  const [, redraw] = useState(0);

  if (slots === null || slots.app === undefined) {
    return <div class="empty-pane plugin-empty"><p class="empty">{client.link.connected() ? `${environmentName(client.environment)} no longer runs this app.` : `${environmentName(client.environment)} is not reached.`}</p></div>;
  }

  if (slots.problem !== undefined) {
    return (
      <div class="empty-pane plugin-empty">
        <p class="error">{slots.name}: {slots.problem}</p>
        <p class="empty">Fix it in Settings › Plugins, then restart the server.</p>
      </div>
    );
  }

  if (key === null) {
    return (
      <div class="empty-pane plugin-empty">
        <p class="empty">{environmentName(client.environment)} is not reached.</p>
        <button type="button" class="dialog-button primary" data-action="plugin-try-again" onClick={() => (client.link.retryNow(), redraw((one) => one + 1))}>Try again</button>
      </div>
    );
  }

  return (
    <PluginFrame
      key={`${client.environment.address} ${slots.id} ${apps.loads()}`}
      pageKey={key}
      post={client.post}
      plugin={slots.id}
      entry={slots.app.entry}
      slot="app"
      title={slots.name}
      context={{ environment: { id: client.link.id() ?? '', name: environmentName(client.environment) }, projects: [...projects], phone: isPhone() }}
      actions={actions}
    />
  );
}
