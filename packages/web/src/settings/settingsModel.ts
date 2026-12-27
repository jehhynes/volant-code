import { PROJECT_ENTRY_KEY } from '@volant/domain/settings/settings';
import { type AddedPlugin, type EditorConfig, type Issue, type Json, type JsonObject, type IndexPlugin, type PluginUpdate, type ReleaseInspection, clone } from '@volant/shared/routes/settingsRoutes';
import { isObject, SEGMENT, withoutEmptyHarnesses } from './fields.js';
import { ADVANCED } from './pages/advanced.js';
import { APPEARANCE } from './pages/appearance.js';
import { DEVICES } from './pages/devices.js';
import { DISPLAY } from './pages/display.js';
import { ENVIRONMENT } from './pages/environment.js';
import { EMBEDDED_BROWSER } from './pages/embeddedBrowser.js';
import { HARNESSES, type HarnessesView, NO_HARNESSES } from './pages/harnesses.js';
import { type NewPlaybook, type PlaybookFields, emptyNewPlaybook, PLAYBOOKS, readPlaybook } from './pages/playbooks.js';
import { PROJECTS, type ProjectJoin, type ProjectRunner } from './pages/projects.js';
import { REPOS } from './pages/repos.js';
import { SCHEDULES } from './pages/schedules.js';
import { SESSIONS } from './pages/sessions.js';
import { SOURCES } from './pages/sources.js';
import { PLUGINS } from './pages/plugins.js';
import { TRIAGE } from './pages/triage.js';
import { type Category, elsewhereErrors, type NamePart, type NavCategory, type PageView, type SettingsPage, named, pageOf } from './settingsPage.js';
import type { ProjectLook } from '../list/listState.js';

/** The settings pages, in the navigation's order. */
const SETTINGS_PAGES: readonly SettingsPage[] = [
  ENVIRONMENT,
  DEVICES,
  ADVANCED,
  PROJECTS,
  REPOS,
  SOURCES,
  PLAYBOOKS,
  SCHEDULES,
  SESSIONS,
  HARNESSES,
  TRIAGE,
  PLUGINS,
  DISPLAY,
  APPEARANCE,
  EMBEDDED_BROWSER,
];

/** Pages hidden on linked/paired devices (`!local`). */
const LOCAL_ONLY_PAGES: ReadonlySet<string> = new Set(['projects', 'devices', 'advanced']);

export class EditorState {
  readonly local: boolean;
  readonly pages: readonly SettingsPage[];
  /** The page shown; Settings opens on the project's General page (`generalPage`) once the settings are read. */
  page = 'sessions';
  /** The unsaved settings.json, or null when there are no unsaved changes. */
  draft: JsonObject | null = null;
  /** The file version the draft started from, null for a missing file. */
  draftVersion: string | null = null;
  /** The config folder the draft started from, null without a draft. */
  draftConfigDir: string | null = null;
  /** The last check's errors and warnings for the whole draft, each at its settings path. */
  issues: readonly Issue[] = [];
  /** A refused save's errors, or null after a save the check errors stopped; shown in the bar until the next edit, discard or successful save. */
  barErrors: string[] | null = [];
  saving = false;
  /** Whether a save succeeded since Settings opened, so the bar says Saved only after one. */
  saved = false;
  /** Models and harnesses' detection results, read from the server, and what the page did with them. */
  harnessStatus: HarnessesView = NO_HARNESSES();
  /** Each pinned plugin's update check, by ID, read as its page or Settings › Plugins opens. */
  pluginUpdates = new Map<string, PluginUpdate>();
  /** The plugin index's entries, read as Settings › Plugins opens on this computer's page; null until read, or where it failed, and why. */
  pluginIndex: readonly IndexPlugin[] | null = null;
  pluginIndexError: string | null = null;
  /** Browse's added repositories (settings.json's `pluginRepositories`), as this environment's gh reads them; null until read. */
  pluginAdded: readonly AddedPlugin[] | null = null;
  pluginAddedError: string | null = null;
  /** Settings › Plugins' tab and search, kept while its listing pages show. */
  pluginBrowse: { tab: 'installed' | 'browse'; search: string } = { tab: 'installed', search: '' };
  /** A listing page's look at its release: the inspection staged for Install…, while it reads, or why it failed. */
  pluginListing: { key: string; inspection: ReleaseInspection | null; busy: boolean; error: string | null } | null = null;
  /** The name typed and kind chosen on the New source page, empty for the first kind. */
  newSource = { name: '', kind: '' };

