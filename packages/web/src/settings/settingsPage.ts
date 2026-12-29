import type { PlainKey } from '@volant/shared/language/texts';
import type { Issue, JsonObject } from '@volant/shared/routes/settingsRoutes';
import { type FieldOption, type Section, type SectionView, fieldView, getAt, json } from './fields.js';
import { t } from '../language/pageTexts.js';
import type { PlaybookTable } from './pages/playbooks.js';
import type { EditorState } from './settingsModel.js';

/**
 * A settings page, or a list of pages such as Sources, in the navigation's order. A list's pages are its entries' pages, such as
 * `source:<name>`, and its New pages.
 */
export interface SettingsPage {
  /** The navigation's section: the page's own environment, the project the picker chooses, every project, or the app. */
  category: Category;
  /** Its page, or a list's navigation group. */
  key: string;
  /** Whether it shows `page`. */
  holds(page: string): boolean;
  /** Its navigation entry: an item, or a list's group; null for a page with no entry, as General while the settings name no project. */
  entry(state: EditorState): NavEntry | null;
  /** The pages it offers whose fields show settings errors; none for the playbooks, whose pages place their own. */
  pages?(state: EditorState): string[];
  view(state: EditorState, page: string): PageView;
  /** A page's settings sections; none for a page that edits no setting by path, such as a playbook's. */
  sections?(state: EditorState, page: string): Section[];
  /**
   * The parts of settings.json a page edits, by which the navigation marks it unsaved, where they are not its fields' keys: a source's or
   * schedule's whole entry, keys the page has no field for included. Its fields' keys otherwise, since pages such as Sessions and Advanced
   * share the `sessions` object.
   */
  paths?(state: EditorState, page: string): string[];
  /** Whether a page has unsaved changes, and errors, where its paths and fields do not say, as for a namespace's playbooks. */
  dirty?(state: EditorState, page: string): boolean;
  errors?(state: EditorState, page: string): boolean;
  /** The page Back opens from `page`, for a page opened from another, such as a harness's from the harnesses' page; null to go to the navigation. */
  parent?(page: string): string | null;
  /** The sections of settings.json whose errors on no field, such as `web` holding no object, show on its page. */
  owns?: readonly string[];
  /** Create on its New page: the draft with the new entry and the page to open, or null when the name is refused, which then shows why. */
  create?(state: EditorState, value: JsonObject): { value: JsonObject; page: string } | null;
  /** Its New page's name, kind or namespace as typed. */
  name?(state: EditorState, part: NamePart, text: string): void;
}

export type NamePart = 'name' | 'kind' | 'namespace';

/** The navigation's sections, in its order, each with its heading's key. */
export const CATEGORIES = [{ id: 'environment', label: 'settings.nav.environment.label' }, { id: 'project', label: 'settings.nav.project.label' }, { id: 'allProjects', label: 'settings.nav.allProjects.label' }, { id: 'app', label: 'settings.nav.app.label' }] as const;

export type Category = (typeof CATEGORIES)[number]['id'];

/** A page of no list: its fields, with its title and the line saying what it is for. */
export function fixedPage(category: Category, key: string, title: PlainKey, lede: PlainKey, sections: (state: EditorState) => Section[], owns: readonly string[] = []): SettingsPage {
  return {
    category,
    key,
    owns,
    holds: (page) => page === key,
    entry: (state) => item(state, key, t(title)),
    pages: () => [key],
    view: (state) => settingsPage(state, t(title), sections(state), [], [], t(lede)),
    sections,
  };
}

/** The name after `prefix` in a page such as `source:github`, or null for another page. */
export const named = (page: string, prefix: string): string | null => (page.startsWith(prefix) ? page.slice(prefix.length) : null);

/** The fields and draft paths of entries in a settings section of named entries, such as `schedules`, whose pages are `schedule:<name>`. */
export function entryPages(section: string, names: (state: EditorState) => string[], fields: (state: EditorState, name: string) => Section[]) {
  const prefix = section.slice(0, -1) + ':';
  return {
    pages: (state: EditorState) => names(state).map((name) => prefix + name),
    sections: (state: EditorState, page: string) => page.startsWith(prefix) ? fields(state, page.slice(prefix.length)) : [],
    paths: (_state: EditorState, page: string) => page.startsWith(prefix) ? [section + '.' + page.slice(prefix.length)] : [],
  };
}

/** The settings page that shows `page`, or null for a page Settings does not know. */
export const pageOf = (state: EditorState, page: string): SettingsPage | null => state.pages.find((entry) => entry.holds(page)) ?? null;

/** The sections of a settings page, by its name; none for a page that edits no setting by path. */
export function pageSections(state: EditorState, page: string): Section[] {
  return pageOf(state, page)?.sections?.(state, page) ?? [];
}

