import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import { DEVICE_ENABLE, DEVICE_NAME, DEVICE_REVOKE, DEVICES, deviceName, PAIR } from '@volant/shared/routes/deviceRoutes';
import type { Pairing } from '@volant/shared/routes/deviceRoutes';
import { HARNESS_STATUS } from '@volant/shared/routes/harnessRoutes';
import { THEME_IMPORT, THEME_REMOVE, THEME_SOURCES } from '@volant/shared/routes/themeRoutes';
import { detectionInputs } from '@volant/domain/harnesses/harness';
import { SET_UP_TAILSCALE } from '@volant/shared/routes/tailscaleRoutes';
import { clone, type Json, type JsonObject, PLUGIN_ENABLE, PLUGIN_INDEX, PLUGIN_INSPECT, PLUGIN_LINK, PLUGIN_RELEASE_INSPECT, PLUGIN_RELEASE_INSTALL, PLUGIN_RELOAD, PLUGIN_SECRET, PLUGIN_REPOSITORIES, PLUGIN_REPOSITORY_ADD, PLUGIN_REPOSITORY_REMOVE, PLUGIN_SOURCE, PLUGIN_UPDATES, type PluginInfo, PROJECT_MANAGER_SET, SETTINGS_CHECK, SETTINGS_PROJECT_REMOVE, SETTINGS_PROJECT_RENAME, SETTINGS_READ, SETTINGS_SAVE, SETTINGS_SHAPE, type SettingsSaved } from '@volant/shared/routes/settingsRoutes';
import type { VNode } from 'preact';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import type { Machine } from '../connection/machineIcon.js';
import { call, type Called } from '../connection/call.js';
import { mount } from '../shell/island.js';
import type { Layers } from '../shell/layers.js';
import { isPhone } from '../shell/layout.js';
import type { Store } from '../shell/store.js';
import { type Field, getAt, isObject, readField, setAt, withoutEmptyHarnesses } from './fields.js';
import { NO_BACKGROUND } from './pages/background.js';
import { isHarnessPage } from './pages/harnesses.js';
import { NO_REMOTE } from './pages/devices.js';
import { NO_LINKS, pairedWith } from './pages/links.js';
import type { PluginAddAction, PluginInstallAction, PluginRepositoryAddAction } from './pages/plugins.js';
import { hasPluginPage, installedOf, listings } from './pages/plugins.js';
import { THEME_SCHEME_FIELDS, type ThemeDialogAction, type ThemeImport } from './pages/theme.js';
import { LINK_CODE, LINK_FORGET_ENVIRONMENT, LINK_PAIR_AT, LINK_TAKE_MESSAGES, LINK_TAKE_WORK, LINKS } from '@volant/shared/routes/linkRoutes';
import type { LinkCode } from '@volant/shared/routes/linkRoutes';
import { applyPlaybookField, setPlaybook, withPlaybook, withPlaybookChoice } from './pages/playbooks.js';
import { managedHere, managerOf, offSources, type ProjectJoin, type ProjectRunner } from './pages/projects.js';
import type { ProjectLook } from '../list/listState.js';
import { SOURCE_SET } from '@volant/shared/routes/listHeaderRoutes';
import type { EnvironmentInfo } from '@volant/shared/routes/settingsRoutes';
import { UPDATE_CHECK } from '@volant/shared/routes/updateRoutes';
import { environmentName } from '../connection/environment.js';
import { copyProject } from './pages/projectCopy.js';
import { COMMON_SOURCE_KEYS, sourceKind } from './pages/sources.js';
import { createEntry, EditorState, generalPage, nav, pageForProject, typeNewName } from './settingsModel.js';
import { type NamePart, named, navEntry, navPathTo, pageOf, type PageButton, pageSections } from './settingsPage.js';
import { type Handlers, navOpen, renderSettings, renderSettingsAsk, renderSettingsMainBody, renderSettingsMainHead, renderSettingsSideHead, renderSettingsSideNav, type View } from './settingsView.js';


/** Whether a page shows the harnesses' status: Models and harnesses, and the pages whose Model and harness selectors list their models. */
const readsHarnesses = (page: string): boolean => isHarnessPage(page) || page === 'triage' || page === 'new-playbook' || page.startsWith('playbook:');

export type Answer = { status: number; body: Record<string, unknown> };

export interface SettingsSliceState {
  readonly open: boolean;
  readonly drill: 'nav' | 'page';
  readonly depth: number;
  readonly rev: number;
}

export interface SettingsDeps {
  /** Posts a page command with the page key, as the page's other commands do, giving up after `timeout` when given. */
  post(name: string, body: Record<string, unknown>, options?: { timeout: number }): Promise<Answer>;
  /** Called once Settings opens, so the page can close the drawer or Server. */
  opened?(): void;
  /** Called once Settings closes without a pending navigation, so the page can take the focus back. */
  closed?(): void;
  /** Focuses the element `find` gives once the page has drawn a change (pane mode). */
  focusAfterDraw?(find: () => HTMLElement | null): void;
  /** Root element for Settings DOM queries and keyboard shortcuts in pane mode; defaults to `host`. */
  root?: HTMLElement;
  /** Whether the page is this computer's (shows Devices and Advanced when true); defaults to true. */
  local?(): boolean;
  /** Each color scheme's background image: its version, null with none, and its upload and removal, each giving why it failed, or null. */
  background?: {
    image(scheme: BackgroundScheme): string | null;
    set(scheme: BackgroundScheme, file: File): Promise<string | null>;
    remove(scheme: BackgroundScheme): Promise<string | null>;
  };
  /** Copies a bundled theme into the themes folder, which gives why it was not copied, or null; Settings then reads the list again. */
  copyTheme?(id: string): Promise<string | null>;
  /**
   * The page's own environment as This environment's pages show it, its server's build, and keeping the icon chosen for it, which gives why it
   * was not kept, or null; left out, its row is not drawn.
   */
  machine?: { get(): Machine; build(): string | null; setIcon(icon: EnvironmentIcon): Promise<string | null> };
  /** Asks whether to update this environment to a version, as the bell does; `done` runs once it is installed. */
  update?(version: string, done: () => void): void;
  /** Opens Connect your process. */
  connectProcess?(): void;
  /** Opens Build a plugin…. */
  buildPlugin?(): void;
  /** The projects other environments the page reaches run, which New project offers to join; none when left out. */
  catalog?(): readonly ProjectJoin[];
  /** The other environments the page reaches that run a project, among which its managing one is chosen; none when left out. */
  runners?(project: string): readonly ProjectRunner[];
  /** Posts a page command to another environment the page reaches, by its address; null once it is not added. */
  peer?(address: string): SettingsDeps['post'] | null;
  /** The projects the list shows, in the selector's order, among which Settings' project picker chooses; none when left out. */
  shownProjects?(): readonly string[];
  /** A project the list shows, as its tile draws it. */
  listedProject?(key: string): ProjectLook;
  /** Why each plugin's page module failed on this page, by its ID, which its row shows as its problem where the server names none. */
  pluginFailures?(): ReadonlyMap<string, string>;
  /** The name of the page's own environment while the page reaches two or more, which Settings' title names; null with one. */
  environmentLabel?(): string | null;
  /** Ends the window listeners with the page. */
  signal: AbortSignal;
}

/** The draft is checked this long after the last edit. */
export const CHECK_DELAY_MS = 250;

export interface Settings {
  /** Opens Settings and reads settings.json, showing `page` once read when given. */
  open(page?: string): void;
  /** Closes Settings, asking first over unsaved changes; runs `afterClose` once closed when given. True if closed immediately. */
  requestClose(afterClose?: () => void): boolean;
  isOpen(): boolean;
  /** Whether Settings has unsaved changes or a save in flight. */
  dirty(): boolean;
  /** On a phone, whether Settings shows the navigation list or a drilled-in page. */
  drill(): 'nav' | 'page';
  /** Whether phone Back can drill up inside Settings before closing it. */
  canBack(): boolean;
  /** Drills up one level inside Settings on a phone. */
  back(): void;
  /** Subscribes to Settings open/drill/revision changes (pane mode). */
  subscribe(listener: (next: SettingsSliceState, before: SettingsSliceState) => void): () => void;
  /** The editor's state, for tests; null before the first read answers. */
  state(): EditorState | null;
  /** Reads settings.json again, as when the page comes back into view. */
  reload(): Promise<void>;
  /** A device paired, by its ID: Devices lists it, and once its pairing dialog was open, closes it and moves to the device's name field. */
  paired(id: string): void;
  /** The environments' lists changed: a project's General page shows the managing environment each names now. */
  listed(): void;
  /** Another environment paired by this one's link code: Devices lists it, and Pair an environment…'s panel, whose code is used up, closes. */
  environmentPaired(): void;
  /** Sidebar header for pane mode. */
  SideHead(): VNode;
  /** Sidebar navigation for pane mode. */
  SideNav(): VNode;
  /** Main pane header for pane mode. */
  MainHead(): VNode;
  /** Main pane content and Save/Discard bar for pane mode. */
  MainBody(): VNode;
}

const CLOSED_SLICE: SettingsSliceState = { open: false, drill: 'nav', depth: 0, rev: 0 };

/**
 * Settings drawn into `host` (standalone) or into the page's panes (when `store` is given, with confirmation modals in `host`).
 * `layers` syncs inert state when a modal dialog opens or closes.
 */
