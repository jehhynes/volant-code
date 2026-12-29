// Plugins' page modules: each plugin the page's own environment runs with a page module is imported from that environment
// (`/page/plugin/<id>.mjs?h=<hash>`), its default export started with the page's `host`, and its contributions drawn in their places: an
// app's view, a gauge (the strip's gauges, Server's line and its picker's notes) and a page in Server's navigation. The page never runs code
// another environment served. A
// new hash imports the new file and starts it again; an import that ends after the plugin went off or changed is dropped. A
// module starts with the latest `hello` of each environment and its latest event from each since that `hello`, then each as it comes.
import { Component } from 'preact';
import type { ComponentChildren, ComponentType, VNode } from 'preact';
import { PLUGIN_CALL, pluginPagePath } from '@volant/shared/routes/pluginRoutes';
import type { PluginSlots } from '@volant/shared/routes/pluginRoutes';
import { t } from '../language/pageTexts.js';
import type { PluginServerPage } from '../console/heldSessions.js';
import { call } from '../connection/call.js';
import type { EnvironmentChoice } from '../connection/dialogEnvironment.js';
import type { Environment } from '../connection/environment.js';
import type { DictationProvider } from './dictationProvider.js';
import type { PageEnvironments } from '../connection/environments.js';
import type { Readable, Store } from '../shell/store.js';

/** What an environment's `hello` says that a plugin reads: its page key, new with each stream, and its host name. */
export interface PluginHello {
  readonly key: string | null;
  readonly host: string | null;
}

/** Whether the environment at an address runs a plugin, as its last `hello` said: on, off, with a problem, not at all, or too old to say. */
export type PluginState = 'on' | 'off' | 'problem' | 'absent' | 'older';

/** What a page module's `start` gets: the page's own objects, as they are. Nothing here is a compatibility promise. */
export interface PluginHost {
  readonly id: string;
  /** A value of the plugin's, kept across its module's restarts, which a component reads with `useSlice`. */
  slice<T>(name: string, initial: T): PluginSlice<T>;
  /** Adds the plugin's stylesheet to the page, until its module stops. */
  style(css: string): void;
  /** The environments Server's picker offers, in its order: every one the page has, reached or not, whichever projects are checked. */
  choices(): readonly EnvironmentChoice[];
  /** The environments the page is connected to, its own first, whichever projects it shows. */
  environments(): readonly Environment[];
  connected(address: string): boolean;
  state(address: string): PluginState;
  /** Each page event the plugin's server module sends, from every reached environment. */
  on(handler: (environment: Environment, data: unknown) => void): void;
  /** Each `hello` of every reached environment. */
  hello(handler: (environment: Environment, hello: PluginHello) => void): void;
  /** Calls a route of the plugin's instance on the environment at `address`, the page's own by default; its value, or throws why it failed. */
  call(route: string, input: unknown, address?: string): Promise<unknown>;
  openServer(address: string): void;
  openWorkItem(address: string, workItemId: number): void;
  projects(): readonly string[];
  phone(): boolean;
}

/** A plugin's kept value: `set` stores it and runs each listener `subscribe` added. */
export interface PluginSlice<T> extends Readable<T> {
  set(next: T): void;
}

/** An app's props: the environment its view's picker chose, the page's checked projects, and whether the page has a phone's layout. */
export interface AppProps {
  readonly environment: Environment;
  readonly projects: readonly string[];
  readonly phone: boolean;
}

/** The work item a plugin's tab shows, as the page's list row has it, read-only; a field the row lacks, as from an older server, is null. */
export interface WorkItemTabItem {
  readonly id: number;
  /** Its name, else its ticket's title. */
  readonly title: string;
  readonly project: string | null;
  /**
   * Its ticket: the source kind, such as `github` or a plugin's, its key as the list shows it, such as `acme/app#18`, its URL (null for an ad-hoc
   * ticket) and its reference in its source, such as `#18941`.
   */
  readonly ticket: { readonly kind: string; readonly key: string; readonly url: string | null; readonly ref: string | null };
  /** The playbook triage chose or a run named; null before triage and while something stands in for one, such as `ad-hoc`. */
  readonly playbook: string | null;
  readonly links: ReadonlyArray<{ readonly label: string; readonly url: string }>;
  /** The branch of its newest worktree. */
  readonly branch: string | null;
}