/** The settings pages the navigation offers, each of which owns the errors that name its fields. */
function settingsPages(state: EditorState): string[] {
  return state.pages.flatMap((entry) => entry.pages?.(state) ?? []);
}

/** Every settings field path, and each path a block shows the errors of, with the page that shows it. */
export function settingsPaths(state: EditorState): Array<{ path: string; page: string }> {
  return settingsPages(state).flatMap((page) => pageSections(state, page).flatMap((section) => [...section.fields.map((field) => field.path), ...(section.errorPaths ?? [])].map((path) => ({ path, page }))));
}

/**
 * The field that shows an issue: the one at its path, or for a source's or schedule's entry or a part of it, such as `sources.github` holding
 * no object, the first field under that path; none for a key no field edits, such as GitHub's labels.
 */
export function errorField(issue: Issue, paths: readonly string[]): string | null {
  const parts = issue.path.split('.');
  const entry = (parts[0] === 'sources' || parts[0] === 'schedules' || parts[0] === 'projects') && parts.length >= 2;

  // A project's issue inside a path its page shows, such as managedBy.id, shows there; one on a key no row shows, on its page's first field.
  const project = parts[0] === 'projects' && parts.length >= 2 ? (paths.find((path) => issue.path.startsWith(`${path}.`)) ?? paths.find((path) => path.startsWith(`projects.${parts[1]}.`))) : undefined;

  // A repository's issue shows on its row.
  const repo = paths.find((path) => path.startsWith('repos[') && issue.path.startsWith(`${path}.`));

  return paths.find((path) => path === issue.path || (entry && path.startsWith(`${issue.path}.`))) ?? project ?? repo ?? null;
}

