// Plugin apps: each app the page's own environment runs, one strip button per app, and the app shown as a main view (mainView.ts), whole beside
// the icon strip: a head the page draws, with the app's name, the environment picker while several reached environments run its plugin, and
// Reload in its menu, over what its page module's `App` draws for the environment chosen (pluginPages.tsx). An app whose plugin only another
// environment runs has no button: the page never runs code another environment served.
import type { ComponentChild, VNode } from 'preact';
import { useState } from 'preact/hooks';
import type { PluginIcon, PluginSlots } from '@volant/shared/routes/pluginRoutes';
import { t } from '../language/pageTexts.js';
import { environmentName } from '../connection/environment.js';
import { EnvironmentPicker } from '../connection/dialogEnvironment.js';
import type { EnvironmentChoice } from '../connection/dialogEnvironment.js';
import type { EnvironmentClient, PageEnvironments } from '../connection/environments.js';
import { isPhone } from '../shell/layout.js';
import { MenuButton, MenuRow } from '../shell/menu.js';
import { useSlice } from '../shell/store.js';
import type { Store } from '../shell/store.js';
import { PluginBoundary } from './pluginPages.js';
import type { PluginPages } from './pluginPages.js';

/** An app the strip offers: its plugin's ID and name and its icon, as the page's own environment lists it. */
export interface PluginApp {
  readonly id: string;
  readonly name: string;
  readonly icon: PluginIcon;
}

/**
 * The app shown, by its plugin's ID, the address of the environment chosen for it, null for the first that runs it, and how many times Reload
 * drew it anew.
 */
type Shown = { readonly id: string; readonly environment: string | null; readonly loads: number } | null;

export function pluginApps(store: Store, environments: Pick<PageEnvironments, 'all' | 'of' | 'own'>) {
  const slice = store.own<'pluginApp', Shown>('pluginApp', null);
  /** The app's plugin's slots in each environment that runs it, the page's own first, with that environment. */
  const listings = (id: string): Array<{ client: EnvironmentClient; slots: PluginSlots }> =>
    environments.all().flatMap((client) => client.link.plugins().filter((one) => one.id === id && one.native !== undefined && one.native.off !== true).map((slots) => ({ client, slots })));
  /** The environment the shown app's view uses: the one chosen while it lists the app, else the first that does, else the page's own. */
  const client = (): EnvironmentClient => {
    const shown = slice.get();
    const listed = shown === null ? [] : listings(shown.id);

    return listed.find((one) => one.client.environment.address === shown?.environment)?.client ?? listed[0]?.client ?? environments.own;
  };

  return {
    subscribe: slice.subscribe,
    /** Every app the page's own environment runs, in the order it lists them. */
    apps: (): PluginApp[] =>
      environments.own.link.plugins().flatMap((slots) => (slots.native?.app === undefined || slots.native.off === true ? [] : [{ id: slots.id, name: slots.name, icon: slots.native.app.icon }])),
    /** Whether the page's own environment runs app `id`'s page module, which the page imports only from there. */
    runsHere: (id: string): boolean => environments.own.link.plugins().some((one) => one.id === id && one.native?.hash != null && one.problem === undefined),
    /** The ID of the app shown; null with none. */
    shown: (): string | null => slice.get()?.id ?? null,
    /** Shows app `id`, in the environment at `address` where it runs there, else the first that runs it. */
    open: (id: string, address: string | null = null): void => slice.set({ id, environment: address, loads: 0 }),
    /** Draws the shown app anew, as its menu's Reload does. */
    reload: (): void => {
      const shown = slice.get();

      if (shown !== null) slice.set({ ...shown, loads: shown.loads + 1 });
    },
    /** How many times Reload drew the shown app anew. */
    loads: (): number => slice.get()?.loads ?? 0,
    close: (): void => slice.set(null),
    client,
    /** The shown app's slots in the environment its view uses; null while that environment does not list it. */
    slots: (): PluginSlots | null => {
      const shown = slice.get();

      return shown === null ? null : (listings(shown.id).find((one) => one.client === client())?.slots ?? null);
    },
    /** The environment picker's choices: each environment that runs the shown app's plugin. */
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

/** An app's icon: its codicon, or its SVG path in the strip's icon color. */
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
      <MenuButton as="span" anchor="menu-anchor plugin-app-more" look="icon" action="plugin-app-more" name={t('plugins.actions.label')} title={t('plugins.actions.label')} icon="ellipsis" menu="">
        {(close) => <MenuRow action="plugin-app-reload" icon="refresh" label={t('common.reload.label')} onClick={() => (close(true), apps.reload())} />}
      </MenuButton>
    </div>
  );
}

/** The app view's body: the app its page module draws for the environment chosen, or why it cannot show. */
export function AppPane({ apps, pages, projects }: { apps: PluginApps; pages: PluginPages; projects: readonly string[] }): ComponentChild {
  const client = apps.client();
  const slots = apps.slots();
  const id = apps.shown()!;
  const [, redraw] = useState(0);

  useSlice(pages);

  const loaded = pages.page(id);
  const failed = (error: string): VNode => (
    <div class="empty-pane plugin-empty">
      <p class="error">{apps.apps().find((one) => one.id === id)?.name ?? id}: {error}</p>
      <p class="empty">{t('plugins.fix.note')}</p>
    </div>
  );

  if (slots === null) {
    return <div class="empty-pane plugin-empty"><p class="empty">{t(client.link.connected() ? 'plugins.appGone.empty' : 'common.notReached.error', { environment: environmentName(client.environment) })}</p></div>;
  }

  if (slots.problem !== undefined) {
    return failed(slots.problem);
  }

  if (client.link.key() === null) {
    return (
      <div class="empty-pane plugin-empty">
        <p class="empty">{t('common.notReached.error', { environment: environmentName(client.environment) })}</p>
        <button type="button" class="dialog-button primary" data-action="plugin-try-again" onClick={() => (client.link.retryNow(), redraw((one) => one + 1))}>{t('common.tryAgain.label')}</button>
      </div>
    );
  }

  if (loaded === null) {
    return apps.runsHere(id)
      ? <div class="empty-pane plugin-empty"><p class="empty">{t('plugins.loading.status', { plugin: slots.name })}</p></div>
      : <div class="empty-pane plugin-empty"><p class="empty">{t('plugins.otherEnvironment.empty', { plugin: slots.name })}</p></div>;
  }

  if ('error' in loaded) {
    return failed(loaded.error);
  }

  const App = loaded.page.App;

  if (App === undefined) {
    return failed(t('plugins.noApp.error'));
  }

  return (
    <div class="plugin-app-body" key={`${client.environment.address} ${apps.loads()}`}>
      <PluginBoundary fallback={failed} failed={(error) => pages.failed(id, error)}>
        <App environment={client.environment} projects={projects} phone={isPhone()} />
      </PluginBoundary>
    </div>
  );
}