/** A plugin's work item tab's props: the address of the environment that holds the work item, and the work item. */
export interface WorkItemTabProps {
  readonly address: string;
  readonly workItem: WorkItemTabItem;
}

/** A tab in each work item, beside Agent, Changes and the rest: its label, its codicon's name, its pane, and which work items have it (every one without `shows`). */
export interface WorkItemTab {
  readonly label: string;
  readonly icon: string;
  readonly Tab: ComponentType<WorkItemTabProps>;
  shows?(workItem: WorkItemTabItem, address: string): boolean;
}

/** What a page module contributes; each is optional. */
export interface PluginPage {
  App?: ComponentType<AppProps>;
  /** The strip's gauges, with optional Server load line and picker note. */
  gauge?: { Strip: ComponentType; Line?: ComponentType<{ address: string }>; note?(address: string): VNode | undefined };
  /** A page in Server's navigation, after Server log: its entry's label, and the page for the environment Server's picker chose. */
  server?: { label: string; Page: ComponentType<{ address: string }> };
  /** A tab in each work item it applies to. */
  workItem?: WorkItemTab;
  /** What turns speech into words for the page's mics, where the operator chose this plugin for them; its manifest says `"dictation": true`. */
  dictation?: DictationProvider;
  /** Ends what `start` began, as the module stops. */
  stop?(): void;
}

interface Loaded {
  readonly hash: string;
  /** Which start of a module this is, new each time the plugin loads, so what a start's contribution did is told from the next one's. */
  readonly run: number;
  readonly events: Array<(environment: Environment, data: unknown) => void>;
  readonly hellos: Array<(environment: Environment, hello: PluginHello) => void>;
  readonly sheets: HTMLStyleElement[];
  page: PluginPage | null;
  error: string | null;
}

export interface PluginPagesDeps {
  environments: Pick<PageEnvironments, 'own' | 'all' | 'of'>;
  choices(): readonly EnvironmentChoice[];
  openServer(address: string): void;
  openWorkItem(address: string, workItemId: number): void;
  projects(): readonly string[];
  phone(): boolean;
  /** Imports a page module; the browser's `import()` by default. */
  importModule?(url: string): Promise<{ default?: unknown }>;
}