  constructor(public config: EditorConfig, local = true) {
    this.local = local;
    this.pages = local ? SETTINGS_PAGES : SETTINGS_PAGES.filter((entry) => !LOCAL_ONLY_PAGES.has(entry.key));
  }

  /** The playbook being created on the New playbook page. */
  newPlaybook: NewPlaybook = emptyNewPlaybook();

  /** A playbook's entry as the file holds it. */
  fileEntry(name: string): Json | undefined {
    const playbooks = isObject(this.config.settings.value) ? this.config.settings.value['playbooks'] : undefined;

    return isObject(playbooks) && Object.hasOwn(playbooks, name) ? playbooks[name] : undefined;
  }

  /** The name typed on the New schedule page. */
  newSchedule = { name: '' };

  private names(section: string): string[] {
    const entries = this.value?.[section];

    return isObject(entries) ? Object.keys(entries) : [];
  }

  /** The key typed on the New project page. */
  newProject = { name: '' };

  /** The projects other environments the page reaches run, which the New project page offers to join. */
  catalog: () => readonly ProjectJoin[] = () => [];

  /** The other environments the page reaches that run a project. */
  runners: (project: string) => readonly ProjectRunner[] = () => [];

  /** What a project's pages say of the last copy of its settings into the draft, or why that or turning its sources on failed, until the draft is saved or dropped. */
  copied: { readonly key: string; readonly notes: readonly string[] } | { readonly key: string; readonly error: string } | null = null;

  copyNotes(project: string | null): string[] {
    return this.copied !== null && this.copied.key === project && 'notes' in this.copied ? [...this.copied.notes] : [];
  }

  copyError(project: string): string | null {
    return this.copied !== null && this.copied.key === project && 'error' in this.copied ? this.copied.error : null;
  }

  /** The projects the list shows, in the selector's order. */
  shownProjects: () => readonly string[] = () => [];

  /** The name of the environment the page serves while the page reaches two or more, which Settings' title names; null with one. */
  environmentLabel: () => string | null = () => null;

  /** A project the list shows, as its tile draws it, for a page whose settings name no projects, as a paired device's. */
  listedProject: (key: string) => ProjectLook | null = () => null;

  /** The project the operator picked in Settings' project picker, kept while Settings is in memory; null before a pick. */
  picked: string | null = null;

  /**
   * The projects Settings' picker offers: on this computer, every one the settings being edited name, whatever the list's filter shows; on a
   * paired device, which reads no `projects`, those the list shows.
   */
  get projectChoices(): string[] {
    return this.local ? this.projectKeys : [...this.shownProjects()];
  }

  /** The one project Settings edits: the picked one while it is offered, else the first the list shows, else the first offered; null with none. */
  get project(): string | null {
    const choices = this.projectChoices;

    return this.picked !== null && choices.includes(this.picked) ? this.picked : (this.shownProjects().find((key) => choices.includes(key)) ?? choices[0] ?? null);
  }

  /** Whether `page` exists in the settings being edited: an entry's page while its entry does, and any page of no entry. */
  holds(page: string): boolean {
    const entries: Array<[string, () => readonly string[]]> = [
      ['project:', () => this.projectKeys],
      ['source:', () => this.sourceNames],
      ['schedule:', () => this.scheduleNames],
      ['playbook:', () => this.playbookNames],
      ['namespace:', () => this.namespaces],
    ];

    return entries.every(([prefix, names]) => {
      const name = named(page, prefix);

      return name === null || names().includes(name);
    });
  }

