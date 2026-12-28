import type { VNode } from 'preact';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import type { Json } from '@volant/shared/routes/settingsRoutes';
import type { ModelPreference } from '@volant/shared/models';
import { t } from '../language/pageTexts.js';
import { WithCode } from '../language/withCode.js';
import { Confirm } from '../dialogs/confirm.js';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { NameFields } from './fieldRows.js';
import { FieldRows } from './modelRow.js';
import { type Field, getAt, isObject, type SectionView } from './fields.js';
import { FileBlock } from './pages/advanced.js';
import { BackgroundBlock, type BackgroundView } from './pages/background.js';
import { BrowserBlock } from './pages/browser.js';
import { HARNESSES_PAGE, HarnessCard, HarnessHead } from './pages/harnesses.js';
import { isPhone } from '../shell/layout.js';
import { DelayedRead } from '../shell/readDelay.js';
import { DevicesBlock, PairDialog, type RemoteView } from './pages/devices.js';
import { CodeEntry, codeFrom, ErrorLine, LinksBlock, type LinkState } from './pages/links.js';
import { ProjectAutoStartRow } from './pages/projectAutoStart.js';
import { ProjectIdentityBlock } from './pages/projectIdentity.js';
import { ReposBlock } from './pages/repos.js';
import { type ThemeDialog, type ThemeDialogAction, ThemeDialogView, ThemesBlock } from './pages/theme.js';
import type { ThemeView } from '@volant/shared/routes/themeRoutes';
import { type PluginAdd, type PluginAddAction, PluginAddView, type PluginInstall, type PluginInstallAction, PluginInstallView, PluginListingBlock, type PluginRepositoryAdd, type PluginRepositoryAddAction, PluginRepositoryAddView, PluginsBlock } from './pages/plugins.js';
import { ConnectProcessBlock, EnvironmentBlock, UpdatesBlock } from './pages/environment.js';
import { joinable } from './pages/projects.js';
import type { ProjectJoin } from './pages/projects.js';
import { environmentName } from '../connection/environment.js';
import { MachineIcon, type Machine } from '../connection/machineIcon.js';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import { Table } from './pages/playbooks.js';
import { ProjectTile } from '../list/projectsMenu.js';
import type { ProjectLook } from '../list/listState.js';
import { tileLetter } from '@volant/shared/list/workLook';
import { MenuButton, MenuRow } from '../shell/menu.js';
import { bar, EditorState, nav, pageView, projectPage } from './settingsModel.js';
import { HelpTip } from './helpTip.js';
import { SideNav, SideNavEntry } from '../shell/sideNav.js';
import { showWorking } from '../shell/working.js';
import { type NamePart, type NavEntry, navEntry, type PageButton, type PageView, pageOf } from './settingsPage.js';

/** The question Settings asks: before closing over unsaved changes, or before deleting a playbook. */
type Ask = { kind: 'close'; busy: boolean } | { kind: 'delete'; name: string; detail: string } | { kind: 'sign-out'; id: string; name: string; via: string; busy: boolean } | { kind: 'rename'; from: string; to: string; error: string | null; busy: boolean; saves: boolean } | { kind: 'remove-project'; key: string; name: string; error: string | null; busy: boolean; saves: boolean } | { kind: 'manager'; key: string; id: string; name: string; project: string; takes: boolean; others: ReadonlyMap<string, string>; lost: ReadonlyMap<string, string>; unreached: string | null; error: string | null; busy: boolean } | { kind: 'remove-plugin'; id: string; name: string; release: boolean };

/** What Settings shows besides the editor's state: whether it is open, which half a phone shows, and what the operator opened. */
export interface View {
  open: boolean;
  /** On a phone, the navigation list or the page it drilled into. */
  drill: 'nav' | 'page';
  /** On a phone, the groups drilled into, outermost first; the navigation shows the last one's entries, or the categories when empty. */
  navPath: string[];
  /** The navigation's groups the operator opened or closed; one holding the page shown is open unless closed. */
  expanded: Set<string>;
  collapsed: Set<string>;
  /** Why settings.json could not be read, or null. */
  error: string | null;
  /** The Advanced sections the operator opened, by page and heading, so a redraw keeps them open. */
  opened: Set<string>;
  /** The fields that had errors at the last draw, so a new error opens its Advanced section once. */
  erred: Set<string>;
  /** The text typed in each field since the page was drawn, so a field shows what was typed, not the value read from it. */
  typing: Map<string, string>;
  ask: Ask | null;
  /** Devices' paired devices and Pair a device. */
  remote: RemoteView;
  /** The environments paired with this one, and the pairings of the projects others manage. */
  links: LinkState;
  /** Appearance's background image for each color scheme. */
  background: BackgroundView;
  /** Why Copy to themes folder failed under each scheme's select, or null. */
  themeError: Record<BackgroundScheme, string | null>;
  /** Import VS Code theme… or Remove…'s question, while open. */
  themeDialog: ThemeDialog | null;
  /** Add plugin folder…, while open. */
  pluginAdd: PluginAdd | null;
  /** Install from GitHub… or Reinstall…, while open. */
  pluginInstall: PluginInstall | null;
  pluginRepositoryAdd: PluginRepositoryAdd | null;
  /**
   * The machine of the page's own environment, which This environment's pages show, and why its icon was not kept; null outside the page; and
   * the build of its server.
   */
  machine: (() => Machine) | null;
  machineError: string | null;
  /** An update check is on its way. */
  checkingUpdate: boolean;
  build(): string | null;
}