export function pluginPages(store: Store, deps: PluginPagesDeps) {
  // Counts each module that starts or fails, so the page draws what it contributes.
  const drawn = store.own<'pluginPages', number>('pluginPages', 0);
  const loaded = new Map<string, Loaded>();
  let runs = 0;
  // Each environment's latest `hello`, and each plugin's latest event from each environment since that `hello`'s key, which a module that starts
  // later, or again, gets first.
  const hellos = new Map<string, { environment: Environment; hello: PluginHello }>();
  const latest = new Map<string, Map<string, { environment: Environment; data: unknown }>>();
  // Every plugin's kept values, by `<plugin>:<name>`, in one slice, so a restarted module finds its own.
  const kept = store.own<'pluginSlices', ReadonlyMap<string, unknown>>('pluginSlices', new Map());
  const importModule = deps.importModule ?? ((url: string) => import(/* @vite-ignore */ url) as Promise<{ default?: unknown }>);

  const stateOf = (address: string, id: string): PluginState => {
    const client = deps.environments.of(address);
    const capabilities = client?.environment.own === true ? ['native-plugins'] : (client?.link.capabilities() ?? []);
    const slot = client?.link.plugins().find((one) => one.id === id);

    if (capabilities.length > 0 && !capabilities.includes('native-plugins')) return 'older';
    if (slot === undefined) return 'absent';
    if (slot.problem !== undefined) return 'problem';
    return slot.native?.off === true ? 'off' : 'on';
  };

  /** Records why plugin `id`'s module failed, which its places and its row show. */
  const fail = (id: string, one: Loaded, error: unknown): void => {
    if (one.error !== null) return;
    one.error = error instanceof PluginError ? error.message : failureText(error);
    drawn.set(drawn.get() + 1);
  };

  const stop = (id: string, one: Loaded): void => {
    try {
      one.page?.stop?.();
    } catch {
      // A module that fails to stop is gone all the same.
    }

    for (const sheet of one.sheets) sheet.remove();
    loaded.delete(id);
  };

  const hostOf = (id: string, one: Loaded): PluginHost => ({
    id,
    slice: <T,>(name: string, initial: T): PluginSlice<T> => {
      const key = `${id}:${name}`;
      const get = (): T => (kept.get().has(key) ? (kept.get().get(key) as T) : initial);

      return {
        get,
        set: (next) => {
          if (!Object.is(get(), next)) kept.set(new Map(kept.get()).set(key, next));
        },
        subscribe: (listener) => {
          let before = get();

          return kept.subscribe(() => {
            const now = get();

            if (!Object.is(now, before)) {
              const was = before;

              before = now;
              listener(now, was);
            }
          });
        },
      };
    },
    style: (css) => {
      const sheet = document.createElement('style');

      sheet.dataset['plugin'] = id;
      sheet.textContent = css;
      one.sheets.push(sheet);
      document.head.append(sheet);
    },
    choices: deps.choices,
    environments: () => deps.environments.all().flatMap(({ environment, link }) => (environment.own || link.connected() ? [environment] : [])),
    connected: (address) => deps.environments.of(address)?.link.connected() ?? false,
    state: (address) => stateOf(address, id),
    on: (handler) => void one.events.push(handler),
    hello: (handler) => void one.hellos.push(handler),
    call: async (route, input, address) => {
      const client = address === undefined ? deps.environments.own : deps.environments.of(address);

      if (client === null) throw new Error(t('common.notReached.error', { environment: address! }));

      const answer = await call(client.post, PLUGIN_CALL, { plugin: id, route, input });

      if ('failed' in answer) throw new Error(String(answer.failed.body['error'] ?? t('plugins.callFailed.error', { route })));
      return answer.value.value;
    },
    openServer: deps.openServer,
    openWorkItem: deps.openWorkItem,
    projects: deps.projects,
    phone: deps.phone,
  });

  const deliver = (id: string, one: Loaded, run: () => void): void => {
    try {
      run();
    } catch (error) {
      fail(id, one, error);
    }
  };

  const start = async (id: string, one: Loaded): Promise<void> => {
    try {
      const module = await importModule(pluginPagePath(id, one.hash));

      // The plugin went off, or another build replaced this one, while it imported.
      if (loaded.get(id) !== one) return;
      if (typeof module.default !== 'function') throw new Error(t('plugins.noStart.error', { module: `${id}.mjs` }));

      const page = (module.default as (host: PluginHost) => PluginPage)(hostOf(id, one)) ?? {};
      const server = page.server as unknown;

      if (server !== undefined && !(typeof server === 'object' && server !== null && typeof (server as { label?: unknown }).label === 'string' && typeof (server as { Page?: unknown }).Page === 'function')) {
        // The module started: it ends what it began before its failure leaves the page.
        try {
          page.stop?.();
        } catch {
          // A module that fails to stop is gone all the same.
        }

        throw new Error(t('plugins.badServerPage.error'));
      }

      if (!validWorkItemTab(page.workItem as unknown)) {
        try {
          page.stop?.();
        } catch {
          // A module that fails to stop is gone all the same.
        }

        throw new Error(t('plugins.badTab.error'));
      }

      one.page = page;
      for (const { environment, hello } of hellos.values()) for (const handler of one.hellos) deliver(id, one, () => handler(environment, hello));
      for (const { environment, data } of latest.get(id)?.values() ?? []) for (const handler of one.events) deliver(id, one, () => handler(environment, data));
      drawn.set(drawn.get() + 1);
    } catch (error) {
      if (loaded.get(id) !== one) return;
      // A start that threw leaves nothing of itself on the page.
      for (const sheet of one.sheets) sheet.remove();
      fail(id, one, error);
    }
  };

  /** Runs `run` for each module that started and has not failed. */
  const started = (run: (one: Loaded, id: string) => void, only: string | null = null): void => {
    for (const [id, one] of loaded) if ((only === null || id === only) && one.page !== null && one.error === null) run(one, id);
  };

  return {
    get: drawn.get,
    subscribe: drawn.subscribe,
    /** Imports and starts each plugin of the page's own environment with a page module, and stops each it no longer runs. */
    sync: (slots: readonly PluginSlots[] = deps.environments.own.link.plugins()): void => {
      const wanted = new Map(slots.flatMap((one) => (one.native?.hash != null && one.problem === undefined ? [[one.id, one.native.hash] as const] : [])));
      const startedNow: Array<[string, Loaded]> = [];
      const next = new Map<string, Loaded>();

      for (const [id, one] of loaded) {
        if (wanted.get(id) !== one.hash) stop(id, one);
      }

      for (const [id, hash] of wanted) {
        const existing = loaded.get(id);

        if (existing !== undefined) {
          next.set(id, existing);
        } else {
          const one: Loaded = { hash, run: (runs += 1), events: [], hellos: [], sheets: [], page: null, error: null };

          next.set(id, one);
          startedNow.push([id, one]);
        }
      }

      loaded.clear();
      for (const [id, one] of next) loaded.set(id, one);
      for (const [id, one] of startedNow) void start(id, one);

      drawn.set(drawn.get() + 1);
    },
    /** A plugin's page event from environment `environment`, for its module's `host.on`. */
    event: (environment: Environment, id: string, data: unknown): void => {
      latest.set(id, (latest.get(id) ?? new Map()).set(environment.address, { environment, data }));
      started((one) => one.events.forEach((handler) => deliver(id, one, () => handler(environment, data))), id);
    },
    /** An environment's `hello`, for every module's `host.hello`; a new key drops that environment's events from before it. */
    hello: (environment: Environment, hello: PluginHello): void => {
      if (hellos.get(environment.address)?.hello.key !== hello.key) for (const events of latest.values()) events.delete(environment.address);
      hellos.set(environment.address, { environment, hello });
      started((one, id) => one.hellos.forEach((handler) => deliver(id, one, () => handler(environment, hello))));
    },
    /** Plugin `id`'s page module once it started, or why it failed; null while it imports or for one it does not run. */
    page: (id: string): { page: PluginPage } | { error: string } | null => {
      const one = loaded.get(id);

      return one === undefined ? null : one.error !== null ? { error: one.error } : one.page === null ? null : { page: one.page };
    },
    /** Plugin `id`'s dictation provider; null while it does not run here, failed, or gives none. */
    dictation: (id: string): DictationProvider | null => {
      const one = loaded.get(id);

      return one === undefined || one.error !== null ? null : (one.page?.dictation ?? null);
    },
    /** Every started plugin's gauge, in the order the environment lists its plugins, or why one failed since. */
    gauges: (): Array<{ plugin: string; gauge: NonNullable<PluginPage['gauge']> } | { plugin: string; error: string }> =>
      [...loaded].flatMap(([plugin, one]) => (one.page?.gauge === undefined ? [] : [one.error !== null ? { plugin, error: one.error } : { plugin, gauge: one.page.gauge }])),
    /**
     * Every started plugin's work item tab, in the order the environment lists its plugins, with which start of its module gave it (`run`); one
     * that failed since keeps it with why.
     */
    workItemTabs: (): Array<{ plugin: string; run: number; tab: WorkItemTab; error: string | null }> =>
      [...loaded].flatMap(([plugin, one]) => (one.page?.workItem === undefined ? [] : [{ plugin, run: one.run, tab: one.page.workItem, error: one.error }])),
    /** Whether plugin `id`'s page module is importing or starting here: it runs here, and has neither started nor failed. */
    starting: (id: string): boolean => {
      const one = loaded.get(id);

      return one !== undefined && one.page === null && one.error === null;
    },
    /** Every started plugin's Server page, in the order the environment lists its plugins; one that failed since keeps its entry. */
    serverPages: (): Array<{ plugin: string; server: NonNullable<PluginPage['server']>; error: string | null }> =>
      [...loaded].flatMap(([plugin, one]) => (one.page?.server === undefined ? [] : [{ plugin, server: one.page.server, error: one.error }])),
    /** The first started plugin's gauge, in the order the environment lists its plugins, or why it failed since; null with none. */
    gauge: (): { plugin: string; gauge: NonNullable<PluginPage['gauge']> } | { plugin: string; error: string } | null => {
      const found = [...loaded].find(([, one]) => one.page?.gauge !== undefined);

      return found === undefined ? null : found[1].error !== null ? { plugin: found[0], error: found[1].error } : { plugin: found[0], gauge: found[1].page!.gauge! };
    },
    /** Records that a contribution of plugin `id` threw while it drew, which its row and its other places then show. */
    failed: (id: string, error: string): void => {
      const one = loaded.get(id);

      if (one !== undefined) fail(id, one, new PluginError(error));
    },
    /** Why each plugin's module failed here, by its ID, which Settings › Plugins adds to its problem. */
    failures: (): ReadonlyMap<string, string> => new Map([...loaded].flatMap(([id, one]) => (one.error === null ? [] : [[id, one.error] as const]))),
  };
}