  /** Whether an entry belongs to the project Settings edits; one that names no project, or any entry with no project edited, does. */
  inEdited(entry: Json | undefined): boolean {
    const project = this.project;
    const named = isObject(entry) ? entry[PROJECT_ENTRY_KEY] : undefined;

    return project === null || typeof named !== 'string' || named === project;
  }

  /** `entry` with the project a new source, repository, playbook or schedule belongs to: the one Settings edits. */
  inProject<T extends JsonObject>(entry: T): T {
    const project = this.project;

    return project === null ? entry : { [PROJECT_ENTRY_KEY]: project, ...entry };
  }

  /** The names of a section's entries that belong to the project Settings edits, in file order. */
  private edited(section: string): string[] {
    const entries = this.value?.[section];

    return isObject(entries) ? Object.keys(entries).filter((name) => this.inEdited(entries[name])) : [];
  }

  /** The project keys in the settings being edited, in file order. */
  get projectKeys(): string[] {
    // A key the file holds in another form is fixed in the file, as its error says, and has no page.
    return this.names('projects').filter((key) => SEGMENT.test(key));
  }

  /** The schedule names of the project Settings edits, in file order. */
  get scheduleNames(): string[] {
    return this.edited('schedules');
  }

  entryNameError(section: string, name: string): string | null {
    if (!SEGMENT.test(name)) {
      return 'The name must be lowercase letters, digits and hyphens.';
    }

    return this.entryError(section, name);
  }

  /** Why `name` cannot be a new entry of `section`, a settings section of named entries such as `schedules`, or null. */
  entryError(section: string, name: string): string | null {
    const kind = section.slice(0, -1);
    const value = this.value;
    const entries = value?.[section];

    if (value === null || (entries !== undefined && !isObject(entries))) {
      return `settings.json must hold an object with a ${section} object.`;
    }

    return entries !== undefined && Object.hasOwn(entries, name) ? `A ${kind} named ${name} already exists.` : null;
  }

  /**
   * Whether the errors at each path, and under it, wait: true for an entry just added and for a field while it is typed in, false once the
   * operator leaves that field or presses Create on a New page, whose page key stands for its name. The longest path an error is at decides.
   */
  private readonly held = new Map<string, boolean>();
  /** The field being typed in, whose errors show once the operator leaves it. */
  private typing: string | null = null;

  /** Holds back the errors at `path`, as of an entry just added. */
  hold(path: string): void {
    this.held.set(path, true);
  }

  /** Shows the errors at `path`, as of a New page's name when Create is pressed. */
  show(path: string): void {
    this.held.set(path, false);
  }

  /** Holds back the errors of the field at `path` while the operator types in it; one that shows an error, or was left before, stays live. */
  typed(path: string): void {
    // Typing in another field leaves the one before.
    if (this.typing !== path) this.left();
    if (this.held.get(path) !== false && !this.errors.some((issue) => issue.path === path)) this.held.set(path, true);
    this.typing = path;
  }

  /** The operator left the field typed in, so its errors show; false when none was typed in. */
  left(): boolean {
    if (this.typing === null) return false;
    this.held.set(this.typing, false);
    this.typing = null;
    return true;
  }

  /** Shows every error, as Save does. */
  showAll(): void {
    this.held.clear();
    this.typing = null;
  }

  /** Whether the errors at `path` wait; `unset` when no path at or above it says, as for a New page's name before it is left. */
  waits(path: string, unset = false): boolean {
    const keys = [...this.held.keys()].filter((key) => path === key || path.startsWith(`${key}.`) || path.startsWith(`${key}[`));
    const longest = keys.sort((a, b) => b.length - a.length)[0];

    return longest === undefined ? unset : this.held.get(longest)!;
  }

  /** The last check's errors that show: none of an entry just added or a field being typed in, until the field is left or Save is pressed. */
  get errors(): Issue[] {
    return this.issues.filter((issue) => issue.scope !== 'warning' && !this.waits(issue.path));
  }

  /** The last check's warnings, which the bar lists; a repository's base warning shows under its row, and a plugin's on its page, instead. */
  get warnings(): string[] {
    return this.issues.filter((issue) => issue.scope === 'warning' && !/^repos\[\d+\]\.base$/.test(issue.path) && !issue.path.startsWith('plugins.')).map((issue) => issue.message);
  }