/** What Settings' controls do; one that asks the server gives its promise, for the button pressed (`showWorking`). */
export interface Handlers {
  navigate(page: string): void;
  back(): void;
  /** A group's entry: opens or closes it, or on a phone drills into it. */
  openGroup(key: string): void;
  close(): void;
  edit(field: Field, input: string, checked?: boolean): void;
  /** Keeps what was typed for a plugin's `secret` field, or removes it with null, at once, outside the draft; answers why not, or null. */
  secret(field: Field, value: string | null): Promise<string | null>;
  toggleSection(key: string): void;
  button(button: PageButton): Promise<unknown> | void;
  addSource(kind: string): void;
  editName(part: NamePart, text: string): void;
  save(): Promise<unknown> | void;
  discard(): void;
  answer(choice: 'save' | 'discard' | 'keep' | 'delete' | 'rename' | 'remove-project' | 'manager' | 'remove-plugin' | 'sign-out'): Promise<unknown> | void;
  /** The new key typed in Rename key's dialog. */
  renameTyped(text: string): void;
  /** Settings' project picker: Settings edits this project. */
  pickProject(key: string): void;
  editCell(name: string, path: string, checked: boolean): void;
  /** A `repos` entry's name or folder as typed. */
  editRepo(index: number, key: 'name' | 'folder' | 'base' | 'commandFolder', text: string): void;
  pair(): Promise<unknown> | void;
  /** Set up Tailscale: serves the page to the tailnet and turns web.tailscale on. */
  setUpTailscale(): Promise<unknown> | void;
  /** Closes the pairing dialog. */
  closePairing(): void;
  signOut(id: string): Promise<unknown> | void;
  /** Shows a device's name field, by its ID. */
  renameDevice(id: string): void;
  typeDeviceName(text: string): void;
  /** Saves the name typed; an empty one gives the device its label again. */
  saveDeviceName(): void;
  cancelDeviceName(): void;
  /** Turns a device on or off, by its ID. */
  enableDevice(id: string, enabled: boolean): void;
  /** Devices' Pair an environment…: shows its panel with a new link code, or hides it. */
  pairEnvironment(): void;
  /** A new link code in Pair an environment…'s panel, after the last expired. */
  newLinkCode(): Promise<unknown> | void;
  closePair(): void;
  typePair(field: 'address' | 'code', text: string): void;
  /** Pairs with the environment at the address typed in the panel, by the code typed. */
  pairAt(): Promise<unknown> | void;
  /** The code typed in a project's Managing environment row or Join row. */
  typeLinkCode(project: string, text: string): void;
  /** Asks whether to make the environment `id` the project's managing one on every environment that runs it. */
  chooseManager(project: string, id: string): void;
  /** Turns a project's auto-start on or off at once. */
  projectAutoStart(project: string, on: boolean): void;
  /** Pairs with the project's managing environment, at the address `managedBy` names, by the code typed. */
  pairManager(project: string): Promise<unknown> | void;
  /** Pairs with a joinable project's managing environment by the code typed, then joins the project. */
  pairAndJoin(project: string): Promise<unknown> | void;
  cancelJoin(): void;
  /** Lists the pairings again, after a read that failed. */
  reloadLinks(): Promise<unknown> | void;
  /** Ends this environment's pairing with another, by its ID, on both sides. */
  forgetEnvironment(environment: string): Promise<unknown> | void;
  /** Lets the paired environment's sessions message sessions here, or stops them. */
  takeMessages(environment: string, on: boolean): void;
  /** Lets the paired environment's sessions start work items here, or stops them. */
  takeWork(environment: string, on: boolean): void;
  /** Makes a file a color scheme's background image, or removes it. */
  setBackground(scheme: BackgroundScheme, file: File): void;
  removeBackground(scheme: BackgroundScheme): Promise<unknown> | void;
  /** Copies a bundled theme into the themes folder, from the select of `scheme`. */
  copyTheme(scheme: BackgroundScheme, id: string): void;
  /** Opens Import VS Code theme…. */
  importTheme(): void;
  /** Asks before deleting a themes folder file, from the select of `scheme`. */
  removeTheme(scheme: BackgroundScheme, theme: ThemeView): void;
  /** A theme dialog's control. */
  themeDialog(action: ThemeDialogAction): Promise<unknown> | void;
  /** Add plugin folder…'s controls. */
  pluginAdd(action: PluginAddAction): Promise<unknown> | void;
  /** Install from GitHub…'s controls. */
  pluginInstall(action: PluginInstallAction): Promise<unknown> | void;
  /** Settings › Plugins' tab or search. */
  pluginBrowse(change: Partial<EditorState['pluginBrowse']>): void;
  /** Add from GitHub…'s controls. */
  pluginRepositoryAdd(action: PluginRepositoryAddAction): Promise<unknown> | void;
  /** A plugin's On switch, which sets `plugins.<id>.off` in the draft. */
  pluginOn(id: string, on: boolean): void;
  /** Detects every harness again, or only `harness`, and shows the result. */
  checkHarnesses(harness?: string): Promise<unknown> | void;
  /** Sets a Models shown switch in the draft, on a model (`models`) or a model provider (`providers`); null removes it. */
  setShown(harness: string, map: 'models' | 'providers', key: string, shown: 'shown' | 'hidden' | null): void;
  /** Sets each path in the draft, or removes it where undefined, as a Model and harness selector writes its keys together. */
  setValues(values: Readonly<Record<string, Json | undefined>>): void;
  /** Keeps the icon every device shows for this environment. */
  setEnvironmentIcon(icon: EnvironmentIcon): void;
  /** Asks the npm registry for a newer version now. */
  checkUpdate(): Promise<void>;
  /** Asks whether to install `version`. */
  installUpdate(version: string): void;
  /** Opens Connect your process. */
  connectProcess(): void;
  /** Opens Build a plugin…. */
  buildPlugin(): void;
  /** Sets the shown playbook's Model and harness: its harness, model, effort and speed, each it leaves out removed. */
  editPlaybookChoice(choice: ModelPreference): void;
}