/** The page that holds each error's field; an error with no field, or whose page the navigation does not offer, maps to null and shows on every page. */
export function errorPages(state: EditorState): Map<Issue, string | null> {
  const entries = settingsPaths(state);
  const paths = entries.map((entry) => entry.path);
  const pages = new Map<Issue, string | null>();
  const offered = new Set(settingsPages(state));

  for (const issue of state.settingsErrors) {
    const path = errorField(issue, paths);
    const section = issue.path.split(/[.[]/)[0]!;
    // An error on no field, such as the alerts section holding no object, shows on its section's page.
    const page = path !== null ? (entries.find((entry) => entry.path === path)?.page ?? null) : (state.pages.find((entry) => entry.owns?.includes(section) === true)?.key ?? null);

    pages.set(issue, page !== null && offered.has(page) ? page : null);
  }

  return pages;
}

/**
 * An issue's message for the field that shows it, as what to do, without the settings path it starts with, which the field's label stands
 * for: `repos[1].name must be lowercase letters…` gives `Use lowercase letters…`, and `playbooks.dev:fix: model must be a model ID…` gives
 * `Use a model ID…`; a message that says a fact, such as `repos[1].folder: D:/a is not a git checkout's top folder.`, keeps it.
 */
export function fieldMessage(issue: Issue): string {
  const { path, message } = issue;
  // The issue's path, else the entry above it, as a playbook's issues start with `playbooks.<name>: `.
  const said = [path, ...[...path.matchAll(/[.[]/g)].map((match) => path.slice(0, match.index)).reverse()].find((one) => message.startsWith(`${one} `) || message.startsWith(`${one}: `));

  if (said === undefined) return message;

  let rest = message.slice(said.length);

  if (rest.startsWith(': ')) {
    // A rule on the field's key follows the colon, as `playbooks.dev:fix: model must be …`; anything else after it stays as said.
    const key = path.slice(said.length + 1);

    if (key === '' || !(rest.startsWith(`: ${key} must `) || rest === `: ${key} is required.`)) return rest.slice(2); // not UI text: the validator's phrases
    rest = rest.slice(key.length + 2);
  }

  const rule = rest.slice(1);

  return rule === 'is required.' ? t('settings.valueMissing.error') : rule.startsWith('must be set to ') ? t('settings.requiredValue.error', { value: rule.slice(15) }) : rule.startsWith('must be ') ? t('settings.useValue.error', { value: rule.slice(8) }) : capital(rule.replace(/^must /, '')); // not UI text: the validator's phrases
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** A settings path in words, such as `Repository 2 › Name` for `repos[1].name`; an entry's name stays as written. */
function pathWords(path: string): string {
  const parts = path.split('.');
  const named = ['sources', 'schedules', 'playbooks', 'projects'].includes(parts[0]!);

  return parts
    .map((part, index) => {
      const item = /^(\w+)\[(\d+)\]$/.exec(part);

      if (item !== null) return item[1] === 'repos' ? t('settings.repos.numbered.label', { number: Number(item[2]) + 1 }) : `${capital(item[1]!)} ${Number(item[2]) + 1}`;

      // A key such as setupPrompt reads as Setup prompt; a name, as a source's or a label, stays as written.
      return (index === 1 && named) || !/^[a-z][a-zA-Z]*$/.test(part) ? part : capital(part === 'repos' ? 'repositories' : part.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`));
    })
    .join(' › ');
}

/** An issue no field shows, with its place in words: `Repository 2 › Name: Use lowercase letters…`; a message that does not start with its path stays. */
function placedText(issue: Issue): string {
  const message = fieldMessage(issue);

  return message === issue.message ? message : `${pathWords(issue.path)}: ${message}`;
}

/** The errors on pages other than the one shown, each with its path in words. */
export function elsewhereErrors(state: EditorState): string[] {
  const pages = errorPages(state);

  return state.errors
    .filter((issue) => {
      const page = pages.has(issue) ? pages.get(issue)! : `playbook:${issue.path.split('.')[1]}`;

      // An error of no page shows on every page.
      return page !== null && page !== state.page;
    })
    .map(placedText);
}

/** The parts of settings.json a page edits, by which the navigation marks it unsaved. */
function pagePaths(state: EditorState, page: string): string[] {
  const owner = pageOf(state, page);

  return owner?.paths?.(state, page) ?? pageSections(state, page).flatMap((section) => section.fields.map((field) => field.path));
}

function pageDirty(state: EditorState, page: string): boolean {
  const owner = pageOf(state, page);

  if (owner?.dirty !== undefined) {
    return owner.dirty(state, page);
  }

  // Text typed on a New page before Create is not a change to the file.
  return state.draft !== null && pagePaths(state, page).some((path) => json(getAt(state.draft!, path)) !== json(getAt(state.config.settings.value, path)));
}

function pageHasErrors(state: EditorState, page: string): boolean {
  const owner = pageOf(state, page);

  return owner?.errors !== undefined ? owner.errors(state, page) : [...errorPages(state).values()].includes(page);
}

/**
 * A navigation entry: a page, an Add entry, or a group of entries under a page or a list's name, such as Sources or a namespace, which
 * nests them and counts its pages. A group carries the unsaved and error marks of everything in it.
 */
export interface NavEntry {
  kind: 'item' | 'add' | 'group';
  /** Unique in the navigation: the page, the Add entry's page or kind, or the group's name. */
  key: string;
  label: string;
  page?: string;
  /** For an Add entry that adds rather than opens a page: the source kind New <kind> source adds. */
  addSource?: string;
  note?: string;
  /** A group's pages, counted for when it is collapsed. */
  count?: number;
  /** For a group with a page of its own, that page's label in a phone's list of the group. */
  pageLabel?: string;
  children?: NavEntry[];
  /** The page shown, or for a group, a page in it. */
  current: boolean;
  dirty: boolean;
  errors: boolean;
}

/** A labeled part of the navigation. */
export interface NavCategory {
  id: Category;
  label: string;
  entries: NavEntry[];
}

export const add = (state: EditorState, label: string, page: string): NavEntry => ({ kind: 'add', key: page, label, page, current: state.page === page, dirty: false, errors: false });

/**
 * A group of `children`, with a page of its own when `page` is given; it is current, unsaved or in error when it or any entry in it is, and
 * unsaved too when the part of settings.json at `path` changed, as when an entry was removed from it.
 */
export function group(state: EditorState, key: string, label: string, children: NavEntry[], page?: { page: string; label: string }, path?: string): NavEntry {
  const own = page === undefined ? null : item(state, page.page, label);
  const all = own === null ? children : [own, ...children];

  return {
    kind: 'group',
    key,
    label,
    ...(page === undefined ? {} : { page: page.page, pageLabel: page.label }),
    count: children.reduce((sum, child) => sum + (child.kind === 'group' ? (child.count ?? 0) : child.kind === 'item' ? 1 : 0), 0),
    children,
    current: all.some((entry) => entry.current),
    dirty: all.some((entry) => entry.dirty) || (path !== undefined && state.draft !== null && json(getAt(state.draft, path)) !== json(getAt(state.config.settings.value, path))),
    errors: all.some((entry) => entry.errors),
  };
}

/** The groups that hold `page`, outermost first, as a phone drills into them to reach it; a group with that page of its own included. */
export function navPathTo(categories: readonly NavCategory[], page: string): string[] {
  const find = (entries: readonly NavEntry[], path: string[]): string[] | null => {
    for (const entry of entries) {
      if (entry.kind !== 'group') {
        if (entry.page === page) {
          return path;
        }

        continue;
      }

      if (entry.page === page) {
        return [...path, entry.key];
      }

      const found = find(entry.children ?? [], [...path, entry.key]);

      if (found !== null) {
        return found;
      }
    }

    return null;
  };

  return find(categories.flatMap((category) => category.entries), []) ?? [];
}

/** The entry for `key` anywhere in the navigation, or null. */
export function navEntry(categories: readonly NavCategory[], key: string): NavEntry | null {
  const find = (entries: readonly NavEntry[]): NavEntry | null => {
    for (const entry of entries) {
      const found = entry.key === key ? entry : find(entry.children ?? []);

      if (found !== null) {
        return found;
      }
    }

    return null;
  };

  return find(categories.flatMap((category) => category.entries));
}

export function item(state: EditorState, page: string, label: string, note?: string): NavEntry {
  return { kind: 'item', key: page, label, page, ...(note === undefined ? {} : { note }), current: state.page === page, dirty: pageDirty(state, page), errors: pageHasErrors(state, page) };
}

/** A header button. */
export interface PageButton {
  command: string;
  label: string;
  primary?: boolean;
  /** A removal, drawn in the danger color at the page's end. */
  danger?: boolean;
  argument?: string;
  tip?: string;
  /** Drawn but not pressable, its tip saying why. */
  disabled?: boolean;
}

/** A New page's name fields and the name's error, shown once a name is typed or Create was pressed; a source's has a kind of `kinds` too. */
export interface NewNameView {
  label: string;
  help: string;
  placeholder: string;
  name: string;
  error: string | null;
  kinds?: readonly FieldOption[];
  kind?: string;
  /** The New playbook page's namespace, and the namespaces to offer. */
  namespace?: string;
  namespaces?: readonly string[];
}

/** One page: its title, what it is for, its buttons, its warnings, the errors that name no field, a message in place of fields, and the sections. */
export interface PageView {
  /** The message says that a read is on its way, so it shows only once the read takes long. */
  reading?: boolean;
  newName?: NewNameView;
  table?: PlaybookTable;
  title: string;
  /** What the page is for, behind the info icon beside its title in the bar, or null. */
  lede: string | null;
  buttons: PageButton[];
  /** Warnings that ask for the operator's action, in the warning color; a fact is a row and an explanation an info icon's help. */
  notes: string[];
  errors: string[];
  message: string | null;
  sections: SectionView[];
  /** Its head shows Back on every layout, as a page opened from another and not in the navigation does. */
  back?: boolean;
}

/** A New page's title and Create, before its name fields. */
export const newPage = (title: string): PageView => ({ title, lede: null, buttons: [{ command: 'create', label: t('settings.create.label'), primary: true }], notes: [], errors: [], message: null, sections: [] });

export function settingsPage(state: EditorState, title: string, sections: readonly Section[], buttons: PageButton[], notes: string[], lede: string | null = null): PageView {
  const settings = state.config.settings;
  const value = state.value;

  if (value === null) {
    // The paired devices are not in settings.json, so they stay while the file cannot be read.
    const devices = sections.filter((section) => section.block === 'devices' || section.block === 'links').map((section) => ({ heading: section.heading, advanced: false, summary: '', block: section.block, fields: [] }));

    return { title, lede, buttons: [], notes, errors: [`${settings.path}: ${settings.error ?? t('settings.fileNotAnObject.error')}`], message: t('settings.fixByHand.note'), sections: devices };
  }

  const paths = settingsPaths(state).map((entry) => entry.path);
  const pages = errorPages(state);
  // Errors on no page show on every page; one that names no field but belongs to this page shows here.
  const errors = state.settingsErrors;
  // A plugin's key is checked as a warning, so the rest of the file loads; it shows on its field.
  const fieldIssues = [...errors, ...state.issues.filter((issue) => issue.scope === 'warning' && issue.path.startsWith('plugins.') && paths.includes(issue.path))];
  // An error that names no field on any page can be fixed only in the file, so it says where that is.
  const loose = errors
    .filter((issue) => {
      const on = pages.get(issue) ?? null;

      return on === null || (on === state.page && errorField(issue, paths) === null);
    })
    .map((issue) => t('settings.fixInFile.error', { problem: placedText(issue), path: settings.path }));
  const views = sections.map((section) => ({
    heading: section.heading,
    advanced: section.advanced === true,
    summary: section.fields.map((field) => field.label).join(', '),
    ...(section.block === undefined ? {} : { block: section.block }),
    ...(section.project === undefined ? {} : { project: section.project }),
    ...(section.harness === undefined ? {} : { harness: section.harness }),
    fields: section.fields.map((field) => fieldView(field, getAt(value, field.path), fieldIssues.filter((issue) => errorField(issue, paths) === field.path).map(fieldMessage))),
  }));

  return { title, lede, buttons, notes, errors: loose, message: null, sections: views };
}