  /** The check errors that belong to no playbook in the draft, which the settings pages place. */
  get settingsErrors(): Issue[] {
    const paths = this.playbookNames.map((name) => `playbooks.${name}`);

    return this.errors.filter((issue) => issue.scope !== 'playbook' || !paths.some((path) => issue.path === path || issue.path.startsWith(`${path}.`)));
  }

  /** The playbook names of the project Settings edits, sorted. */
  get playbookNames(): string[] {
    return this.edited('playbooks').sort(ordinal);
  }

  playbookEntry(name: string): Json | undefined {
    const playbooks = this.value?.['playbooks'];

    return isObject(playbooks) && Object.hasOwn(playbooks, name) ? playbooks[name] : undefined;
  }

  hasPlaybook(name: string): boolean {
    return this.playbookEntry(name) !== undefined;
  }

  /** A playbook's fields, or null when it is absent or its entry cannot be read. */
  playbookValue(name: string): PlaybookFields | null {
    return readPlaybook(this.playbookEntry(name)).fields;
  }

  /** The namespaces of the playbooks, sorted. */
  get namespaces(): string[] {
    return [...new Set(this.playbookNames.map((name) => name.split(':')[0]!))];
  }

  /** The source names of the project Settings edits, in file order. */
  get sourceNames(): string[] {
    return this.edited('sources');
  }

  /** The settings being edited: the draft, else the file's object, else null when the file holds no object. */
  get value(): JsonObject | null {
    return this.draft ?? (isObject(this.config.settings.value) ? this.config.settings.value : null);
  }

  /** Replaces the draft; the first change records the file version it starts from. */
  setDraft(value: JsonObject): void {
    if (this.draft === null) {
      this.draftVersion = this.config.settings.version;
      this.draftConfigDir = this.config.configDir;
    }

    this.draft = value;
  }

  dropDraft(): void {
    this.showAll();
    this.copied = null;
    this.draft = null;
    this.draftVersion = null;
    this.draftConfigDir = null;
  }

  /** Whether the draft differs from the file; a harness's object that a cleared field left empty is no change. */
  get dirty(): boolean {
    const file = this.config.settings.value;

    return this.draft !== null && JSON.stringify(withoutEmptyHarnesses(this.draft)) !== (file === undefined ? 'null' : JSON.stringify(isObject(file) ? withoutEmptyHarnesses(file) : file));
  }

  /** Whether settings.json changed on disk, or the config folder changed, after the draft started, so the server refuses to save the draft. */
  get changedOnDisk(): boolean {
    return this.draft !== null && (this.draftVersion !== this.config.settings.version || this.draftConfigDir !== this.config.configDir);
  }

  /** Takes a successful save of `sent` at `version`; a draft edited since continues from that version. */
  wrote(sent: JsonObject, version: string): void {
    this.saved = true;
    this.config = { ...this.config, settings: { ...this.config.settings, version, value: clone(sent), error: null } };

    if (this.draft !== null && JSON.stringify(this.draft) === JSON.stringify(sent)) {
      this.dropDraft();
    } else if (this.draft !== null) {
      this.draftVersion = version;
    }
  }

  /** Takes the file read again. A draft that matches the old or the new file holds no edit and is dropped; any other draft is kept, so no edit is lost. */
  refresh(config: EditorConfig): void {
    const unchanged = !this.dirty;

    this.config = config;

    if (unchanged || !this.dirty) {
      this.dropDraft();
    }
  }

  /** What the page shows from the file and draft; equal before and after a read that changes nothing there. */
  signature(): string {
    return [this.page, this.config.configDir, JSON.stringify(this.value), this.config.settings.path, this.config.settings.error].join('\n');
  }
}

/** Sorts as .NET's ordinal comparison does, by UTF-16 code unit. */
const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Create on the New page shown: the draft with the new entry and its page, or null when the name is refused, which the page then shows. */
export function createEntry(state: EditorState, value: JsonObject): { value: JsonObject; page: string } | null {
  return pageOf(state, state.page)?.create?.(state, value) ?? null;
}