const EMPTY_CONFIG = { settings: { path: '', version: null, value: {}, error: null }, harnesses: [], harnessLabels: {}, harnessSettings: {}, templateVariables: [], sourceKinds: [], inUse: {}, enabled: {}, configDir: '' };

function SettingsBar({ state, on }: { state: EditorState | null; on: Handlers }): VNode | null {
  const shown = state === null ? null : bar(state);

  if (shown === null || !shown.shown) return null;

  return (
    <div class="settings-bar">
      <div class="settings-bar-text">
        <span class="settings-status">{shown.status}</span>
        {shown.warning === null ? null : <span class="settings-warning">{shown.warning}</span>}
        {shown.warnings.map((warning) => (
          <span class="settings-warning">{warning}</span>
        ))}
        {shown.errors.map((error) => (
          <span class="settings-error">{error}</span>
        ))}
      </div>
      {shown.buttons ? (
        <div class="settings-bar-buttons">
          <button type="button" class="dialog-button danger" data-tip={t('settings.discard.tip')} disabled={!shown.canDiscard} onClick={on.discard}>
            {t('settings.discard.label')}
          </button>
          <button type="button" class="dialog-button primary" data-tip={t('settings.save.tip')} disabled={!shown.canSave} onClick={(event) => showWorking(event.currentTarget, on.save)}>
            {t('common.save.label')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Settings sidebar header in `.side-head`: on a phone, inside a group, Back up its lists; then the title, naming the environment Settings edits
 * while the page reaches two or more. The Settings index has no Back: the bottom bar's Work, or the icon strip outside a phone, leads back.
 */
export function renderSettingsSideHead(state: EditorState | null, view: View, on: Handlers): VNode {
  return (
    <div class="settings-head settings-side-head" data-drill={view.drill} data-depth={view.navPath.length}>
      {view.navPath.length > 0 ? (
        <button type="button" class="icon settings-back" aria-label={t('settings.allSettings.label')} data-tip={t('settings.allSettings.label')} onClick={on.back}>
          <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
        </button>
      ) : null}
      {/* Focusable, so the focus has a place while the index reads the settings. */}
      <h1 id="settings-title" class="settings-title" tabIndex={-1}>
        {t('settings.window.label')}
        <EnvironmentLabel state={state} />
      </h1>
    </div>
  );
}

/** Settings navigation list in `.side` (`#list`), with the Save/Discard bar at the bottom on a phone when showing the nav list. */
export function renderSettingsSideNav(state: EditorState | null, view: View, on: Handlers, showBar: boolean): VNode {
  return (
    <SideNav label={t('settings.pages.label')} foot={showBar ? <SettingsBar state={state} on={on} /> : null}>
      {state === null ? (
        view.error !== null ? <p class="settings-message settings-nav-message">{view.error}</p> : <DelayedRead class="settings-message settings-nav-message">{t('settings.reading.status')}</DelayedRead>
      ) : (
        <Nav state={state} view={view} on={on} />
      )}
    </SideNav>
  );
}

/** The environment Settings edits, after its title, while the page reaches two or more environments. */
function EnvironmentLabel({ state }: { state: EditorState | null }) {
  const environment = state?.environmentLabel() ?? null;

  return environment === null ? null : <span class="settings-title-environment">{` · ${environment}`}</span>;
}

/**
 * Settings main pane header in `#head`: on a phone Back to the Settings index; then on a project's page the project's tile and name, and on This
 * environment's its icon and name, on a phone the tile or icon alone; then the page title, with what the page is for behind an info icon.
 * Outside a phone the index shows beside it.
 */
export function renderSettingsMainHead(state: EditorState | null, view: View, on: Handlers): VNode {
  return (
    <div class="settings-head settings-main-head" data-drill={view.drill} data-depth={view.navPath.length}>
      <button type="button" class={`icon settings-back${state !== null && pageView(state).back === true ? ' shown' : ''}`} aria-label={t('settings.allSettings.label')} data-tip={t('settings.allSettings.label')} onClick={on.back}>
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      <PageTitle state={state} view={view} />
    </div>
  );
}

/** The page's title in its bar: a project's page's project, or This environment's machine, first, then the page's name and the info icon of what it is for. */
function PageTitle({ state, view }: { state: EditorState | null; view: View }) {
  const page = state === null ? null : pageView(state);
  const look = state !== null && projectPage(state) ? projectLook(state, state.project!) : null;
  const machine = state !== null && view.machine !== null && pageOf(state, state.page)?.category === 'environment' ? shownMachine(state, view.machine()) : null;
  const crumb = look !== null ? { name: look.name, icon: <ProjectTile project={look} size="menu" /> } : machine === null ? null : { name: machine.name, icon: <MachineIcon icon={machine.icon} /> };

  return (
    <>
      {crumb === null ? null : (
        <span class="settings-crumb">
          {/* The icon says the name in its tooltip, as it stands alone on a phone; the name's own tooltip shows it while it is cut off. */}
          <span class="settings-crumb-icon" data-tip={crumb.name}>
            {crumb.icon}
          </span>
          <span class="settings-crumb-name" data-tip={crumb.name}>
            {crumb.name}
          </span>
          <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
        </span>
      )}
      <span class="settings-title">{page?.title ?? t('settings.window.label')}</span>
      {page?.lede == null ? null : (
        <HelpTip id="settings-page-lede" label={page.title}>
          {page.lede}
        </HelpTip>
      )}
    </>
  );
}

/** Settings main pane body in `#panel`: the active Settings page and the Save/Discard bar. */
export function renderSettingsMainBody(state: EditorState | null, view: View, on: Handlers, showBar: boolean): VNode {
  const page = state === null ? null : pageView(state);

  return (
    <div class="settings-main" data-drill={view.drill} data-depth={view.navPath.length}>
      <div class="settings-page">
        <div class="settings-page-inner">
          {page === null ? (
            view.error !== null ? <p class="settings-message">{view.error}</p> : <DelayedRead class="settings-message">{t('settings.reading.status')}</DelayedRead>
          ) : (
            <Page key={state!.page} state={state!} page={page} view={view} on={on} />
          )}
        </div>
      </div>
      {showBar ? <SettingsBar state={state} on={on} /> : null}
    </div>
  );
}

/** Settings confirmation modal (`AskDialog`) rendered into `#settings` above the panes. */
export function renderSettingsAsk(view: View, on: Handlers): VNode | null {
  return view.ask !== null ? <AskDialog ask={view.ask} on={on} /> : view.remote.pairing !== null ? <PairDialog remote={view.remote} on={on} /> : view.themeDialog !== null ? <ThemeDialogView dialog={view.themeDialog} on={on.themeDialog} /> : view.pluginAdd !== null ? <PluginAddView dialog={view.pluginAdd} on={on.pluginAdd} /> : view.pluginInstall !== null ? <PluginInstallView dialog={view.pluginInstall} on={on.pluginInstall} /> : view.pluginRepositoryAdd !== null ? <PluginRepositoryAddView dialog={view.pluginRepositoryAdd} on={on.pluginRepositoryAdd} /> : null;
}

/** Settings standalone dialog (used by unit tests without the page shell): header, navigation and page side by side, and bar under both. */
export function renderSettings(state: EditorState | null, view: View, on: Handlers): VNode {
  const page = state === null ? null : pageView(state);
  const shown = bar(state ?? new EditorState(EMPTY_CONFIG));

  return (
    // A press on the backdrop, not on the dialog, closes Settings as Close does.
    <div class="settings-backdrop" onClick={(event) => event.target === event.currentTarget && on.close()}>
      <div class="settings" data-drill={view.drill} data-depth={view.navPath.length} role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div class="settings-head">
          <button type="button" class={`icon settings-back${page?.back === true ? ' shown' : ''}`} aria-label={t('settings.allSettings.label')} data-tip={t('settings.allSettings.label')} onClick={on.back}>
            <span class="codicon codicon-chevron-left" aria-hidden="true"></span>
          </button>
          <h1 id="settings-title" class="settings-title">
            {t('settings.window.label')}
            <EnvironmentLabel state={state} />
          </h1>
          <button type="button" class="icon settings-close" aria-label={t('settings.close.label')} data-tip={t('settings.close.label')} onClick={on.close}>
            <span class="codicon codicon-close" aria-hidden="true"></span>
          </button>
        </div>
        <div class="settings-body">
          <nav class="settings-nav" aria-label={t('settings.pages.label')}>
            {state === null ? (
              view.error !== null ? <p class="settings-message settings-nav-message">{view.error}</p> : <DelayedRead class="settings-message settings-nav-message">{t('settings.reading.status')}</DelayedRead>
            ) : (
              <Nav state={state} view={view} on={on} />
            )}
          </nav>
          <div class="settings-page">
            <div class="settings-head settings-main-head">
              <PageTitle state={state} view={view} />
            </div>
            <div class="settings-page-inner">
              {page === null ? (
                view.error !== null ? <p class="settings-message">{view.error}</p> : <DelayedRead class="settings-message">{t('settings.reading.status')}</DelayedRead>
              ) : (
                <Page key={state!.page} state={state!} page={page} view={view} on={on} />
              )}
            </div>
          </div>
        </div>
        {state === null || !shown.shown ? null : <SettingsBar state={state} on={on} />}
        {renderSettingsAsk(view, on)}
      </div>
    </div>
  );
}

/**
 * A project as its tile draws it, from the settings being edited, so the tile shows an edit before it is saved; on a paired device, which reads
 * no `projects`, as the list draws it.
 */
function projectLook(state: EditorState, key: string): ProjectLook {
  const entry = getAt(state.value ?? undefined, `projects.${key}`);

  if (!isObject(entry)) {
    return state.listedProject(key) ?? { key, name: key };
  }

  const { name, color, abbreviation } = entry;

  return { key, name: typeof name === 'string' && name !== '' ? name : key, ...(typeof color === 'string' ? { color } : {}), ...(typeof abbreviation === 'string' ? { abbreviation: tileLetter(abbreviation) } : {}) };
}

/**
 * The project picker heading the project's pages, a quiet chip like the work list's range and Projects: the project Settings edits, with its
 * tile, its name and a chevron, opening a menu of the projects it offers and, on this computer, New project…. On a paired device with one
 * project, the project's tile and name alone; with none, the section's name.
 */
function ProjectPicker({ state, on }: { state: EditorState; on: Handlers }): VNode {
  const choices = state.projectChoices;
  const picked = state.project;

  if (picked === null) {
    return <h2 class="settings-nav-heading">{t('settings.nav.project.label')}</h2>;
  }

  const look = projectLook(state, picked);
  const name = look.name;

  if (choices.length < 2 && !state.local) {
    return (
      <h2 class="settings-nav-project-name">
        <ProjectTile project={look} size="menu" />
        <span class="quiet-chip-label">{name}</span>
      </h2>
    );
  }

  return (
    <div class="settings-nav-project">
    <MenuButton as="span" anchor="menu-anchor settings-project-anchor" look="quiet" action="settings-project" title={name} name={t('settings.projectShown.label', { name })} menuName={t('settings.nav.project.label')} icon={<ProjectTile project={look} size="menu" />} label={name} menu="project-menu">
      {(close) => [
        choices.map((key) => (
          <MenuRow
            check="radio"
            checked={key === picked}
            data={{ 'data-value': key }}
            lead={<ProjectTile project={projectLook(state, key)} size="menu" />}
            label={projectLook(state, key).name}
            onClick={() => {
              close(true);
              on.pickProject(key);
            }}
          />
        )),
        state.local
          ? [
              <div class="menu-separator" role="separator"></div>,
              <MenuRow
                action="settings-new-project"
                icon="add"
                label={t('settings.addProject.label')}
                onClick={() => {
                  close(true);
                  on.navigate('new-project');
                }}
              />,
            ]
          : null,
      ]}
    </MenuButton>
    </div>
  );
}

/** Whether a group's entries show under it: when the operator opened it, or it holds the page shown, unless the operator closed it. */
export function navOpen(view: View, entry: NavEntry): boolean {
  return !view.collapsed.has(entry.key) && (view.expanded.has(entry.key) || entry.current);
}

/**
 * The navigation: each category's heading over its entries, a group's entries nested under it while it is open. On a phone that drilled into
 * a group, that group's entries alone, under its name, starting with its own page.
 */
function Nav({ state, view, on }: { state: EditorState; view: View; on: Handlers }) {
  const categories = nav(state);
  const inside = view.navPath.length === 0 ? null : navEntry(categories, view.navPath[view.navPath.length - 1]!);

  if (inside !== null) {
    return (
      <div class="settings-nav-category">
        <h2 class="settings-nav-heading">{inside.label}</h2>
        <div class="settings-nav-list">
          {inside.page === undefined ? null : <NavButton entry={{ ...inside, kind: 'item', key: `${inside.key}/page`, label: inside.pageLabel ?? inside.label, current: state.page === inside.page }} open={false} on={on} />}
          {(inside.children ?? []).map((entry) => (
            <NavButton entry={entry} open={false} on={on} />
          ))}
        </div>
      </div>
    );
  }

  return (
    <>
      {categories.map((category) => (
        <div class="settings-nav-category" data-category={category.id}>
          {category.id === 'project' ? <ProjectPicker state={state} on={on} /> : <h2 class="settings-nav-heading">{category.label}</h2>}
          <div class="settings-nav-list">
            {category.entries.map((entry) => (
              <NavRow entry={entry} view={view} on={on} />
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

function NavRow({ entry, view, on }: { entry: NavEntry; view: View; on: Handlers }) {
  if (entry.kind !== 'group') {
    return <NavButton entry={entry} open={false} on={on} />;
  }

  const open = navOpen(view, entry);

  return (
    <>
      <NavButton entry={entry} open={open} on={on} />
      {open ? (
        <div class="settings-nav-children" role="group" aria-label={entry.label}>
          {(entry.children ?? []).map((child) => (
            <NavRow entry={child} view={view} on={on} />
          ))}
        </div>
      ) : null}
    </>
  );
}

function NavButton({ entry, open, on }: { entry: NavEntry; open: boolean; on: Handlers }) {
  const isGroup = entry.kind === 'group';
  // A group is the page shown only when that is its own page; it holds the page shown otherwise.
  const current = isGroup ? entry.page !== undefined && entry.children !== undefined && entry.current && !entry.children.some((child) => child.current) : entry.current;

  return (
    <SideNavEntry
      kind={entry.kind}
      current={current}
      expanded={isGroup ? open : undefined}
      data={{ 'data-key': entry.key, 'data-page': entry.page }}
      onClick={() => (isGroup ? on.openGroup(entry.key) : entry.addSource !== undefined ? on.addSource(entry.addSource) : entry.page !== undefined && on.navigate(entry.page))}
    >
      {isGroup ? <span class={`codicon codicon-chevron-${open ? 'down' : 'right'} settings-nav-twisty`} aria-hidden="true"></span> : null}
      <span class="settings-nav-label">{entry.kind === 'add' ? `+ ${entry.label}` : entry.label}</span>
      {entry.note === undefined ? null : <span class="settings-nav-note">{entry.note}</span>}
      {isGroup && (entry.count ?? 0) > 0 ? (
        <span class="settings-nav-count" aria-label={t('settings.pageCount.label', { count: entry.count! })}>
          {entry.count}
        </span>
      ) : null}
      {entry.dirty ? (
        <span class={`settings-dirty${isGroup ? ' settings-group-mark' : ''}`} data-tip={t('settings.unsavedChanges.status')} aria-label={t('settings.unsavedChanges.status')}>
          ●
        </span>
      ) : null}
      {entry.errors ? (
        <span class={`settings-errors${isGroup ? ' settings-group-mark' : ''}`} data-tip={t('settings.errors.label')} aria-label={t('settings.errors.label')}>
          ⚠
        </span>
      ) : null}
    </SideNavEntry>
  );
}

/**
 * A page: its title, which the bar shows, kept here only for the focus and screen readers; its head's buttons, such as Create; its warnings and
 * the errors that name no field; then its fields, and at its end the removal of its own entry.
 */
function Page({ state, page, view, on }: { state: EditorState; page: PageView; view: View; on: Handlers }) {
  const head = page.buttons.filter((button) => button.danger !== true);

  return (
    <>
      <h2 class="settings-page-heading settings-hidden-text" tabIndex={-1}>
        {page.title}
      </h2>
      {head.length === 0 ? null : (
        <div class="settings-buttons">
          {head.map((button) => (
            <button key={`${state.page} ${button.command}`} type="button" class={`dialog-button${button.primary === true ? ' primary' : ''}`} data-tip={button.tip} disabled={button.disabled} data-command={button.command} onClick={(event) => showWorking(event.currentTarget, () => on.button(button))}>
              {button.label}
            </button>
          ))}
        </div>
      )}
      {page.notes.map((note) => (
        <p class="settings-note">{note}</p>
      ))}
      {page.errors.map((error) => (
        <p class="settings-error" role="alert">
          {error}
        </p>
      ))}
      {page.message === null ? null : page.reading === true ? <DelayedRead class="settings-message">{page.message}</DelayedRead> : <p class="settings-message">{page.message}</p>}
      {page.newName === undefined ? null : <NameFields names={page.newName} on={on} />}
      {page.table === undefined ? null : <Table table={page.table} on={on} />}
      {page.sections.map((section) => (
        <SectionBlock state={state} section={section} view={view} on={on} />
      ))}
      {page.buttons.some((button) => button.danger === true) ? (
        <div class="settings-page-end">
          {page.buttons.filter((button) => button.danger === true).map((button) => (
            <button key={`${state.page} ${button.command}`} type="button" class="dialog-button danger" data-tip={button.tip} disabled={button.disabled} data-command={button.command} onClick={(event) => showWorking(event.currentTarget, () => on.button(button))}>
              {button.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

/**
 * New project's Join: each project another environment runs, its key and managing machine, and Join, which names that machine as its manager.
 * While this environment is not paired with that machine, Join opens the code that pairs them in the row, and Pair and join does both.
 */
function JoinBlock({ state, links, on }: { state: EditorState; links: LinkState; on: Handlers }) {
  return (
    <>
      {joinable(state).map((one) => (
        <div class="settings-row join-row" data-key={one.key}>
          <div class="join-row-text">
            <span class="settings-label">{one.name}</span>
            <span class="settings-help">
              <WithCode text={t('settings.join.managedBy.label', { key: one.key, machine: one.machine })} />
            </span>
          </div>
          {links.joining === one.key ? (
            <div class="join-row-pair">
              <CodeEntry label={codeFrom(one.machine)} value={links.typed[one.key] ?? ''} busy={links.busy} go={t('settings.pairAndJoin.label')} type={(text) => on.typeLinkCode(one.key, text)} press={() => on.pairAndJoin(one.key)} cancel={on.cancelJoin} />
              <ErrorLine error={links.error} />
            </div>
          ) : (
            <button type="button" class="dialog-button" data-action="join-project" disabled={links.busy} onClick={(event) => showWorking(event.currentTarget, () => on.button({ command: 'join-project', label: t('settings.join.label'), argument: one.key }))}>
              {t('settings.join.label')}
            </button>
          )}
          <ErrorLine error={state.copyError(one.key)} />
        </div>
      ))}
    </>
  );
}

/** The machine as This environment names it: by its tailnet name where Settings knows it, since a page at a loopback address names it "This computer". */
const shownMachine = (state: EditorState, machine: Machine): Machine => {
  const address = state.config.environment?.address ?? null;

  return address === null ? machine : { ...machine, name: environmentName({ address }) };
};

function SectionBlock({ state, section, view, on }: { state: EditorState; section: SectionView; view: View; on: Handlers }) {
  if (section.block === 'harness' || section.block === 'harness-head') {
    return (
      <section class="settings-section">
        {section.block === 'harness' ? <HarnessCard state={state} section={section} view={view} on={on} compact={isPhone() && state.page === HARNESSES_PAGE} /> : <div class="settings-card"><HarnessHead state={state} section={section} view={view} on={on} /></div>}
      </section>
    );
  }

  // The themes block draws its own rows.
  const rows = section.block === 'themes' ? [] : <FieldRows state={state} fields={section.fields} view={view} on={on} />;

  // Settings › Plugins draws its own cards, the trust notice among them.
  if (section.block === 'plugins') {
    return (
      <section class="settings-section">
        <PluginsBlock state={state} on={on} />
      </section>
    );
  }

  // Each background image has a card of its own, with its fields as sliders.
  if (section.block === 'background') {
    return (
      <section class="settings-section">
        <h3 class="settings-section-heading">{section.heading}</h3>
        <BackgroundBlock state={state} background={view.background} fields={section.fields} on={on} />
      </section>
    );
  }

  if (!section.advanced) {
    return (
      <section class="settings-section">
        {section.heading === '' ? null : <h3 class="settings-section-heading">{section.heading}</h3>}
        <div class="settings-card">
          {rows}
          {section.block === 'devices' ? <DevicesBlock remote={view.remote} setUp={state.config.environment !== undefined && (state.config.environment.address === null || state.config.environment.unserved !== null)} relays={(view.links.view?.paired.length ?? 0) > 0} on={on} /> : null}
          {section.block === 'links' ? <LinksBlock links={view.links} on={on} /> : null}
          {section.block === 'project-identity' && section.project !== undefined ? <ProjectIdentityBlock state={state} links={view.links} project={section.project} on={on} /> : null}
          {section.block === 'project-auto-start' && section.project !== undefined ? <ProjectAutoStartRow state={state} project={section.project} on={on} /> : null}
          {section.block === 'join' ? <JoinBlock state={state} links={view.links} on={on} /> : null}
          {section.block === 'environment' ? <EnvironmentBlock machine={view.machine === null ? null : shownMachine(state, view.machine())} build={view.build()} environment={state.config.environment} error={view.machineError} choose={on.setEnvironmentIcon} /> : null}
          {section.block === 'connect-process' ? <ConnectProcessBlock on={on} /> : null}
          {section.block === 'updates' ? <UpdatesBlock update={state.config.environment?.update} checking={view.checkingUpdate} on={on} /> : null}
          {section.block === 'file' ? <FileBlock state={state} /> : null}
          {section.block === 'browser' ? <BrowserBlock state={state} local={state.local} /> : null}
          {section.block === 'repos' ? <ReposBlock state={state} on={on} /> : null}
          {section.block === 'plugin-listing' ? <PluginListingBlock state={state} on={on} /> : null}
          {section.block === 'themes' ? <ThemesBlock state={state} fields={section.fields} view={view} on={on} /> : null}
        </div>
      </section>
    );
  }

  const key = `${state.page}/${section.heading}`;

  // A new error inside a collapsed Advanced section opens it; the operator can close it again.
  for (const field of section.fields) {
    if (field.errors.length > 0 && !view.erred.has(field.field.path)) {
      view.opened.add(key);
    }
  }

  for (const field of section.fields) {
    if (field.errors.length > 0) {
      view.erred.add(field.field.path);
    } else {
      view.erred.delete(field.field.path);
    }
  }

  const open = view.opened.has(key);

  return (
    <section class="settings-section advanced">
      <h3 class="settings-section-heading">
        <button type="button" class="settings-toggle" aria-expanded={open} onClick={() => on.toggleSection(key)}>
          <span class={`codicon codicon-chevron-${open ? 'down' : 'right'}`} aria-hidden="true"></span>
          <span class="settings-toggle-label">{section.heading}</span>
          {open ? null : <span class="settings-toggle-summary">{section.summary}</span>}
        </button>
      </h3>
      {open ? <div class="settings-card">{rows}</div> : null}
    </section>
  );
}

/** Asks before closing over unsaved changes: Save closes once the file holds them, Discard closes, and Keep editing stays. */
function AskDialog({ ask, on }: { ask: Ask; on: Handlers }) {
  if (ask.kind === 'remove-project') {
    return (
      <Confirm title={t('settings.removeProject.question', { name: ask.name })} titleId="settings-ask-title" backdrop="settings-ask" go={t('common.remove.label')} action="remove-project-confirm" danger busy={ask.busy} error={ask.error} onGo={() => on.answer('remove-project')} onKeep={() => on.answer('keep')}>
        <p class="dialog-detail">{t('settings.removeProject.note')}{ask.saves ? ` ${t('settings.otherChangesSaved.note')}` : ''}</p>
      </Confirm>
    );
  }

  if (ask.kind === 'manager') {
    return (
      <Confirm title={t('settings.makeManager.question', { name: ask.name })} titleId="settings-ask-title" backdrop="settings-ask" go={t('settings.makeManager.label')} action="manager-confirm" busy={ask.busy} error={ask.error} onGo={() => on.answer('manager')} onKeep={() => on.answer('keep')}>
        <p class="dialog-detail">
          {t('settings.makeManager.note', { name: ask.name, project: ask.project })}
        </p>
        {ask.takes ? <p class="dialog-detail">{t('settings.makeManager.autoStartOff.note', { project: ask.project, name: ask.name })}</p> : null}
        {ask.unreached === null ? null : <p class="dialog-detail settings-note">{t('settings.makeManager.unreached.note', { unreached: ask.unreached, project: ask.project })}</p>}
      </Confirm>
    );
  }

  if (ask.kind === 'remove-plugin') {
    return (
      <Confirm title={t('settings.removePlugin.question', { name: ask.name })} titleId="settings-ask-title" backdrop="settings-ask" go={t('common.remove.label')} action="remove-plugin-confirm" danger onGo={() => on.answer('remove-plugin')} onKeep={() => on.answer('keep')}>
        <p class="dialog-detail">
          {ask.release ? t('settings.removePlugin.release.note') : t('settings.removePlugin.folder.note')}
        </p>
      </Confirm>
    );
  }

  if (ask.kind === 'rename') {
    return (
      <ModalFrame
        title={t('settings.renameKey.label', { key: ask.from })}
        titleId="settings-ask-title"
        dismiss={() => on.answer('keep')}
        escape={() => on.answer('keep')}
        backdrop="settings-ask"
        role="dialog"
        buttons={
          <>
            <button type="button" class="dialog-button" data-dismiss onClick={() => on.answer('keep')}>
              {t('common.cancel.label')}
            </button>
            <button type="button" class="dialog-button primary" data-action="rename-project-confirm" disabled={ask.busy || ask.to.trim() === ''} onClick={(event) => showWorking(event.currentTarget, () => on.answer('rename'))}>
              {t('common.rename.label')}
            </button>
          </>
        }
      >
        <p class="dialog-detail">{t('settings.renameKey.note')}{ask.saves ? ` ${t('settings.otherChangesSaved.note')}` : ''}</p>
        <div class="dialog-field">
          <label class="dialog-label" for="settings-rename-key">
            {t('settings.renameKey.newKey.label')}
          </label>
          <input type="text" id="settings-rename-key" class="dialog-input" data-action="rename-project-key" value={ask.to} placeholder={ask.from} autocomplete="off" spellcheck={false} onInput={(event) => on.renameTyped(event.currentTarget.value)} />
          {ask.error === null ? null : (
            <p class="dialog-error" role="alert">
              {ask.error}
            </p>
          )}
        </div>
      </ModalFrame>
    );
  }

  if (ask.kind === 'sign-out') {
    return (
      <Confirm title={t('settings.signOut.question', { name: ask.name })} titleId="settings-ask-title" backdrop="settings-ask" go={t('settings.signOut.label')} action="sign-out-confirm" danger busy={ask.busy} onGo={() => on.answer('sign-out')} onKeep={() => on.answer('keep')}>
        <p class="dialog-detail">
          {t('settings.signOut.autoPairing.note', { via: ask.via })}
        </p>
      </Confirm>
    );
  }

  if (ask.kind === 'delete') {
    return (
      <Confirm title={t('settings.removePlaybook.question', { name: ask.name })} titleId="settings-ask-title" backdrop="settings-ask" go={t('common.remove.label')} danger onGo={() => on.answer('delete')} onKeep={() => on.answer('keep')}>
        <p class="dialog-detail">{ask.detail}</p>
      </Confirm>
    );
  }

  return (
    <ModalFrame
      title={t('settings.saveChanges.question')}
      titleId="settings-ask-title"
      dismiss={() => on.answer('keep')}
      escape={() => on.answer('keep')}
      backdrop="settings-ask"
      role="alertdialog"
      buttons={
        <>
          <button type="button" class="dialog-button danger" disabled={ask.busy} onClick={() => on.answer('discard')}>
            {t('settings.discard.label')}
          </button>
          <button type="button" class="dialog-button" data-dismiss disabled={ask.busy} onClick={() => on.answer('keep')}>
            {t('settings.keepEditing.label')}
          </button>
          <button type="button" class="dialog-button primary" disabled={ask.busy} onClick={(event) => showWorking(event.currentTarget, () => on.answer('save'))}>
            {t('common.save.label')}
          </button>
        </>
      }
    >
      <p class="dialog-detail">{t('settings.saveChanges.note')}</p>
    </ModalFrame>
  );
}