export type PluginPages = ReturnType<typeof pluginPages>;

/** Whether a page module's `workItem` is absent or well formed: a label, an icon, a `Tab`, and `shows` a function where given. */
function validWorkItemTab(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== 'object' || value === null) return false;

  const tab = value as Record<string, unknown>;

  return typeof tab['label'] === 'string' && tab['label'] !== '' && typeof tab['icon'] === 'string' && tab['icon'] !== '' && typeof tab['Tab'] === 'function' && (tab['shows'] === undefined || typeof tab['shows'] === 'function'); // not UI text: types
}

/** Why a plugin's page code failed, as its places and its row show it. */
export const failureText = (error: unknown): string => t('plugins.failed.error', { why: error instanceof Error ? error.message : String(error) });

/** A failure already worded for the operator. */
class PluginError extends Error {}

/** Draws a contribution, or in its place what it threw while it drew, which `failed` records. */
export class PluginBoundary extends Component<{ fallback: (error: string) => ComponentChildren; failed?(error: string): void; children: ComponentChildren }, { error: string | null }> {
  override state = { error: null as string | null };

  override componentDidCatch(error: unknown): void {
    const message = failureText(error);

    this.setState({ error: message });
    this.props.failed?.(message);
  }

  override render(): ComponentChildren {
    return this.state.error === null ? this.props.children : this.props.fallback(this.state.error);
  }
}