/** The New page's name, kind or namespace as typed; the name's error shows once the operator leaves it, or presses Create. */
export function typeNewName(state: EditorState, part: NamePart, text: string): void {
  pageOf(state, state.page)?.name?.(state, part, text);

  if (part !== 'kind') state.typed(state.page);
}

/** The navigation: the page's own environment's pages, the pages of the project the picker chooses, the pages for every project, then the app's. */
export function nav(state: EditorState): NavCategory[] {
  return (['This environment', 'Project', 'All projects', 'App'] as const satisfies readonly Category[]).map((label) => ({ label, entries: state.pages.filter((entry) => entry.category === label).flatMap((entry) => entry.entry(state) ?? []) }));
}

/**
 * The project's General page, which Settings opens on and shows after an entry is removed; Repositories on a paired device, which has none, and
 * Sessions while the settings name no project, as when settings.json cannot be read.
 */
export function generalPage(state: EditorState): string {
  const project = state.project;

  return !state.local ? 'repos' : project !== null ? `project:${project}` : 'sessions';
}

/**
 * The page for the project just picked in place of `page`, so a pick never moves elsewhere: General or Repositories stay, a source, playbook or
 * schedule gives way to the new project's first of that list, or its New page with none, and a page of no project stays.
 */
export function pageForProject(state: EditorState, page: string): string {
  const project = state.project;

  if (named(page, 'project:') !== null && project !== null) return `project:${project}`;

  const first = (names: readonly string[], prefix: string, empty: string): string => (named(page, prefix) !== null && !names.includes(named(page, prefix)!) ? (names[0] === undefined ? empty : `${prefix}${names[0]}`) : page);

  if (named(page, 'source:') !== null) return first(state.sourceNames, 'source:', 'new-source');
  if (named(page, 'schedule:') !== null) return first(state.scheduleNames, 'schedule:', 'new-schedule');
  if (named(page, 'playbook:') !== null || named(page, 'namespace:') !== null) return state.holds(page) ? page : (state.playbookNames[0] === undefined ? 'new-playbook' : `playbook:${state.playbookNames[0]}`);

  return page;
}

/**
 * The bar: the file's status, a warning that settings.json changed on disk, settings warnings, the errors of a refused or blocked
 * save, whether Save and Discard show and are enabled, and whether the bar shows at all: only when it has one of these to say.
 */
interface BarView {
  shown: boolean;
  buttons: boolean;
  status: string;
  warning: string | null;
  warnings: readonly string[];
  errors: readonly string[];
  canSave: boolean;
  canDiscard: boolean;
}

export function bar(state: EditorState): BarView {
  const count = state.errors.length;
  const status = state.saving
    ? 'Saving…'
    : state.value === null
      ? 'settings.json cannot be read'
      : [...(state.dirty ? ['Unsaved changes'] : state.saved ? ['Saved'] : []), ...(count === 0 ? [] : [count === 1 ? '1 error' : `${count} errors`])].join(' · ');
  const warning = state.changedOnDisk ? 'settings.json changed on disk, so your changes cannot be saved. Discard them to load it.' : null;

  const buttons = state.dirty || state.changedOnDisk || state.saving;
  // After a Save the check stopped, the errors of pages other than the one shown, which shows its own.
  const errors = state.barErrors ?? elsewhereErrors(state);
  const shown = buttons || status !== '' || warning !== null || state.warnings.length > 0 || errors.length > 0;

  return { shown, buttons, status, warning, warnings: state.warnings, errors, canSave: state.dirty && !state.changedOnDisk && !state.saving, canDiscard: (state.dirty || state.changedOnDisk) && !state.saving };
}

export function pageView(state: EditorState): PageView {
  return (pageOf(state, state.page) ?? SESSIONS).view(state, state.page);
}

/** Whether the page shown belongs to the project Settings edits, so the bar names the project before it: not New project, nor a page for every project. */
export function projectPage(state: EditorState): boolean {
  return state.project !== null && state.page !== 'new-project' && pageOf(state, state.page)?.category === 'Project';
}
