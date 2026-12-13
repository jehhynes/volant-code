import { PROJECT_ENTRY_KEY } from '@volant/domain/settings/settings';
import { type EditorConfig, type Issue, type Json, type JsonObject, clone } from '@volant/shared/routes/settingsRoutes';
import { isObject, SEGMENT, withoutEmptyHarnesses } from './fields.js';
import { ADVANCED } from './pages/advanced.js';
import { APPEARANCE } from './pages/appearance.js';
import { DEVICES } from './pages/devices.js';
import { DISPLAY } from './pages/display.js';
import { EMBEDDED_BROWSER } from './pages/embeddedBrowser.js';
import { HARNESSES, type HarnessesView, NO_HARNESSES } from './pages/harnesses.js';
import { type NewPlaybook, type PlaybookFields, emptyNewPlaybook, PLAYBOOKS, readPlaybook } from './pages/playbooks.js';
import { PROJECTS, type ProjectJoin } from './pages/projects.js';
import { REPOS } from './pages/repos.js';
import { SCHEDULES } from './pages/schedules.js';
import { SESSIONS } from './pages/sessions.js';
import { SOURCES } from './pages/sources.js';
import { TRIAGE } from './pages/triage.js';
import { type Category, type NamePart, type NavCategory, type PageView, type SettingsPage, named, pageOf } from './settingsPage.js';
import type { ProjectLook } from '../list/listState.js';

/** The settings pages, in the navigation's order. */
const SETTINGS_PAGES: readonly SettingsPage[] = [
  PROJECTS,
  REPOS,
  SOURCES,
  PLAYBOOKS,
  SCHEDULES,
  SESSIONS,
  HARNESSES,
  TRIAGE,
  DISPLAY,
  APPEARANCE,
  EMBEDDED_BROWSER,
  DEVICES,
  ADVANCED,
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
  /** A refused save's errors, or the check errors that stopped a save; shown in the bar until the next edit, discard or successful save. */
  barErrors: string[] = [];
  saving = false;
  /** Whether a save succeeded since Settings opened, so the bar says Saved only after one. */
  saved = false;
  /** Harnesses and models' detection results, read from the server, and what the page did with them. */
  harnessStatus: HarnessesView = NO_HARNESSES();
  /** The name typed and kind chosen on the New source page, empty for the first kind, and whether Create was pressed. */
  newSource = { name: '', kind: '', touched: false };

  constructor(public config: EditorConfig, local = true) {
    this.local = local;
    this.pages = local ? SETTINGS_PAGES : SETTINGS_PAGES.filter((entry) => !LOCAL_ONLY_PAGES.has(entry.key));
  }

  /** The playbook being created on the New playbook page; `touched` once Create was pressed, so an empty name shows its error. */
  newPlaybook: NewPlaybook = emptyNewPlaybook();

  /** A playbook's entry as the file holds it. */
  fileEntry(name: string): Json | undefined {
    const playbooks = isObject(this.config.settings.value) ? this.config.settings.value['playbooks'] : undefined;

    return isObject(playbooks) && Object.hasOwn(playbooks, name) ? playbooks[name] : undefined;
  }

  /** The name typed on the New schedule page, and whether Create was pressed, so an empty name shows its error. */
  newSchedule = { name: '', touched: false };

  private names(section: string): string[] {
    const entries = this.value?.[section];

    return isObject(entries) ? Object.keys(entries) : [];
  }

  /** The key typed on the New project page, and whether Create was pressed, so an empty key shows its error. */
  newProject = { name: '', touched: false };

  /** The projects other environments the page reaches run, which the New project page offers to join. */
  catalog: () => readonly ProjectJoin[] = () => [];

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

  /** The last check's errors. */
  get errors(): Issue[] {
    return this.issues.filter((issue) => issue.scope !== 'warning');
  }

  /** The last check's warnings, one for each retired setting the draft still holds; a repository's base warning shows under its row instead. */
  get warnings(): string[] {
    return this.issues.filter((issue) => issue.scope === 'warning' && !/^repos\[\d+\]\.base$/.test(issue.path)).map((issue) => issue.message);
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

/** The New page's name, kind or namespace as typed. */
export function typeNewName(state: EditorState, part: NamePart, text: string): void {
  pageOf(state, state.page)?.name?.(state, part, text);
}

/** The navigation: the pages of the project the picker chooses, then the pages for every project, then the app's own pages. */
export function nav(state: EditorState): NavCategory[] {
  return (['Project', 'All projects', 'App'] as const satisfies readonly Category[]).map((label) => ({ label, entries: state.pages.filter((entry) => entry.category === label).flatMap((entry) => entry.entry(state) ?? []) }));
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
  const shown = buttons || status !== '' || warning !== null || state.warnings.length > 0 || state.barErrors.length > 0;

  return { shown, buttons, status, warning, warnings: state.warnings, errors: state.barErrors, canSave: state.dirty && !state.changedOnDisk && !state.saving, canDiscard: (state.dirty || state.changedOnDisk) && !state.saving };
}

export function pageView(state: EditorState): PageView {
  return (pageOf(state, state.page) ?? SESSIONS).view(state, state.page);
}

/** Whether the page shown belongs to the project Settings edits, so the bar names the project before it: not New project, nor a page for every project. */
export function projectPage(state: EditorState): boolean {
  return state.project !== null && state.page !== 'new-project' && pageOf(state, state.page)?.category === 'Project';
}