/** The plugins' pages in Server's navigation, each drawn in a boundary, or why its plugin failed in its place. */
export function serverPageParts(pages: Pick<PluginPages, 'serverPages' | 'failed'>): PluginServerPage[] {
  return pages.serverPages().map(({ plugin, server: { label, Page }, error }) => ({
    page: `plugin:${plugin}`,
    label,
    draw: (address) =>
      error !== null ? <p class="error">{error}</p> : (
        <PluginBoundary key={plugin} fallback={(message) => <p class="error">{message}</p>} failed={(message) => pages.failed(plugin, message)}>
          <Page address={address} />
        </PluginBoundary>
      ),
  }));
}

/** What the page draws of the gauge in its three places, each in a boundary, so a gauge that throws shows why in its place. */
export interface GaugeParts {
  strip: ComponentChildren;
  line(address: string): ComponentChildren;
  note(address: string): VNode | undefined;
}

export function gaugeParts(found: NonNullable<ReturnType<PluginPages['gauge']>>, pages?: Pick<PluginPages, 'failed'>): GaugeParts {
  const mark = (error: string): ComponentChildren => <span class="codicon codicon-warning plugin-gauge-error" role="img" aria-label={error} data-tip={error}></span>;
  const line = (error: string): ComponentChildren => <p class="error">{error}</p>;

  if ('error' in found) {
    return { strip: mark(found.error), line: () => line(found.error), note: () => undefined };
  }

  const { Strip, Line, note } = found.gauge;
  const failed = (error: string): void => pages?.failed(found.plugin, error);

  return {
    strip: <PluginBoundary fallback={mark} failed={failed}><Strip /></PluginBoundary>,
    line: Line === undefined ? () => null : (address) => <PluginBoundary fallback={line} failed={failed}><Line address={address} /></PluginBoundary>,
    note: note === undefined
      ? () => undefined
      : (address) => {
          try {
            const drawn = note(address);

            return drawn === undefined ? undefined : <PluginBoundary fallback={() => null} failed={failed}>{drawn}</PluginBoundary>;
          } catch (error) {
            failed(failureText(error));
            return undefined;
          }
        },
  };
}