export function settings(host: HTMLElement, deps: SettingsDeps, layers?: Pick<Layers, 'sync'>, store?: Store): Settings {
  const paneMode = store !== undefined;
  const isLocal = (): boolean => deps.local?.() ?? true;
  const slice = store?.own<'settings', SettingsSliceState>('settings', CLOSED_SLICE);
  const queryRoot = deps.root ?? host;
  let rev = 0;
  const view: View = { open: false, drill: 'nav', navPath: [], expanded: new Set(), collapsed: new Set(), error: null, opened: new Set(), erred: new Set(), typing: new Map(), ask: null, remote: NO_REMOTE(), links: NO_LINKS(), background: NO_BACKGROUND(), themeError: { light: null, dark: null }, themeDialog: null, pluginAdd: null, pluginInstall: null, pluginRepositoryAdd: null, machine: deps.machine === undefined ? null : () => deps.machine!.get(), machineError: null, checkingUpdate: false, build: () => deps.machine?.build() ?? null };
  let state: EditorState | null = null;
  let loads = 0;
  let seq = 0;
  let edits = 0;
  let checkedEdits = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<boolean> | null = null;
  // Whether the server's settings-reloaded event came while a save ran.
  let reloadDue = false;
  // Whether Devices listed the devices since Settings opened, and each devices request, so an answer a close overtook is dropped.
  let devicesAsked = false;
  let remoteSeq = 0;
  // The page the pairings were last listed for, so each visit to a page that shows them lists them again, as the other side's Forget changes
  // them; and each links request, so an answer a close or a newer request overtook is dropped.
  let linksAsked: string | null = null;
  let linksSeq = 0;
  // Each copy of a project's settings, so one that Discard, a close or a newer copy overtook is dropped.
  let copySeq = 0;
  // Whether Models and harnesses read the harnesses' status since Settings opened, and each read, so only the latest answer shows.
  let harnessesAsked = false;
  let harnessSeq = 0;
  // The Refresh in flight, which a background read waits for rather than replacing its answer.
  let harnessRefresh: Promise<void> | null = null;
  // The page Settings shows once its first read answers, as Pair a device… in More actions asks for Devices.
  let startPage: string | null = null;
  // Navigation to run once Settings closes (after clean close, Discard, or Save from the unsaved-changes dialog).
  let pendingAfterClose: (() => void) | null = null;

  /** Moves focus to the element `find` returns: after the next page draw in pane mode, or synchronously in standalone mode. */
  const focusLater = (find: () => HTMLElement | null): void => {
    if (paneMode && deps.focusAfterDraw !== undefined) {
      deps.focusAfterDraw(find);
    } else {
      find()?.focus();
    }
  };

  /**
   * Devices' paired devices: lists them, with `pair` a new pairing link first, or after `act`, a device command whose refusal shows, else
   * `failed`; through the page's device commands, which the server refuses from a paired device.
   */
  const devices = async (action: { pair?: true; act?: () => Promise<Called<unknown>>; failed?: string; paired?: string } = {}): Promise<void> => {
    const remote = view.remote;

    if (remote.busy && action.pair === undefined && action.act === undefined && action.paired === undefined) {
      return;
    }

    const mine = ++remoteSeq;

    remote.busy = true;
    remote.error = null;
    draw();

    const [first, listed] = await (async () => {
      if (action.act !== undefined) {
        const answer = await action.act();

        return [answer, await call(deps.post, DEVICES, {})] as const;
      }

      return Promise.all([action.pair === true ? call(deps.post, PAIR, {}) : null, call(deps.post, DEVICES, {})]);
    })();

    if (mine !== remoteSeq) {
      return;
    }

    remote.busy = false;
    remote.devices = 'value' in listed ? listed.value.devices : (remote.devices ?? []);
    remote.error = 'value' in listed ? null : String(listed.failed.body['error'] ?? 'Volant Code did not list the devices.');

    if (first !== null && 'failed' in first) {
      remote.error = String(first.failed.body['error'] ?? (action.pair === true ? 'Volant Code did not give a code.' : (action.failed ?? 'Volant Code did not change the device.')));
    }

    if (action.pair === true) {
      remote.pairing = first !== null && 'value' in first && typeof first.value === 'object' && first.value !== null && 'url' in first.value ? (first.value as Pairing) : null;
    }

    // The device just paired: its row stands out, and its name field takes the focus, which scrolls it into view.
    remote.highlight = action.paired !== undefined && remote.devices.some((one) => one.id === action.paired) ? action.paired : null;
    remote.naming = remote.highlight === null ? remote.naming : { id: remote.highlight, text: '' };
    draw();

    if (remote.highlight !== null) {
      const id = remote.highlight;

      focusLater(() => document.querySelector<HTMLInputElement>(`[data-key="device-${id}"] .device-name-input`));
    }
  };

  /** Set up Tailscale: the server serves the page and writes settings.json, so unsaved changes are saved first and the file is read again. */
  const setUpTailscale = async (): Promise<void> => {
    const current = state;

    if (current === null) return;
    if (current.dirty && !(await save())) {
      view.remote.error = NOT_SAVED;
      draw();
      return;
    }

    let done = false;

    await devices({
      act: async () => {
        const answer = await call(deps.post, SET_UP_TAILSCALE, {});

        done = 'value' in answer;
        return answer;
      },
      failed: 'Volant Code did not set up Tailscale.',
    });

    if (done && state === current) await load();
  };

  /**
   * The environments paired with this one: lists them, after `act` when given, a link command whose answer is a link code or the pairings, or
   * at once when `paired` says another environment paired. One listed that was not before stands out.
   */
  const links = async (act?: () => Promise<Called<unknown>>, code = false, paired = false): Promise<void> => {
    const shown = view.links;

    if (shown.busy && act === undefined && !paired) {
      return;
    }

    const before = shown.view?.paired.map((one) => one.environment) ?? null;

    const mine = ++linksSeq;

    shown.busy = true;
    shown.error = null;
    draw();

    const acted = act === undefined ? null : await act();
    const listed = await call(deps.post, LINKS, {});

    if (mine !== linksSeq) {
      return;
    }

    shown.busy = false;
    shown.view = 'value' in listed ? listed.value : shown.view;
    shown.highlight = before === null ? null : (shown.view?.paired.find((one) => !before.includes(one.environment))?.environment ?? null);
    shown.error = 'value' in listed ? null : String(listed.failed.body['error'] ?? 'Volant Code did not list the paired environments.');

    if (code && shown.panel !== null && acted !== null) {
      // A refused code, as while remote access is off, shows in the code's half; the other half still pairs.
      shown.panel = 'failed' in acted ? { ...shown.panel, code: null, codeError: String(acted.failed.body['error'] ?? 'No code was given.') } : { ...shown.panel, code: acted.value as LinkCode, codeError: null };
    } else if (acted !== null && 'failed' in acted) {
      shown.error = String(acted.failed.body['error'] ?? 'That did not work.');
    }

    draw();
  };

  /** A paired environment's switch: shows the press while it waits, and on a failure what the server had, also when the list cannot be read again. */
  const takes = (environment: string, change: { takesMessages: boolean } | { takesWork: boolean }, send: () => Promise<Called<unknown>>) => async (): Promise<Called<unknown>> => {
    const before = view.links.view;

    view.links.view = before === null ? null : { ...before, paired: before.paired.map((one) => (one.environment === environment ? { ...one, ...change } : one)) };
    draw();
    const answer = await send();

    if ('failed' in answer) view.links.view = before;
    return answer;
  };

  /**
   * Reads each harness's status, detecting again as `refresh` asks: `stale` for a result over ten minutes old or one a settings reload
   * dropped, which it waits for; `all` for Refresh, of every harness or `harness` alone. Only the latest read's answer shows.
   */
  const harnessStatus = async (refresh: 'stale' | 'all', harness?: string): Promise<void> => {
    const current = state;

    if (current === null) return;

    if (refresh === 'stale' && harnessRefresh !== null) {
      // Refresh's answer is newer than a stale read's could be; a save's change still waiting after it is read again then.
      await harnessRefresh;

      if (state !== current || current.harnessStatus.awaiting.size === 0) return;
    }

    if (refresh === 'all') {
      const run = harnessRead(current, refresh, harness).finally(() => {
        if (harnessRefresh === run) harnessRefresh = null;
      });

      harnessRefresh = run;
      return run;
    }

    return harnessRead(current, refresh, harness);
  };

  const harnessRead = async (current: EditorState, refresh: 'stale' | 'all', harness?: string): Promise<void> => {
    const mine = ++harnessSeq;
    const shown = current.harnessStatus;

    shown.busy = true;
    draw();

    const answer = await call(deps.post, HARNESS_STATUS, { refresh, ...(harness === undefined ? {} : { harness }) });

    if (state !== current || mine !== harnessSeq) return;

    shown.busy = false;

    if ('failed' in answer) {
      shown.error = String(answer.failed.body['error'] ?? 'Volant Code did not say how the harnesses are.');
    } else {
      shown.error = null;
      shown.states = answer.value.harnesses;

      // A harness a save changed shows Checking until a result newer than the one it had then, or until it is checked again by hand.
      for (const [id, before] of [...shown.awaiting]) {
        const now = shown.states.find((one) => one.id === id)?.checkedAt ?? null;

        // A Refresh sent after the save detects with the saved settings: the server runs again when they change during its run.
        if ((now !== null && now !== before.checkedAt) || (refresh === 'all' && mine > before.seq && (harness === undefined || harness === id))) {
          shown.awaiting.delete(id);
        }
      }
    }

    draw();
  };

  /** Sets or removes a scheme's background image, then shows the outcome. */
  const changeBackground = async (scheme: BackgroundScheme, change: () => Promise<string | null>): Promise<void> => {
    const shown = view.background[scheme];

    if (shown.busy) {
      return;
    }

    shown.busy = true;
    shown.error = null;
    draw();
    shown.error = await change();
    shown.busy = false;
    draw();
  };

  /** Each scheme's image as the page's settings name it. */
  const readImages = (): void => {
    for (const scheme of BACKGROUND_SCHEMES) {
      view.background[scheme].image = deps.background?.image(scheme) ?? null;
    }
  };

  const draw = (): void => {
    readImages();

    if (!view.open) {
      mount(host, null);
      slice?.set({ open: false, drill: view.drill, depth: view.navPath.length, rev: ++rev });
      layers?.sync();
      return;
    }

    // Devices lists the paired devices when it first shows.
    if (isLocal() && state?.page === 'devices' && !devicesAsked) {
      devicesAsked = true;
      void devices();
    }

    // Models and harnesses, and the pages with a Model and harness selector, read the harnesses' status when one first shows.
    if (state !== null && readsHarnesses(state.page) && !harnessesAsked) {
      harnessesAsked = true;
      void harnessStatus('stale');
    }

    // Devices, New project and a project's page list the pairings each time one shows.
    if (isLocal() && state !== null && (state.page === 'devices' || state.page === 'new-project' || state.page.startsWith('project:')) && linksAsked !== state.page) {
      linksAsked = state.page;
      void links();
    }

    if (paneMode) {
      mount(host, renderSettingsAsk(view, handlers));
      slice?.set({ open: true, drill: view.drill, depth: view.navPath.length, rev: ++rev });
    } else {
      mount(host, renderSettings(state, view, handlers));

      // While a question is open, the editor behind it takes no focus or clicks.
      for (const part of host.querySelectorAll('.settings > .settings-head, .settings > .settings-body, .settings > .settings-bar')) {
        part.toggleAttribute('inert', view.ask !== null || view.remote.pairing !== null || view.themeDialog !== null || view.pluginAdd !== null || view.pluginInstall !== null || view.pluginRepositoryAdd !== null);
      }
    }

    layers?.sync();
  };

  /** Draws a page anew: the fields show the values read, not what was typed into the page before. */
  const redraw = (): void => {
    view.typing.clear();
    draw();
  };

  const cancelCheck = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  /** Checks the whole draft, or the file when there is none; an answer to an older check is dropped. */
  const check = async (): Promise<void> => {
    const current = state;

    if (current === null) {
      return;
    }

    const covered = edits;
    const value = current.value;
    // Counted first, so a check still on its way for the file before drops its answer here too.
    const mine = ++seq;

    if (value === null) {
      current.issues = [];
      checkedEdits = covered;
      return;
    }

    const answer = await call(deps.post, SETTINGS_CHECK, { settings: clone(value), shape: SETTINGS_SHAPE });

    if (mine !== seq || state !== current || 'failed' in answer) {
      return;
    }

    current.issues = answer.value.issues;
    checkedEdits = covered;
    draw();
  };

  const checkSoon = (): void => {
    cancelCheck();
    timer = setTimeout(() => {
      timer = null;
      void check();
    }, CHECK_DELAY_MS);
  };

  /**
   * After a save: each harness whose settings that detection reads changed (`detectionInputs`) is detected again once the server reads the
   * file, so it shows Checking from now until a newer result comes.
   */
  const awaitDetection = (current: EditorState, sent: JsonObject): void => {
    // Each declared field's value with its default applied, as the server compares them, so writing or removing a default changes nothing.
    const inputs = (id: string, value: Json | undefined): string =>
      detectionInputs(
        Object.fromEntries(
          (current.config.harnessSettings[id]?.fields ?? []).map((field) => {
            const set = isObject(value) ? value[field.key] : undefined;

            return [field.key, set === undefined || set === null ? (field.default ?? null) : set];
          }),
        ),
      );

    for (const id of current.config.harnesses) {
      if (inputs(id, getAt(current.config.settings.value, `harnesses.${id}`)) !== inputs(id, getAt(sent, `harnesses.${id}`))) {
        current.harnessStatus.awaiting.set(id, { checkedAt: current.harnessStatus.states?.find((one) => one.id === id)?.checkedAt ?? null, seq: harnessSeq });
      }
    }
  };

  /** Reads settings.json, as when Settings opens, Discard is pressed, or the page comes back into view. */
  const load = async (): Promise<void> => {
    const mine = ++loads;
    const answer = await call(deps.post, SETTINGS_READ, { shape: SETTINGS_SHAPE });

    // A later read already answered.
    if (mine !== loads) {
      return;
    }

    if ('failed' in answer) {
      view.error = String(answer.failed.body['error'] ?? 'The server did not answer.');
      draw();
      return;
    }

    view.error = null;

    const config = { ...answer.value, plugins: withFailures(answer.value.plugins ?? []) };
    const shown = state?.signature();

    if (state === null) {
      state = new EditorState(config, isLocal());
      state.catalog = () => deps.catalog?.() ?? [];
      state.runners = (project) => deps.runners?.(project) ?? [];
      state.shownProjects = () => deps.shownProjects?.() ?? [];
      state.listedProject = (key) => deps.listedProject?.(key) ?? null;
      state.environmentLabel = () => deps.environmentLabel?.() ?? null;
      // Settings opens on the project's General page.
      state.page = generalPage(state);
    } else {
      const before = state.config.plugins ?? [];

      state.refresh(config);
      // A plugin Add plugin folder… put in the draft is not in the server's list until a save.
      takePlugins(state, state.config.plugins ?? [], before);
    }

    // A read after a settings reload, the page's own save's or the server's, finds any harness the reload made Checking; `stale` waits for it.
    if (readsHarnesses(state.page)) {
      harnessesAsked = true;
      void harnessStatus('stale');
    } else {
      // Read again when the page next shows, since the reload may have changed a harness's settings.
      harnessesAsked = false;
    }

    if (startPage !== null) {
      const page = startPage;

      startPage = null;
      navigate(page);
      await check();
      return;
    }

    // A read after the page's own save changes nothing on the page; drawing it anew would drop what is being typed.
    if (shown !== state.signature()) {
      // The last check was of what the page showed before; this read's check replaces it, or leaves none when it fails.
      state.issues = [];
      redraw();
    } else {
      draw();
    }

    await check();
  };

  /** After a change to the draft: drops the bar's errors, draws the page, and checks the draft once the operator pauses. */
  const edited = (): void => {
    state!.barErrors = [];
    edits++;
    draw();
    checkSoon();
  };

  /** A checkbox in a namespace page's table, for one of its playbooks. */
  const editCell = (name: string, path: string, checked: boolean): void => {
    if (setPlaybook(state, name, (playbook) => applyPlaybookField(playbook, path, '', checked))) {
      edited();
    }
  };

  /** The settings' `repos` list as `rows`; a list emptied of entries the file never had leaves the key out, so it is no change. */
  const withRepos = (value: JsonObject, rows: Json[]): JsonObject =>
    setAt(value, 'repos', rows.length === 0 && getAt(state!.config.settings.value, 'repos') === undefined ? undefined : rows);

  /** The repos list of the settings being edited, each entry an object. */
  const repoEntries = (value: JsonObject): JsonObject[] => {
    const repos = value['repos'];

    return Array.isArray(repos) ? repos.map((entry) => (isObject(entry) ? clone(entry) : {})) : [];
  };

  /** A `repos` entry's name, folder or base as typed; an empty base is left out, for the remote's default branch. */
  const editRepo = (index: number, key: 'name' | 'folder' | 'base', text: string): void => {
    const value = state?.value ?? null;

    if (state === null || value === null) {
      return;
    }

    const rows = repoEntries(value);

    const { [key]: _was, ...rest } = rows[index] ?? {};

    rows[index] = key === 'base' && text === '' ? rest : { ...rest, [key]: text };
    state.typed(`repos[${index}].${key}`);
    state.setDraft(withRepos(value, rows));
    edited();
  };

  /** Keeps what was typed into a playbook field; a new kind clears every field but description and prompt, so the fields show their values anew. */
  const typedPlaybook = (field: Field, input: string): void => {
    if (field.path === 'kind') {
      view.typing.clear();
    } else {
      view.typing.set(field.path, input);
    }
  };

  /** A field's new input on the current page: its text, or a checkbox's checked state. */
  /** Closes the theme dialog, the focus going to a scheme's theme select, or with none to Import VS Code theme…. */
  const closeThemeDialog = (scheme: BackgroundScheme | null): void => {
    view.themeDialog = null;
    draw();
    focusLater(() => queryRoot.querySelector<HTMLElement>(scheme === null ? '[data-action="theme-import"]' : `#settings-theme-${scheme}`));
  };

  /** Import VS Code theme… and Remove…: each control's step, the import and removal answering into the dialog that asked. */
  const themeDialog = async (action: ThemeDialogAction): Promise<void> => {
    const dialog = view.themeDialog;

    if (dialog === null) return;
    if (action.kind === 'close') {
      if (!dialog.busy) closeThemeDialog(dialog.kind === 'remove' ? dialog.scheme : null);
      return;
    }

    if (dialog.kind === 'remove') {
      if (action.kind !== 'remove' || dialog.busy) return;
      dialog.busy = true;
      draw();
      const answer = await call(deps.post, THEME_REMOVE, { id: dialog.id });

      if (view.themeDialog !== dialog) return;
      dialog.busy = false;
      if ('failed' in answer) {
        dialog.error = String(answer.failed.body['error'] ?? `${dialog.label} was not removed.`);
        draw();
        return;
      }

      // A bundled theme of its ID shows in its place; else the scheme goes back to 2026, as Save keeps.
      if (!answer.value.bundled) edit(THEME_SCHEME_FIELDS[dialog.scheme], '');
      closeThemeDialog(dialog.scheme);
      return;
    }

    if (action.kind === 'use' && dialog.result !== null) {
      const scheme = dialog.result.theme.scheme ?? 'dark';

      edit(THEME_SCHEME_FIELDS[scheme], dialog.result.theme.id);
      closeThemeDialog(scheme);
      return;
    }

    if (action.kind === 'import') {
      const path = dialog.tab === 'vscode' ? dialog.picked : dialog.path.trim();

      if (dialog.busy || dialog.result !== null || path === null || path === '') return;
      dialog.busy = true;
      dialog.error = null;
      draw();
      const answer = await call(deps.post, THEME_IMPORT, { path, replace: dialog.replace });

      if (view.themeDialog !== dialog) return;
      dialog.busy = false;
      if ('value' in answer) dialog.result = answer.value;
      else if (answer.failed.status === 409) {
        dialog.replace = true;
        dialog.error = `${String(answer.failed.body['error'] ?? 'A theme of its name is in the themes folder.')} Replace it?`;
      } else dialog.error = String(answer.failed.body['error'] ?? 'The theme was not imported.');
      draw();
      return;
    }

    // The source stays as sent while an import runs, so Replace replaces the theme it named; another one asks again.
    if (dialog.busy) return;
    if (action.kind === 'tab') dialog.tab = action.tab;
    else if (action.kind === 'search') dialog.search = action.text;
    else if (action.kind === 'pick') dialog.picked = action.path;
    else if (action.kind === 'path') dialog.path = action.text;
    if (action.kind !== 'search') {
      dialog.replace = false;
      dialog.error = null;
    }

    draw();
  };

  /** The plugins the server answered, keeping each of `before` it does not list, such as one Add plugin folder… put in the draft, as Add read it. */
  const withFailures = (plugins: readonly PluginInfo[]): PluginInfo[] => {
    const failures = deps.pluginFailures?.() ?? new Map<string, string>();

    return plugins.map((one) => (one.problem === null && failures.has(one.id) ? { ...one, problem: failures.get(one.id)! } : one));
  };
  const takePlugins = (current: EditorState, taken: readonly PluginInfo[], before = current.config.plugins ?? []): void => {
    const plugins = withFailures(taken);

    // Only this computer's page puts plugins in the draft; a paired device lists what the server answered.
    current.config = { ...current.config, plugins: [...plugins, ...before.filter((one) => current.local && !plugins.some((loaded) => loaded.id === one.id))] };
    // A plugin page whose plugin lost its fields, or went, gives way to Settings › Plugins.
    const shown = named(current.page, 'plugin:');

    if (shown !== null && !hasPluginPage(current, shown)) current.page = 'plugins';
  };

  /**
   * Add plugin folder…: the folder typed, the server's look at it, which reads its manifest and imports nothing, then Add, which makes the link a folder
   * outside the home folder needs and puts the plugin in the draft; the save loads it.
   */
  const pluginAdd = async (action: PluginAddAction): Promise<void> => {
    const dialog = view.pluginAdd;

    if (dialog === null || dialog.busy) return;
    if (action.kind === 'close') {
      view.pluginAdd = null;
      draw();
      focusLater(() => queryRoot.querySelector<HTMLElement>('[data-command="add-plugin"]'));
      return;
    }

    dialog.error = null;
    if (action.kind === 'folder') dialog.folder = action.text;
    if (action.kind === 'back') dialog.found = null;
    if (action.kind === 'folder' || action.kind === 'back' || (action.kind === 'next' && dialog.folder.trim() === '')) {
      draw();
      return;
    }

    dialog.busy = true;
    draw();

    if (action.kind === 'next') {
      const answer = await call(deps.post, PLUGIN_INSPECT, { folder: dialog.folder.trim() });
      const named = getAt(state?.value ?? undefined, 'plugins');
      const saved = getAt(state?.config.settings.value, 'plugins');

      if (view.pluginAdd !== dialog) return;
      dialog.busy = false;
      if ('failed' in answer) dialog.error = String(answer.failed.body['error'] ?? 'Volant Code did not read the folder.');
      else if (isObject(named) && Object.hasOwn(named, answer.value.plugin.id)) dialog.error = `settings.json already names the plugin ${answer.value.plugin.id}.`;
      // Its saved folder could be loaded from the new one before Save.
      else if (isObject(saved) && Object.hasOwn(saved, answer.value.plugin.id)) dialog.error = `settings.json still names the plugin ${answer.value.plugin.id}; save its removal first.`;
      else dialog.found = answer.value;
      draw();
      return;
    }

    const found = dialog.found!;
    const linked = found.link ? await call(deps.post, PLUGIN_LINK, { folder: dialog.folder.trim(), id: found.plugin.id }) : { value: { path: found.path } };
    const value = state?.value ?? null;

    if (view.pluginAdd !== dialog) return;
    dialog.busy = false;
    if ('failed' in linked || value === null) {
      dialog.error = 'failed' in linked ? String(linked.failed.body['error'] ?? 'The link was not made.') : 'settings.json holds no object to add the plugin to.';
      draw();
      return;
    }

    view.pluginAdd = null;
    takePlugins(state!, [found.plugin]);
    state!.pluginBrowse = { tab: 'installed', search: '' };
    change(setAt(value, `plugins.${found.plugin.id}`, { path: linked.value.path }), 'plugins');
    // Its page, once the draft names it, where it has fields.
    if (hasPluginPage(state!, found.plugin.id)) navigate(`plugin:${found.plugin.id}`);
  };

  /**
   * Install from GitHub… and Reinstall…: the server's look at the release, which stages it and runs nothing, then Install and turn on, which
   * saves unsaved changes first, as the confirm says, and answers what happened; settings.json, which now pins the release, is read again.
   */
  const pluginInstall = async (action: PluginInstallAction): Promise<void> => {
    const dialog = view.pluginInstall;
    const current = state;

    if (dialog === null || dialog.busy || current === null) return;
    if (action.kind === 'close') {
      view.pluginInstall = null;
      draw();
      // A card's action takes the focus back, or its ⋯ menu where the action was a row of it.
      const card = dialog.plugin === undefined ? null : queryRoot.querySelector<HTMLElement>(`.plugin-card[data-plugin="${dialog.plugin}"]`);

      focusLater(() => (card ?? queryRoot).querySelector<HTMLElement>(`[data-command="${dialog.opener}"]`) ?? card?.querySelector<HTMLElement>('[data-action="plugin-card-more"]') ?? null);
      return;
    }

    // An install's Back returns to the card, page or button it came from: only Set release pin… takes a typed repository.
    if (action.kind === 'back' && dialog.mode === 'install') {
      void pluginInstall({ kind: 'close' });
      return;
    }

    dialog.error = null;
    if (action.kind === 'repository') dialog.repository = action.text;
    if (action.kind === 'tag') dialog.tag = action.text.trim() === '' ? null : action.text.trim();
    if (action.kind === 'everywhere') dialog.everywhere = action.on;
    if (action.kind === 'back') dialog.found = null;
    if (action.kind === 'repository' || action.kind === 'tag' || action.kind === 'everywhere' || action.kind === 'back' || (action.kind === 'next' && dialog.repository.trim() === '')) {
      draw();
      return;
    }

    dialog.busy = true;
    draw();

    if (action.kind === 'next') {
      // Each confirm asks again whether to install on the other environments.
      dialog.everywhere = false;
      const answer = await call(deps.post, PLUGIN_RELEASE_INSPECT, { repository: dialog.repository.trim(), ...(dialog.tag === null ? {} : { tag: dialog.tag }) });

      if (view.pluginInstall !== dialog) return;
      dialog.busy = false;
      dialog.outcome = null;
      dialog.saves = current.dirty;
      if ('failed' in answer) dialog.error = String(answer.failed.body['error'] ?? 'Volant Code did not read the release.');
      else dialog.found = answer.value;
      draw();
      return;
    }

    // Unsaved changes are saved first, as the confirm says, since the server writes the pin into the file.
    if (current.dirty && !(await save())) {
      if (view.pluginInstall === dialog) {
        dialog.busy = false;
        dialog.error = NOT_SAVED;
        draw();
      }

      return;
    }

    if (view.pluginInstall !== dialog) return;

    const answer = await call(deps.post, PLUGIN_RELEASE_INSTALL, { token: dialog.found!.token, ...(dialog.mode === 'pin' ? { pinOnly: true } : {}), ...(dialog.everywhere ? { everywhere: true } : {}) });

    if (view.pluginInstall !== dialog) return;
    dialog.busy = false;
    if ('failed' in answer) {
      dialog.error = String(answer.failed.body['error'] ?? 'The server did not answer.');
      // The staged release is gone, as when another inspection replaced it: the listing reads it again for the next Install….
      if (dialog.opener === 'install-listing') listingOpened(true);
      draw();
      return;
    }

    dialog.outcome = answer.value;
    // An update installed is no longer offered.
    if (answer.value.done && dialog.mode === 'install') current.pluginUpdates.delete(dialog.found!.plugin.id);
    const installed = answer.value.done && named(current.page, 'listing:') !== null ? dialog.found!.plugin.id : null;

    dialog.found = null;
    await load();
    // Installed from its listing, it opens its page where it has fields, else its card on Installed.
    if (installed !== null && state === current) {
      current.pluginBrowse = { tab: 'installed', search: '' };
      navigate(hasPluginPage(current, installed) ? `plugin:${installed}` : 'plugins');
    }
  };

  /** The plugin index as Settings › Plugins opens on this computer's page; Browse shows why it was not read. */
  const pluginIndex = async (): Promise<void> => {
    const current = state;
    const answer = await call(deps.post, PLUGIN_INDEX, {});

    if (state !== current || current === null) return;
    current.pluginIndex = 'failed' in answer ? null : answer.value.plugins;
    current.pluginIndexError = 'failed' in answer ? String(answer.failed.body['error'] ?? 'Could not read the plugin index.') : null;
    redraw();
    listingOpened();
  };

  /** Browse's added repositories, each read with this environment's gh. */
  const pluginRepositories = async (): Promise<void> => {
    const current = state;
    const read = ++repositoryReads;
    const answer = await call(deps.post, PLUGIN_REPOSITORIES, {});

    // A read an Add, Remove or later read superseded says nothing.
    if (state !== current || current === null || read !== repositoryReads) return;
    current.pluginAdded = 'failed' in answer ? [] : answer.value.plugins;
    current.pluginAddedError = 'failed' in answer ? String(answer.failed.body['error'] ?? 'The added repositories were not read.') : null;
    redraw();
    listingOpened();
  };

  /**
   * A listing page's look at its release, as it opens: staged by the server, which keeps one, so Install… confirms what was read; only for a
   * plugin available and not installed here, once per page opened, and an answer for a page left is dropped.
   */
  const listingOpened = (again = false): void => {
    const current = state;
    const key = current === null ? null : named(current.page, 'listing:');
    const listing = key === null ? undefined : listings(current!).find((one) => one.key === key);

    // One whose availability the index did not say is read all the same.
    if (current === null || !current.local || listing === undefined || typeof listing.available === 'string' || installedOf(current, listing) !== undefined) return;
    if (!again && current.pluginListing?.key === key) return;

    const opened = { key: key!, inspection: null, busy: true, error: null };

    current.pluginListing = opened;
    redraw();
    // The server stages one release at a time, so each inspection waits for the one before, and one for a page left is not sent.
    inspections = inspections.then(async () => {
      if (state !== current || current.pluginListing !== opened) return;

      const answer = await call(deps.post, PLUGIN_RELEASE_INSPECT, { repository: listing.repository });

      if (state !== current || current.pluginListing !== opened) return;
      current.pluginListing = { ...opened, busy: false, ...('failed' in answer ? { error: String(answer.failed.body['error'] ?? 'Volant Code did not read the release.') } : { inspection: answer.value }) };
      // A confirm open on this listing's refused install takes the release read again.
      const dialog = view.pluginInstall;

      if (dialog !== null && dialog.opener === 'install-listing' && dialog.found !== null && 'value' in answer) dialog.found = answer.value;
      redraw();
    });
  };

  /** The listing pages' inspections, one after another; and the count of repository reads, the last of which alone is taken. */
  let inspections: Promise<void> = Promise.resolve();
  let repositoryReads = 0;

  /** Settings › Plugins' tab and search. */
  const pluginBrowse = (change: Partial<EditorState['pluginBrowse']>): void => {
    if (state === null) return;
    state.pluginBrowse = { ...state.pluginBrowse, ...change };
    redraw();
  };

  /** Add from GitHub…: the repository typed, then Add, which this environment's gh checks before settings.json lists it in Browse. */
  const pluginRepositoryAdd = async (action: PluginRepositoryAddAction): Promise<void> => {
    const dialog = view.pluginRepositoryAdd;
    const current = state;

    if (dialog === null || dialog.busy || current === null) return;
    if (action.kind === 'close') {
      view.pluginRepositoryAdd = null;
      draw();
      focusLater(() => queryRoot.querySelector<HTMLElement>('[data-action="plugin-more"]'));
      return;
    }

    dialog.error = null;
    if (action.kind === 'repository') dialog.repository = action.text;
    if (action.kind === 'repository' || dialog.repository.trim() === '') {
      draw();
      return;
    }

    dialog.busy = true;
    draw();

    // The server writes settings.json, so unsaved changes are saved first.
    if (current.dirty && !(await save())) {
      if (view.pluginRepositoryAdd === dialog) {
        dialog.busy = false;
        dialog.error = NOT_SAVED;
        draw();
      }

      return;
    }

    repositoryReads++;
    const answer = await call(deps.post, PLUGIN_REPOSITORY_ADD, { repository: dialog.repository.trim() });

    if (view.pluginRepositoryAdd !== dialog) return;
    dialog.busy = false;
    if ('failed' in answer) {
      dialog.error = String(answer.failed.body['error'] ?? 'The repository was not added.');
      draw();
      return;
    }

    view.pluginRepositoryAdd = null;
    current.pluginAdded = answer.value.plugins;
    current.pluginBrowse = { ...current.pluginBrowse, tab: 'browse' };
    // settings.json changed on disk.
    await load();
  };

  /** Remove from Browse: settings.json no longer lists the repository; a copy installed from it stays. */
  const removeRepository = async (repository: string): Promise<void> => {
    const current = state;

    if (current === null) return;
    // The server writes settings.json, so unsaved changes are saved first.
    if (current.dirty && !(await save())) {
      current.barErrors = [NOT_SAVED];
      draw();
      return;
    }

    repositoryReads++;
    const answer = await call(deps.post, PLUGIN_REPOSITORY_REMOVE, { repository });

    if (state !== current || current === null) return;
    if ('failed' in answer) {
      current.barErrors = [String(answer.failed.body['error'] ?? 'The repository was not removed.')];
      draw();
      return;
    }

    current.pluginAdded = answer.value.plugins;
    if (named(current.page, 'listing:') !== null) current.page = 'plugins';
    await load();
  };

  /** Install from GitHub…'s dialog, before its first step. */
  const installDialog = (mode: 'install' | 'pin', repository: string, tag: string | null, compare: string | null = null, opener = mode === 'pin' ? 'set-release-pin' : 'install-here'): NonNullable<View['pluginInstall']> => ({ mode, repository, tag, compare, found: null, everywhere: false, busy: false, error: null, outcome: null, saves: false, opener });

  /** The update check of the pinned plugins as Settings › Plugins opens (the server checks at most once a day), or of one plugin as its page opens. */
  const pluginUpdates = async (id?: string): Promise<void> => {
    const current = state;
    const answer = await call(deps.post, PLUGIN_UPDATES, id === undefined ? {} : { id });

    if (state !== current || current === null || 'failed' in answer) return;
    for (const update of answer.value.updates) current.pluginUpdates.set(update.id, update);
    redraw();
  };

  /** Use development folder or Use release on a plugin's page: the server records the source and starts it, and answers the plugins as they run. */
  const pluginSource = async (id: string, source: 'release' | 'development'): Promise<void> => {
    const current = state;
    const answer = await call(deps.post, PLUGIN_SOURCE, { id, source });

    if (state !== current || current === null) return;
    if ('failed' in answer) current.barErrors = [String(answer.failed.body['error'] ?? 'The source was not changed.')];
    else {
      takePlugins(current, answer.value.plugins);
      current.barErrors = answer.value.problem === null ? [] : [answer.value.problem];
    }
    draw();
  };

  /** An included plugin's switch: on or off in this environment at once, outside the draft, since settings.json does not hold it. */
  const enablePlugin = async (id: string, on: boolean): Promise<void> => {
    const current = state;
    const answer = await call(deps.post, PLUGIN_ENABLE, { id, on });

    if (state !== current || current === null) return;
    if ('failed' in answer) current.barErrors = [String(answer.failed.body['error'] ?? 'The plugin was not turned on or off.')];
    else {
      takePlugins(current, answer.value.plugins);
      current.barErrors = answer.value.problem === null ? [] : [answer.value.problem];
    }
    draw();
  };

  /** A plugin's secret, kept or removed at once: why it was not, or null. */
  const pluginSecret = async (field: Field, value: string | null): Promise<string | null> => {
    const current = state;
    const [, id = '', key = ''] = field.path.split('.');
    const answer = await call(deps.post, PLUGIN_SECRET, { id, key, value });

    if ('failed' in answer) return String(answer.failed.body['error'] ?? `${field.label} was not ${value === null ? 'removed' : 'saved'}.`);

    if (state === current && current !== null) {
      takePlugins(current, answer.value.plugins);
      draw();
    }
    return null;
  };

  /** Reload on a plugin's page: the server reads settings.json again, imports each changed server module, and answers the plugins as they run. */
  const reloadPlugins = async (): Promise<void> => {
    const current = state;
    const answer = await call(deps.post, PLUGIN_RELOAD, {});

    if (state !== current || current === null) return;
    if ('failed' in answer) current.barErrors = [String(answer.failed.body['error'] ?? 'The plugins were not reloaded.')];
    else {
      takePlugins(current, answer.value.plugins);
      current.barErrors = answer.value.problem === null ? [] : [answer.value.problem];
    }
    draw();
  };

  const edit = (field: Field, input: string, checked = false): void => {
    const current = state;
    const value = current?.value ?? null;

    if (current === null || value === null) {
      return;
    }

    if (current.page === 'new-playbook') {
      // Text typed on the New playbook page before Create is not a change to the file.
      current.newPlaybook = { ...current.newPlaybook, playbook: applyPlaybookField(current.newPlaybook.playbook, field.path, input, checked) };
      typedPlaybook(field, input);
      draw();
      return;
    }

    if (current.page.startsWith('playbook:')) {
      const name = current.page.slice('playbook:'.length);

      if (setPlaybook(current, name, (playbook) => applyPlaybookField(playbook, field.path, input, checked))) {
        typedPlaybook(field, input);
        current.typed(`playbooks.${name}.${field.path}`);
        edited();
      }

      return;
    }

    if (pageSections(current, current.page).length === 0 && !current.page.startsWith('playbook:')) {
      return;
    }

    let next = setAt(value, field.path, readField(field.kind, input, checked, field.listDefault !== undefined));
    const source = /^sources\.([^.]+)\.kind$/.exec(field.path)?.[1];

    // A source's new kind keeps only the common keys, because each plugin rejects another's keys, and draws the new kind's fields.
    if (source !== undefined && sourceKind(next, source) !== sourceKind(value, source)) {
      const entry = getAt(next, `sources.${source}`) as JsonObject;

      next = setAt(next, `sources.${source}`, Object.fromEntries(Object.entries(entry).filter(([key]) => COMMON_SOURCE_KEYS.includes(key))));
      view.typing.clear();
    } else {
      view.typing.set(field.path, input);
    }

    // A weekday and a day of the month are different values, so a new period starts without the old one's day; by hand takes no time.
    const schedule = /^(schedules\.[^.]+)\.every$/.exec(field.path)?.[1];

    if (schedule !== undefined) {
      next = setAt(next, `${schedule}.day`, undefined);

      if (input === '') {
        next = setAt(next, `${schedule}.at`, undefined);
      }

      view.typing.delete(`${schedule}.day`);
      view.typing.delete(`${schedule}.at`);
    }

    current.typed(field.path);
    current.setDraft(next);
    edited();
  };

  /** Changes the draft from a page's button or an Add entry, and opens `page`, picking the project of a project's page, as one just created. */
  const change = (next: JsonObject, page: string): void => {
    state!.setDraft(next);
    state!.page = page;
    state!.picked = named(page, 'project:') ?? state!.picked;
    view.drill = 'page';
    view.collapsed.clear();

    // On a phone Back goes up the new page's own lists, such as Sessions' none after a source is removed.
    if (isPhone()) {
      view.navPath = navPathTo(nav(state!), page);
    }
    view.typing.clear();
    edited();

    // On a phone the navigation, such as New <kind> source that made the change, is hidden now, so the page's title takes the focus.
    if (isPhone()) {
      focusLater(() => queryRoot.querySelector<HTMLElement>('.settings-page-heading'));
    }
  };

  const addSource = (kind: string): void => {
    const value = state?.value ?? null;

    if (value !== null) {
      state!.hold(`sources.${kind}`);
      change(setAt(value, `sources.${kind}`, state!.inProject({})), `source:${kind}`);
    }
  };

  /** Create on a New page: refuses an invalid or taken name, showing why, and otherwise adds the entry to the draft and opens its page. */
  const create = (): void => {
    const value = state?.value ?? null;
    const made = state === null || value === null ? null : createEntry(state, value);

    if (made === null) {
      draw();
    } else {
      // A page such as `playbook:dev:fix` edits the entry `playbooks.dev:fix`, whose errors wait until a field is left or Save is pressed.
      const colon = made.page.indexOf(':');

      state!.hold(`${made.page.slice(0, colon)}s.${made.page.slice(colon + 1)}`);
      change(made.value, made.page);
    }
  };

  /** Delete on a playbook's page: asks first, naming how many open work items use it, read from the server now, since they change. */
  const askDelete = async (): Promise<void> => {
    const current = state;

    if (current === null || !current.page.startsWith('playbook:')) {
      return;
    }

    const name = current.page.slice('playbook:'.length);

    if (!current.hasPlaybook(name)) {
      return;
    }

    const answer = await call(deps.post, SETTINGS_READ, { shape: SETTINGS_SHAPE });
    const inUse = 'value' in answer ? answer.value.inUse : current.config.inUse;
    const count = inUse[name] ?? 0;
    const removed = 'Save removes it from settings.json.';

    if (state !== current || current.page !== `playbook:${name}`) {
      return;
    }

    view.ask = { kind: 'delete', name, detail: count === 0 ? removed : `${count} open work ${count === 1 ? 'item uses' : 'items use'} it. ${removed}` };
    draw();
    host.querySelector<HTMLElement>('.settings-ask [data-dismiss]')?.focus();
  };

  const NOT_SAVED = 'Your changes were not saved, so nothing else was done; the bar says why.';

  /** Rename key: the server renames the project's tickets and settings.json together; the dialog shows a refusal and stays open. */
  const renameKey = async (from: string, to: string): Promise<void> => {
    const current = state;

    if (current === null || view.ask?.kind !== 'rename') {
      return;
    }

    view.ask = { ...view.ask, busy: true };
    draw();

    // Unsaved changes are saved first, as the dialog says, since the server renames the file it holds.
    if (current.dirty && !(await save())) {
      if (view.ask?.kind === 'rename') {
        view.ask = { ...view.ask, busy: false, error: NOT_SAVED };
        draw();
      }

      return;
    }

    // Cancel while the save ran renames nothing.
    if (view.ask?.kind !== 'rename') return;

    const answer = await call(deps.post, SETTINGS_PROJECT_RENAME, { from, to, version: current.config.settings.version, configDir: current.config.configDir, shape: SETTINGS_SHAPE });

    if (view.ask?.kind !== 'rename') {
      return;
    }

    if ('failed' in answer) {
      const { body } = answer.failed;

      view.ask = { ...view.ask, busy: false, error: Array.isArray(body['errors']) ? (body['errors'] as unknown[]).map(String).join(' ') : String(body['error'] ?? 'The server did not answer.') };
      draw();
      return;
    }

    view.ask = null;
    current.page = `project:${to}`;
    current.picked = to;
    await load();
  };

  /** Remove project: the server takes the project out of settings.json; the dialog shows a refusal and stays open. */
  const removeProject = async (key: string): Promise<void> => {
    const current = state;

    if (current === null || view.ask?.kind !== 'remove-project') {
      return;
    }

    view.ask = { ...view.ask, busy: true };
    draw();

    if (current.dirty && !(await save())) {
      if (view.ask?.kind === 'remove-project') {
        view.ask = { ...view.ask, busy: false, error: NOT_SAVED };
        draw();
      }

      return;
    }

    // A dialog gone while the save ran removes nothing.
    if (view.ask?.kind !== 'remove-project') return;

    // The next project's General page shows once it is removed, else the one before it's, else New project.
    const choices = current.projectChoices;
    const at = choices.indexOf(key);
    const next = choices[at + 1] ?? choices[at - 1] ?? null;
    const answer = await call(deps.post, SETTINGS_PROJECT_REMOVE, { key, version: current.config.settings.version, configDir: current.config.configDir, shape: SETTINGS_SHAPE });

    if (view.ask?.kind !== 'remove-project') {
      return;
    }

    if ('failed' in answer) {
      const { body } = answer.failed;

      view.ask = { ...view.ask, busy: false, error: Array.isArray(body['errors']) ? (body['errors'] as unknown[]).map(String).join(' ') : String(body['error'] ?? 'The server did not answer.') };
      draw();
      return;
    }

    view.ask = null;
    current.picked = next;
    current.page = next === null ? 'new-project' : `project:${next}`;
    await load();
  };

  /** Turns on this environment's sources of a project another environment manages; the server's next reload shows them on. */
  const sourcesOn = async (key: string): Promise<void> => {
    const current = state;

    if (current === null) return;

    for (const name of offSources(current, key)) {
      const answer = await call(deps.post, SOURCE_SET, { name, enabled: true });

      if (state !== current) return;

      if ('failed' in answer) {
        current.copied = { key, error: `The source ${name} was not turned on: ${String(answer.failed.body['error'] ?? 'the server did not answer.')}` };
        draw();
        return;
      }
    }

    await load();
  };

  /** This environment by its machine's name, or its place while it has no address. */
  const ownName = ({ address }: EnvironmentInfo): string => (address === null ? 'this environment' : environmentName({ address }));

  /**
   * Asks whether to make the environment `id` the managing one of `key`, with what the operator should check first; `lost` names those that ran the
   * project when it was last asked and are not reached now.
   */
  const askManager = (key: string, id: string, lost: ReadonlyMap<string, string> = new Map()): void => {
    const here = state?.config.environment;

    if (state === null || here === undefined) return;

    const others = state.runners(key);
    const manager = managerOf(state, key);
    const known = [here.id, ...others.map((one) => one.id)];
    const chosen = others.find((one) => one.id === id);
    const before = id === here.id ? manager.id : (chosen?.managedBy ?? '');
    const unreached = [...new Set([manager.id, ...others.map((one) => one.managedBy ?? '')])].filter((one) => one !== '' && one !== id && !known.includes(one) && !lost.has(one)).map((one) => (one === manager.id ? manager.value : `environment ${one}`));
    const missing = [...unreached, ...lost.values()];
    const name = getAt(state.value ?? undefined, `projects.${key}.name`);

    view.ask = {
      kind: 'manager',
      key,
      id,
      name: id === here.id ? ownName(here) : (chosen?.name ?? manager.value),
      project: typeof name === 'string' && name !== '' ? name : key,
      takes: before !== '' && before !== id,
      others: new Map(others.map((one) => [one.id, one.name])),
      lost,
      unreached: missing.length === 0 ? null : missing.join(', '),
      error: null,
      busy: false,
    };
    draw();
    focusLater(() => host.querySelector<HTMLElement>('.settings-ask [data-dismiss]'));
  };

  /**
   * Names the managing environment on every environment the page reaches that runs the project, the chosen one last, so two never manage it at
   * once. The first that does not take it ends the round, and the dialog says which did, for another press. Each is written though its file may name
   * the chosen one already, since only its answer says that the file is in force.
   */
  const setManager = async (): Promise<void> => {
    const current = state;
    const here = current?.config.environment;
    const asked = view.ask;

    if (current === null || here === undefined || asked?.kind !== 'manager' || asked.busy) return;

    const { key, id } = asked;
    const said = (error: string | null): void => {
      if (view.ask?.kind !== 'manager') return;
      view.ask = { ...view.ask, busy: error === null, error };
      draw();
    };

    if (current.dirty) return said('The managing environment was not changed. Select "Cancel", then select "Save" or "Discard" before you try again.');

    const own = { address: here.address, id: here.id, name: ownName(here), managedBy: managerOf(current, key).id, takes: true };
    const others = current.runners(key);
    const all = [own, ...others];
    const chosen = all.find((one) => one.id === id);

    // The question stays as asked, with the chosen name, until the chosen one is back.
    if (chosen === undefined) return said(`This page cannot reach ${asked.name}, or ${asked.name} no longer runs ${asked.project}. The managing environment was not changed.`);

    const lost = new Map([...asked.lost, ...asked.others].filter(([one]) => !others.some((each) => each.id === one)));

    // One that ran the project when the operator was asked may still manage it, so the question is asked again with its name.
    if ([...lost.keys()].some((one) => !asked.lost.has(one))) {
      askManager(key, id, lost);
      return said(`This page can no longer confirm that ${asked.project} runs on ${[...lost].filter(([one]) => !asked.lost.has(one)).map(([, name]) => name).join(', ')}. The managing environment was not changed.`);
    }

    const changes = [...all.filter((one) => one !== chosen), chosen].filter((one) => one.takes || one.managedBy !== id);
    const older = changes.filter((one) => !one.takes);

    if (older.length > 0) return said(`The managing environment was not changed. First update Volant Code on ${older.map((one) => one.name).join(', ')}.`);

    said(null);

    const managedBy = { id, ...(chosen.address === null ? {} : { address: chosen.address }) };
    const done: string[] = [];

    for (const one of changes) {
      const post = one === own ? deps.post : (deps.peer?.(one.address!) ?? null);
      const answer = post === null ? null : await call(post, PROJECT_MANAGER_SET, { project: key, managedBy });

      if (answer === null || 'failed' in answer) {
        return said(`${done.length === 0 ? '' : `The managing environment was changed on ${done.join(', ')}. `}Volant Code could not confirm the change on ${one.name}: ${answer === null ? `this page cannot reach ${one.name}.` : String(answer.failed.body['error'] ?? `${one.name} did not answer.`)}`);
      }

      done.push(one.name);
    }

    if (view.ask?.kind === 'manager') view.ask = null;
    await load();
    draw();
  };

  /** The New page's name or kind as typed. */
  const editName = (part: NamePart, text: string): void => {
    if (state !== null) {
      typeNewName(state, part, text);
      draw();
    }
  };

  /**
   * Copies what this environment lacks of a project another environment runs into the draft as it is once that environment answers, and shows
   * its repositories while they need their folders, else its page. Where the settings could not be read, nothing changes and the project says why.
   */
  const copyFrom = async (key: string): Promise<void> => {
    const current = state;
    const join = current?.catalog().find((one) => one.key === key);

    // A key in another form is not joined.
    if (current === null || join === undefined || (!current.projectKeys.includes(key) && current.entryNameError('projects', key) !== null)) return;

    const mine = ++copySeq;
    const { configDir } = current.config;
    const post = deps.peer?.(join.from.address) ?? null;
    const answer = post === null ? null : await call(post, SETTINGS_READ, { shape: SETTINGS_SHAPE });

    if (mine !== copySeq || state !== current) return;

    const read = answer !== null && 'value' in answer ? answer.value : null;
    const value = current.value;

    if (read === null || read.settings.error !== null || read.problem !== null || !isObject(read.settings.value) || value === null || current.config.configDir !== configDir) {
      const { name } = join.from;
      const invalid = read?.settings.error ?? read?.problem ?? null;
      const why =
        invalid !== null ? `settings.json on ${name} has an error: ${invalid}`
        : answer === null ? `This page cannot reach ${name}.`
        : 'failed' in answer && answer.failed.status !== 409 ? String(answer.failed.body['error'] ?? `${name} did not answer.`)
        : read !== null && read.problem === undefined ? `${name} did not confirm that the settings on ${name} are in use. Update Volant Code on ${name}, then try again.`
        : read !== null && !isObject(read.settings.value) ? `settings.json on ${name} must contain a JSON object.`
        : read !== null ? 'The settings on this environment changed during the copy. Try again.'
        : `Update Volant Code on this environment and on ${name} to the same version, then try again.`;

      current.copied = { key, error: `Nothing was copied from ${name}. ${why}` };
      draw();
      return;
    }

    const copy = copyProject(value, join, read, current.config);

    for (let index = 0; index < copy.repos.count; index++) current.hold(`repos[${copy.repos.from + index}]`);
    current.picked = key;
    change(copy.value, copy.repos.count > 0 ? 'repos' : `project:${key}`);
    // Set after the change, since a first edit starts the draft.
    current.copied = { key, notes: copy.notes };
    draw();
  };

  /** Pairs with the environment `manager` at `address` by the code typed for `key`, then runs `then`. */
  const pairTyped = (key: string, address: string, manager: string, then?: () => void | Promise<void>): Promise<void> =>
    links(async () => {
      const paired = await call(deps.post, LINK_PAIR_AT, { address, code: (view.links.typed[key] ?? '').trim(), manager });

      if ('value' in paired) {
        view.links.typed = { ...view.links.typed, [key]: '' };
        await then?.();
      }

      return paired;
    });

  /** A page's header button: Create, or the remove of the page's own entry, which only changes the draft. */
  const button = (pressed: PageButton): Promise<void> | void => {
    const value = state?.value ?? null;

    if (value === null) {
      return;
    }

    switch (pressed.command) {
      case 'create':
        create();
        break;
      case 'delete':
        return askDelete();
      case 'remove-schedule':
        // Its work items stay, and Discard restores it.
        change(setAt(value, `schedules.${pressed.argument!}`, undefined), generalPage(state!));
        break;
      case 'join-project': {
        const join = state?.catalog().find((one) => one.key === pressed.argument);

        // A managing environment this one is not paired with at an address the page reaches is paired first, in the row.
        if (join !== undefined && join.managedBy.address !== undefined && pairedWith(view.links, join.managedBy.id) === false) {
          view.links.joining = join.key;
          view.links.error = null;
          draw();
          focusLater(() => host.querySelector<HTMLInputElement>(`.join-row[data-key="${join.key}"] input`));
        } else {
          return copyFrom(pressed.argument!);
        }
        break;
      }
      case 'copy-project':
        return copyFrom(pressed.argument!);
      case 'sources-on':
        return sourcesOn(pressed.argument!);
      case 'rename-project':
        view.ask = { kind: 'rename', from: pressed.argument!, to: '', error: null, busy: false, saves: state!.dirty };
        draw();
        focusLater(() => host.querySelector<HTMLInputElement>('[data-action="rename-project-key"]'));
        break;
      case 'remove-project': {
        const key = pressed.argument!;
        const name = getAt(value, `projects.${key}.name`);

        view.ask = { kind: 'remove-project', key, name: typeof name === 'string' && name !== '' ? name : key, error: null, busy: false, saves: state!.dirty };
        draw();
        focusLater(() => host.querySelector<HTMLElement>('.settings-ask [data-dismiss]'));
        break;
      }
      case 'manage-here':
        // From another environment the role is handed over, behind its confirmation; else only this environment's name or address is written.
        if (state !== null && state.config.environment !== undefined && managerOf(state, pressed.argument!).other) {
          askManager(pressed.argument!, state.config.environment.id);
        } else if (state !== null && state.config.environment !== undefined) {
          change(setAt(value, `projects.${pressed.argument!}.managedBy`, managedHere(state.config.environment)), `project:${pressed.argument!}`);
        }
        break;
      case 'remove-source':
        // Its work items stay, and Discard restores it.
        change(setAt(value, `sources.${pressed.argument!}`, undefined), generalPage(state!));
        break;
      case 'add-repo':
        state!.hold(`repos[${repoEntries(value).length}]`);
        change(withRepos(value, [...repoEntries(value), state!.inProject({ name: '', folder: '' })]), 'repos');
        focusLater(() => [...queryRoot.querySelectorAll<HTMLInputElement>('.settings-row.repo input')].at(-3) ?? null);
        break;
      case 'add-plugin':
        view.pluginAdd = { folder: '', found: null, busy: false, error: null };
        draw();
        break;
      case 'add-repository':
        view.pluginRepositoryAdd = { repository: '', busy: false, error: null };
        draw();
        break;
      case 'retry-index':
        state!.pluginIndexError = null;
        state!.pluginAddedError = null;
        void pluginIndex();
        void pluginRepositories();
        redraw();
        break;
      case 'inspect-listing':
        listingOpened(true);
        break;
      case 'install-listing': {
        const listing = state!.pluginListing;
        const inspection = listing !== null && listing.key === pressed.argument ? listing.inspection : null;

        if (inspection === null) break;
        // The confirm shows the release the page read, staged by the server; Back returns to the page.
        view.pluginInstall = { ...installDialog('install', inspection.repository, null, null, 'install-listing'), found: inspection, saves: state!.dirty };
        draw();
        break;
      }
      case 'remove-repository':
        return removeRepository(pressed.argument!);
      case 'set-release-pin':
        view.pluginInstall = { ...installDialog('pin', '', null), plugin: pressed.argument! };
        draw();
        break;
      case 'reinstall-plugin':
      case 'install-here':
      case 'update-plugin': {
        const release = state!.config.plugins?.find((one) => one.id === pressed.argument)?.release;
        const latest = state!.pluginUpdates.get(pressed.argument!)?.latest ?? null;

        if (release === undefined) break;
        // Reinstall reads the tag installed here, Install here and Update here the pinned one, Update the latest release.
        const tag = pressed.command === 'reinstall-plugin' ? release.tag : pressed.command === 'install-here' ? release.pinTag : latest;

        view.pluginInstall = { ...installDialog('install', release.repository, tag, release.installed ? release.tag : null, pressed.command), plugin: pressed.argument! };
        void pluginInstall({ kind: 'next' });
        break;
      }
      case 'plugin-source': {
        const [id, source] = pressed.argument!.split(' ');

        return pluginSource(id!, source === 'release' ? 'release' : 'development');
      }
      case 'reload-plugins':
        return reloadPlugins();
      case 'remove-plugin': {
        const id = pressed.argument!;
        const plugin = state!.config.plugins?.find((one) => one.id === id);

        view.ask = { kind: 'remove-plugin', id, name: plugin?.name ?? id, release: plugin?.release?.installed === true };
        draw();
        focusLater(() => host.querySelector<HTMLElement>('.settings-ask [data-dismiss]'));
        break;
      }
      case 'remove-repo':
        change(withRepos(value, repoEntries(value).filter((_entry, index) => String(index) !== pressed.argument)), 'repos');
        break;
    }
  };

  const saveDraft = async (): Promise<boolean> => {
    const current = state;

    if (current === null) {
      return false;
    }

    if (!current.dirty) {
      return true;
    }

    // The server refuses a draft of a file that changed on disk; the bar says to Discard.
    if (current.changedOnDisk) {
      return false;
    }

    if (checkedEdits !== edits) {
      cancelCheck();
      await check();
    }

    // A read during the check can find the file or the config folder changed.
    if (state !== current || current.changedOnDisk) {
      return false;
    }

    current.showAll();

    if (current.errors.length > 0) {
      current.barErrors = null;
      draw();
      return false;
    }

    const sent = clone(current.draft!);

    current.saving = true;
    draw();

    let answer: Called<SettingsSaved>;

    try {
      // The folder the draft was read from, which the server refuses once it uses another.
      answer = await call(deps.post, SETTINGS_SAVE, { value: withoutEmptyHarnesses(sent), version: current.draftVersion, configDir: current.draftConfigDir!, shape: SETTINGS_SHAPE });
    } finally {
      current.saving = false;
    }

    // A read asked for while the save ran comes after it; a successful save reads the file anyway, and a refused one then shows it changed on disk.
    if (reloadDue) {
      reloadDue = false;

      if ('failed' in answer) {
        void load();
      }
    }

    if (state !== current) {
      return false;
    }

    if ('failed' in answer) {
      const { body } = answer.failed;

      current.barErrors = Array.isArray(body['errors']) ? (body['errors'] as unknown[]).map(String) : [String(body['error'] ?? 'The server did not answer.')];
      draw();
      return false;
    }

    current.barErrors = [];
    awaitDetection(current, sent);
    // Until the read answers, the file is taken to hold what was sent at the version written, so an edit made meanwhile builds on it.
    current.wrote(sent, answer.value.version);

    draw();
    await load();

    // The file was written, but the server kept the settings before it, such as for a plugin's source kind that clashes with another's.
    if (answer.value.problem !== undefined && state === current) {
      current.barErrors = [answer.value.problem];
      draw();
    }

    return true;
  };

  /** Saves the draft when it differs from the file; a Save during another saves the draft as it is once that one succeeds, and stops on its refusal. True when the file holds the draft. */
  const save = async (): Promise<boolean> => {
    const current = state;
    const folder = current?.config.configDir;
    // Neither an edit made while the save ran nor a draft saved to a config folder the server no longer uses is in its file.
    const holdsDraft = (): boolean => current !== null && state === current && !current.dirty && current.config.configDir === folder;

    while (saving !== null) {
      // The bar shows the refusal; the same draft would be refused again.
      if (!(await saving)) {
        return false;
      }
    }

    if (state !== current) {
      return false;
    }

    saving = saveDraft();

    try {
      return (await saving) && holdsDraft();
    } finally {
      saving = null;
    }
  };

  /** Discard: drops every unsaved change and reads settings.json again, keeping the page, or the project's General page where the change made it. */
  const discard = (): void => {
    if (state === null) return;

    cancelCheck();
    copySeq++;
    state.dropDraft();
    state.barErrors = [];

    if (!state.holds(state.page)) {
      state.page = generalPage(state);
    }

    redraw();
    void load();
  };

  const closeNow = (): void => {
    const after = pendingAfterClose;

    pendingAfterClose = null;
    cancelCheck();
    view.open = false;
    view.ask = null;
    // The draft goes with Settings.
    state = null;
    devicesAsked = false;
    harnessesAsked = false;
    harnessSeq++;
    harnessRefresh = null;
    remoteSeq++;
    view.remote = NO_REMOTE();
    linksAsked = null;
    linksSeq++;
    view.links = NO_LINKS();
    copySeq++;
    loads++;
    draw();

    if (after !== null) {
      after();
    } else {
      deps.closed?.();
    }
  };

  // The control that had the focus when the close question opened, which Keep editing gives it back.
  let askedFrom: HTMLElement | null = null;
  /**
   * Where the focus goes with no control of its own: standalone Settings' Close, else the Settings index's current entry, or its title while it
   * reads the settings; on a phone's page, which hides the index, the page's Back to the index.
   */
  const homeControl = (): HTMLElement | null =>
    queryRoot.querySelector<HTMLElement>('.settings-close') ??
    (isPhone() && view.drill === 'page'
      ? queryRoot.querySelector<HTMLElement>('.settings-main-head .settings-back')
      : (queryRoot.querySelector<HTMLElement>('.settings-nav-entry.current') ?? queryRoot.querySelector<HTMLElement>('.settings-nav-entry') ?? queryRoot.querySelector<HTMLElement>('.settings-side-head .settings-title')));

  const isDirty = (): boolean => state?.dirty === true || saving !== null;

  const requestClose = (afterClose?: () => void): boolean => {
    if (!view.open) {
      afterClose?.();
      return true;
    }

    // A save in flight can write an edit the draft no longer holds, such as a field changed back meanwhile.
    if (isDirty()) {
      pendingAfterClose = afterClose ?? null;
      askedFrom = document.activeElement instanceof HTMLElement && queryRoot.contains(document.activeElement) ? document.activeElement : homeControl();
      view.ask = { kind: 'close', busy: false };
      draw();
      host.querySelector<HTMLElement>('.settings-ask .dialog-button.primary')?.focus();
      return false;
    }

    pendingAfterClose = afterClose ?? null;
    closeNow();
    return true;
  };

  const navigate = (page: string): void => {
    if (state === null) {
      return;
    }

    // Opening a project's page picks that project.
    const key = named(page, 'project:');

    if (key !== null && state.projectChoices.includes(key)) state.picked = key;

    const plugin = named(page, 'plugin:');
    // A plugin with no settings fields has no page: its address shows Settings › Plugins.
    const target = pageOf(state, page) === null ? generalPage(state) : plugin !== null && !hasPluginPage(state, plugin) ? 'plugins' : page;

    state.page = target;
    view.drill = 'page';
    // Leaving Settings › Plugins and its listing pages clears its search.
    if (target !== 'plugins' && named(target, 'listing:') === null) state.pluginBrowse = { ...state.pluginBrowse, search: '' };
    // A listing page reads its release afresh each time it opens.
    if (named(target, 'listing:') === null || state.pluginListing?.key !== named(target, 'listing:')) state.pluginListing = null;
    if (state.local && (target === 'plugins' || named(target, 'listing:') !== null) && (state.pluginIndex === null || target === 'plugins')) {
      // Browse's plugins, and what the index says of each installed release: no longer listed, unavailable, or reported.
      void pluginIndex();
      void pluginRepositories();
    }
    if (state.local && (target === 'plugins' || target.startsWith('plugin:')) && (state.config.plugins ?? []).some((one) => one.release !== undefined)) {
      void pluginUpdates(named(target, 'plugin:') ?? undefined);
      if (target !== 'plugins') void pluginIndex();
    }
    if (named(target, 'listing:') !== null) listingOpened();
    // The group holding the new page opens, even one the operator closed.
    view.collapsed.clear();

    // On a phone Back goes up the new page's own lists, as if the operator had drilled to it, also from a link on another page.
    if (isPhone()) {
      view.navPath = navPathTo(nav(state), target);
    }

    redraw();
    queryRoot.querySelector<HTMLElement>('.settings-page')?.scrollTo?.({ top: 0 });

    // On a phone the navigation, which had the focus, is hidden now, so the page's title takes it.
    if (isPhone()) {
      focusLater(() => queryRoot.querySelector<HTMLElement>('.settings-page-heading'));
    }
  };

  /** The page Back opens from the page shown, as a harness's page goes back to the harnesses'; null for the navigation. */
  const parentPage = (): string | null => (state === null || view.drill !== 'page' ? null : (pageOf(state, state.page)?.parent?.(state.page) ?? null));

  const back = (): void => {
    const parent = parentPage();

    if (parent !== null) {
      navigate(parent);
      return;
    }

    const left = view.drill === 'page' ? null : (view.navPath.pop() ?? null);

    view.drill = 'nav';
    draw();
    // The entry Back came from takes the focus: the group left, else the page shown.
    focusLater(() => {
      const target = left === null ? undefined : [...queryRoot.querySelectorAll<HTMLElement>('.settings-nav-entry')].find((one) => one.dataset['key'] === left);

      if (target !== undefined) return target;
      if (!queryRoot.contains(document.activeElement) || document.activeElement === document.body) {
        return queryRoot.querySelector<HTMLElement>('.settings-nav-entry.current, .settings-nav-entry');
      }

      return null;
    });
  };

  const handlers: Handlers = {
    navigate,
    back,
    openGroup: (key) => {
      const entry = state === null ? null : navEntry(nav(state), key);

      if (entry === null || state === null) {
        return;
      }

      // A phone shows one level at a time, so a group drills into its entries.
      if (isPhone()) {
        view.navPath.push(key);
        view.drill = 'nav';
        draw();
        focusLater(() => queryRoot.querySelector<HTMLElement>('.settings-nav-entry'));
        return;
      }

      // A group with a page of its own, such as a namespace's table, opens it; pressed on that page, it opens or closes as another group does.
      if (entry.page !== undefined && state.page !== entry.page) {
        view.expanded.add(key);
        navigate(entry.page);
        return;
      }

      if (navOpen(view, entry)) {
        view.collapsed.add(key);
        view.expanded.delete(key);
      } else {
        view.expanded.add(key);
        view.collapsed.delete(key);
      }

      draw();
    },
    close: () => void requestClose(),
    edit,
    toggleSection: (key) => {
      if (view.opened.has(key)) {
        view.opened.delete(key);
      } else {
        view.opened.add(key);
      }

      draw();
    },
    button,
    addSource,
    editName,
    // Save keeps the page; Settings closes only by leaving it.
    save,
    discard,
    editCell,
    editRepo,
    setBackground: (scheme, file) => void changeBackground(scheme, () => deps.background?.set(scheme, file) ?? Promise.resolve(null)),
    checkHarnesses: (harness) => harnessStatus('all', harness),
    // Model IDs hold dots, so the whole map is one value at its path.
    editPlaybookChoice: (choice) => {
      const current = state;

      if (current === null || current.value === null) return;

      if (current.page === 'new-playbook') {
        current.newPlaybook = { ...current.newPlaybook, playbook: withPlaybookChoice(current.newPlaybook.playbook, choice) };
        draw();
      } else if (current.page.startsWith('playbook:') && setPlaybook(current, current.page.slice('playbook:'.length), (playbook) => withPlaybookChoice(playbook, choice))) {
        edited();
      }
    },
    setValues: (values) => {
      const value = state?.value ?? null;

      if (state === null || value === null) return;

      state.setDraft(Object.entries(values).reduce((next, [path, one]) => setAt(next, path, one), value));
      edited();
    },
    setShown: (harness, map, key, shown) => {
      const value = state?.value ?? null;

      if (state === null || value === null) return;

      const path = `harnesses.${harness}.${map}`;
      const before = getAt(value, path);
      const next: JsonObject = isObject(before) ? { ...before } : {};

      if (shown === null) delete next[key];
      else next[key] = shown;

      state.setDraft(setAt(value, path, Object.keys(next).length === 0 ? undefined : next));
      edited();
    },
    setEnvironmentIcon: (icon) => {
      view.machineError = null;
      void deps.machine?.setIcon(icon).then((error) => {
        view.machineError = error;
        draw();
      });
    },
    checkUpdate: async () => {
      const read = state;

      if (read?.config.environment === undefined || view.checkingUpdate) return;

      view.checkingUpdate = true;
      draw();

      const answer = await call(deps.post, UPDATE_CHECK, {});
      const { update } = read.config.environment;

      view.checkingUpdate = false;
      if (update !== undefined) read.config.environment.update = 'value' in answer ? answer.value : { ...update, error: String(answer.failed.body['error'] ?? 'The server did not answer.') };
      draw();
    },
    connectProcess: () => deps.connectProcess?.(),
    buildPlugin: () => deps.buildPlugin?.(),
    installUpdate: (version) => {
      const read = state;

      deps.update?.(version, () => {
        const update = read?.config.environment?.update;

        if (update !== undefined) Object.assign(update, { latest: null, installed: version });
        draw();
      });
    },
    removeBackground: (scheme) => changeBackground(scheme, () => deps.background?.remove(scheme) ?? Promise.resolve(null)),
    importTheme: () => {
      const dialog: ThemeImport = { kind: 'import', tab: 'vscode', found: null, search: '', picked: null, path: '', busy: false, error: null, replace: false, result: null };

      view.themeDialog = dialog;
      draw();
      void call(deps.post, THEME_SOURCES, {}).then((answer) => {
        if (view.themeDialog !== dialog) return;
        if ('value' in answer) dialog.found = answer.value;
        else {
          dialog.found = { themes: [], searched: [] };
          dialog.error = String(answer.failed.body['error'] ?? "VS Code's themes were not listed.");
        }
        draw();
      });
    },
    removeTheme: (scheme, theme) => {
      view.themeDialog = { kind: 'remove', scheme, id: theme.id, label: theme.label, path: theme.path ?? theme.id, busy: false, error: null };
      draw();
    },
    themeDialog,
    pluginAdd,
    pluginInstall,
    pluginBrowse,
    pluginRepositoryAdd,
    secret: pluginSecret,
    pluginOn: (id, on) => {
      const value = state?.value ?? null;

      if (state?.config.plugins?.some((one) => one.id === id && one.included === true) === true) {
        void enablePlugin(id, on);
      } else if (value !== null) {
        state!.setDraft(setAt(value, `plugins.${id}.off`, on ? undefined : true));
        edited();
      }
    },
    copyTheme: (scheme, id) => {
      view.themeError[scheme] = null;
      void deps.copyTheme?.(id).then((error) => {
        view.themeError[scheme] = error;
        draw();
      });
    },
    pair: () => devices({ pair: true }),
    setUpTailscale,
    closePairing: () => {
      view.remote.pairing = null;
      draw();
      focusLater(() => document.querySelector<HTMLButtonElement>('.settings-devices .device-pair'));
    },
    pairEnvironment: () => {
      if (view.links.panel !== null) {
        handlers.closePair();
        return;
      }

      view.links.panel = { code: null, codeError: null, address: '', typed: '' };
      void links(() => call(deps.post, LINK_CODE, {}), true);
    },
    newLinkCode: () => links(() => call(deps.post, LINK_CODE, {}), true),
    closePair: () => {
      view.links.panel = null;
      draw();
      focusLater(() => document.querySelector<HTMLButtonElement>('[data-action="pair-environment"]'));
    },
    typePair: (field, text) => {
      if (view.links.panel !== null) {
        view.links.panel = field === 'address' ? { ...view.links.panel, address: text } : { ...view.links.panel, typed: text };
        draw();
      }
    },
    pairAt: () => {
      const panel = view.links.panel;

      if (panel === null) return;

      return links(async () => {
        const paired = await call(deps.post, LINK_PAIR_AT, { address: panel.address.trim(), code: panel.typed.trim() });

        if ('value' in paired) {
          view.links.panel = null;
        }

        return paired;
      }).then(() => view.links.panel === null && focusLater(() => document.querySelector<HTMLButtonElement>('[data-action="pair-environment"]')));
    },
    typeLinkCode: (project, text) => {
      view.links.typed = { ...view.links.typed, [project]: text };
      draw();
    },
    chooseManager: askManager,
    pairManager: (project) => {
      const manager = state === null ? null : managerOf(state, project);

      if (manager?.address != null) return pairTyped(project, manager.address, manager.id);
    },
    pairAndJoin: (key) => {
      const join = state?.catalog().find((one) => one.key === key);

      if (join?.managedBy.address === undefined) return;

      return pairTyped(key, join.managedBy.address, join.managedBy.id, () => {
        view.links.joining = null;
        return copyFrom(key);
      });
    },
    cancelJoin: () => {
      const key = view.links.joining;

      view.links.joining = null;
      view.links.error = null;
      draw();
      focusLater(() => host.querySelector<HTMLButtonElement>(`.join-row[data-key="${key ?? ''}"] [data-action="join-project"]`));
    },
    reloadLinks: () => links(),
    forgetEnvironment: (environment) => links(() => call(deps.post, LINK_FORGET_ENVIRONMENT, { environment })),
    takeMessages: (environment, on) => void links(takes(environment, { takesMessages: on }, () => call(deps.post, LINK_TAKE_MESSAGES, { environment, on }))),
    takeWork: (environment, on) => void links(takes(environment, { takesWork: on }, () => call(deps.post, LINK_TAKE_WORK, { environment, on }))),
    // A relayed device pairs here again through its environment while auto pairing is on, so its sign-out asks first.
    signOut: (id) => {
      const device = view.remote.devices?.find((one) => one.id === id);

      if (device?.via != null && state !== null && getAt(state.config.settings.value, 'web.autoPair') === true) {
        view.ask = { kind: 'sign-out', id, name: deviceName(device), via: device.via, busy: false };
        draw();
        focusLater(() => host.querySelector<HTMLElement>('.settings-ask [data-dismiss]'));
        return;
      }

      return devices({ act: () => call(deps.post, DEVICE_REVOKE, { id }), failed: 'The device was not signed out.' });
    },
    renameDevice: (id) => {
      const device = view.remote.devices?.find((one) => one.id === id);

      view.remote.naming = device === undefined ? null : { id, text: device.name ?? '' };
      draw();
      focusLater(() => document.querySelector<HTMLInputElement>(`[data-key="device-${id}"] .device-name-input`));
    },
    typeDeviceName: (text) => {
      if (view.remote.naming !== null) {
        view.remote.naming = { ...view.remote.naming, text };
      }
    },
    saveDeviceName: () => {
      const naming = view.remote.naming;

      if (naming === null) {
        return;
      }

      view.remote.naming = null;
      // Rename takes the focus once the list is back, as it is disabled while the name is saved.
      void devices({ act: () => call(deps.post, DEVICE_NAME, { id: naming.id, name: naming.text }), failed: 'The device was not renamed.' }).then(() =>
        focusLater(() => document.querySelector<HTMLButtonElement>(`[data-key="device-${naming.id}"] .device-rename`)),
      );
    },
    cancelDeviceName: () => {
      const naming = view.remote.naming;

      view.remote.naming = null;
      draw();

      if (naming !== null) {
        focusLater(() => document.querySelector<HTMLButtonElement>(`[data-key="device-${naming.id}"] .device-rename`));
      }
    },
    enableDevice: (id, enabled) => void devices({ act: async () => {
      const before = view.remote.devices;

      // The switch shows the press while it waits; a failure shows what the server had, also when the list cannot be read again.
      view.remote.devices = before?.map((one) => (one.id === id ? { ...one, enabled } : one)) ?? null;
      draw();
      const answer = await call(deps.post, DEVICE_ENABLE, { id, enabled });

      if ('failed' in answer) view.remote.devices = before;
      return answer;
    }, failed: enabled ? 'The device was not turned on.' : 'The device was not turned off.' }),
    pickProject: (key) => {
      if (state === null || state.project === key) return;

      const before = state.page;

      state.picked = key;
      // The pick never moves elsewhere: the same page, for the new project where it has one, or its nearest (pageForProject).
      state.page = pageForProject(state, before);

      // On a phone the list shown stays, as far as the new project has it; a page shown keeps Back to its list.
      if (isPhone()) {
        const categories = nav(state);

        const gone = view.navPath.findIndex((group) => navEntry(categories, group) === null);

        view.navPath = view.drill === 'page' ? navPathTo(categories, state.page) : gone === -1 ? view.navPath : view.navPath.slice(0, gone);
      }

      if (state.page === before) {
        draw();
      } else {
        redraw();
        queryRoot.querySelector<HTMLElement>('.settings-page')?.scrollTo?.({ top: 0 });
      }
    },
    renameTyped: (text) => {
      if (view.ask?.kind === 'rename') {
        view.ask = { ...view.ask, to: text, error: null };
        draw();
      }
    },
    answer: async (choice) => {
      const asked = view.ask;

      if (asked?.kind === 'rename' && choice === 'rename') {
        await renameKey(asked.from, asked.to.trim());
        return;
      }

      if (asked?.kind === 'manager' && choice === 'manager') return setManager();

      if (asked?.kind === 'remove-project' && choice === 'remove-project') {
        await removeProject(asked.key);
        return;
      }

      // Sign out, and Save before closing, keep their question open until they end.
      if (asked?.kind === 'sign-out' || asked?.kind === 'close') {
        if (asked.busy) return;

        if (choice === 'sign-out' || choice === 'save') {
          const waiting = { ...asked, busy: true };

          view.ask = waiting;
          draw();

          const done = waiting.kind === 'close' ? await save() : await devices({ act: () => call(deps.post, DEVICE_REVOKE, { id: waiting.id }), failed: 'The device was not signed out.' });

          if (view.ask !== waiting) return;

          if (done === true) {
            closeNow();
            return;
          }

          // A save refused, or a change made while it ran, stays open as unsaved.
          pendingAfterClose = null;
          view.ask = null;
          draw();
          return;
        }
      }

      view.ask = null;

      if (asked?.kind === 'sign-out') {
        draw();
        return;
      }

      if (asked?.kind === 'remove-plugin') {
        const value = state?.value ?? null;

        if (choice === 'remove-plugin' && value !== null) {
          // Its folder and any link to it stay; Discard restores the entry.
          change(setAt(value, `plugins.${asked.id}`, undefined), 'plugins');
        } else {
          draw();
        }

        return;
      }

      if (asked?.kind === 'delete') {
        const value = state?.value ?? null;

        if (choice === 'delete' && state !== null && value !== null && state.hasPlaybook(asked.name)) {
          state.setDraft(withPlaybook(value, asked.name, undefined));
          state.page = generalPage(state);
          view.typing.clear();
          edited();
          // The page's title takes the focus from the closed question's button.
          focusLater(() => queryRoot.querySelector<HTMLElement>('.settings-page-heading'));
        } else {
          draw();
          focusLater(() => queryRoot.querySelector<HTMLButtonElement>('.settings-page-end button'));
        }

        return;
      }

      if (choice === 'discard') {
        closeNow();
        return;
      }

      pendingAfterClose = null;
      draw();
      (askedFrom?.isConnected === true ? askedFrom : homeControl())?.focus();
    },
  };

  // Leaving a field typed in shows its errors.
  queryRoot.addEventListener('focusout', () => state?.left() === true && draw(), { signal: deps.signal });

  queryRoot.addEventListener('keydown', (event) => {
    if (!view.open || event.defaultPrevented) {
      return;
    }

    if (!paneMode) {
      // The page's own keys, such as Escape for a dialog or the voice, do not reach through standalone Settings.
      event.stopPropagation();
    }

    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
      // Ctrl+S saves from any field and keeps Settings open.
      event.preventDefault();
      event.stopPropagation();
      void save();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();

      if (view.ask !== null) {
        void handlers.answer('keep');
      } else {
        requestClose();
      }
    }
  }, { signal: deps.signal });

  /** Reads settings.json again while Settings is open. */
  const reload = (): Promise<void> => {
    if (!view.open) {
      return Promise.resolve();
    }

    // A read asked for while a save runs waits for the save's answer (saveDraft).
    if (state?.saving === true) {
      reloadDue = true;
      return Promise.resolve();
    }

    return load();
  };

  // When the page comes back to the front or into view, Settings reads settings.json again.
  window.addEventListener('focus', () => void reload(), { signal: deps.signal });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void reload(), { signal: deps.signal });

  return {
    open: (page) => {
      if (view.open) {
        if (page !== undefined) {
          if (state === null) startPage = page;
          else navigate(page);
        }

        return;
      }

      pendingAfterClose = null;
      startPage = page ?? null;

      view.open = true;
      view.drill = 'nav';
      view.navPath = [];
      view.expanded.clear();
      view.collapsed.clear();
      view.error = null;
      deps.opened?.();
      redraw();
      focusLater(() => queryRoot.querySelector<HTMLElement>('.settings-nav button.current, .settings-nav-entry') ?? homeControl());
      void load();
    },
    requestClose,
    isOpen: () => view.open,
    dirty: isDirty,
    drill: () => view.drill,
    canBack: () => view.drill === 'page' || view.navPath.length > 0 || parentPage() !== null,
    back,
    subscribe: (listener) => slice?.subscribe(listener) ?? (() => {}),
    state: () => state,
    reload,
    paired: (id) => {
      // Only a Devices page that listed the devices shows one more.
      if (!view.open || view.remote.devices === null) {
        return;
      }

      const watching = view.remote.pairing !== null;

      view.remote.pairing = null;
      void devices(watching ? { paired: id } : {});
    },
    listed: () => {
      if (view.open && state !== null && named(state.page, 'project:') !== null) draw();
    },
    environmentPaired: () => {
      const showing = view.links.panel !== null;

      // Only a page that listed the pairings, or shows a code, which is now used up, shows the new pairing.
      if (!view.open || (view.links.view === null && !showing)) {
        return;
      }

      view.links.panel = null;
      // The focus goes back to Pair an environment… once the list is read, as the button is disabled till then.
      void links(undefined, false, true).then(() => showing && focusLater(() => document.querySelector<HTMLButtonElement>('[data-action="pair-environment"]')));
    },
    SideHead: () => renderSettingsSideHead(state, view, handlers),
    SideNav: () => renderSettingsSideNav(state, view, handlers, isPhone() && view.drill === 'nav'),
    MainHead: () => renderSettingsMainHead(state, view, handlers),
    MainBody: () => {
      // The image changes with the page's settings, which redraw the panes without Settings' own draw.
      readImages();
      return renderSettingsMainBody(state, view, handlers, !isPhone() || view.drill === 'page');
    },
  };
}
