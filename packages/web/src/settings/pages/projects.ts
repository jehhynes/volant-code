import type { EnvironmentInfo, JsonObject } from '@volant/shared/routes/settingsRoutes';
import { PROJECT_MANAGER } from '@volant/shared/routes/settingsRoutes';
import { PROJECT_ENTRY_KEY } from '@volant/domain/settings/settings';
import { t } from '../../language/pageTexts.js';
import { type Section, getAt, isObject, setAt } from '../fields.js';
import type { PageHeader, PageProject } from '@volant/shared/routes/listHeaderRoutes';
import { environmentName } from '../../connection/environment.js';
import { projectColor, projectInitials } from '../../list/projectsMenu.js';
import { isTileColor } from '@volant/shared/list/workLook';
import type { EditorState } from '../settingsModel.js';
import { type PageButton, type SettingsPage, add, entryPages, item, named, newPage, settingsPage } from '../settingsPage.js';

/**
 * A project another environment the page reaches runs, which a machine with no project may join: its key, its name, its tile's color and
 * abbreviation where set, its managing environment as `managedBy` names it (the address only while the page reaches it), and that
 * environment's machine name; `from` is the environment its settings are copied from, the managing one where the page reaches it.
 */
export interface ProjectJoin {
  readonly key: string;
  readonly name: string;
  readonly color?: string;
  readonly abbreviation?: string;
  readonly managedBy: { readonly id: string; readonly address?: string };
  readonly machine: string;
  readonly from: { readonly address: string; readonly name: string };
}

/** An environment as the catalog reads it: its address, whether it served the page, and its connection's ID and state. */
interface CatalogEnvironment {
  readonly environment: { readonly address: string; readonly own: boolean };
  readonly link: { id(): string | null; connected(): boolean };
}

/**
 * The projects the other environments the page reaches run, each once, as each lists them, else as an older one's list header names its one:
 * its managing environment is the one its `managedBy` names, else the environment that reports it, and its address is where the page reaches
 * that environment.
 */
export function projectJoins(environments: { all(): readonly CatalogEnvironment[] }, headerOf: (address: string) => PageHeader | null, catalogOf: (address: string) => readonly PageProject[] | null = () => null): ProjectJoin[] {
  const found = new Map<string, ProjectJoin>();
  const all = environments.all();
  const run = (one: CatalogEnvironment): readonly PageProject[] => {
    const named = headerOf(one.environment.address)?.project ?? null;

    return one.environment.own || !one.link.connected() ? [] : (catalogOf(one.environment.address) ?? (named === null ? [] : [named]));
  };

  for (const one of all) {
    for (const project of run(one)) {
      const id = project.managedBy ?? one.link.id();

      if (id === null || found.has(project.key)) continue;

      // An address only where the page reaches the manager now; one remembered for an environment not reached may be stale.
      const manager = all.find((each) => !each.environment.own && each.link.connected() && each.link.id() === id) ?? null;
      const from = manager !== null && run(manager).some((each) => each.key === project.key) ? manager : one;

      found.set(project.key, { key: project.key, name: project.name, ...(project.color === undefined || !isTileColor(project.color) ? {} : { color: project.color }), ...(project.abbreviation === undefined ? {} : { abbreviation: project.abbreviation }), managedBy: { id, ...(manager === null ? {} : { address: manager.environment.address }) }, machine: manager === null ? t('settings.environmentNamed.label', { id }) : environmentName(manager.environment), from: { address: from.environment.address, name: environmentName(from.environment) } });
    }
  }

  return [...found.values()];
}

/** Another environment the page reaches that runs a project: the managing environment it names, null for none, and whether it takes the choice of one. */
export interface ProjectRunner {
  readonly address: string;
  readonly id: string;
  readonly name: string;
  readonly managedBy: string | null;
  readonly takes: boolean;
}

/** The other environments the page reaches that run `key`, as each lists it. */
export function projectRunners(environments: { all(): ReadonlyArray<CatalogEnvironment & { readonly link: { capabilities(): readonly string[] } }> }, catalogOf: (address: string) => readonly PageProject[] | null, key: string): ProjectRunner[] {
  return environments.all().flatMap(({ environment, link }) => {
    const id = link.id();
    const project = environment.own || id === null || !link.connected() ? undefined : catalogOf(environment.address)?.find((one) => one.key === key);

    return project === undefined ? [] : [{ address: environment.address, id: id!, name: environmentName(environment), managedBy: project.managedBy, takes: link.capabilities().includes(PROJECT_MANAGER) }];
  });
}

/** The projects New project offers to join: those other environments run that the settings being edited do not name. */
export const joinable = (state: Pick<EditorState, 'catalog' | 'projectKeys'>): ProjectJoin[] => state.catalog().filter((one) => !state.projectKeys.includes(one.key));

/** The project's General page: its name, tile, the projects that may message it and its auto-start, then its key and managing environment, which its block draws as rows. */
function projectFields(state: EditorState, key: string): Section[] {
  const name = getAt(state.value ?? undefined, `projects.${key}.name`);
  const others = state.catalog().filter((one) => one.key !== key).map((one) => (one.name === one.key ? one.key : `${one.key} (${one.name})`));

  return [
    {
      heading: '',
      fields: [
        { path: `projects.${key}.name`, label: t('settings.project.name.label'), kind: 'text', help: t('settings.project.name.help'), required: true },
        { path: `projects.${key}.color`, label: t('settings.project.color.label'), kind: 'color', help: t('settings.project.color.help'), placeholder: projectColor(key) },
        { path: `projects.${key}.abbreviation`, label: t('settings.project.abbreviation.label'), kind: 'letter', help: t('settings.project.abbreviation.help'), placeholder: projectInitials(typeof name === 'string' && name !== '' ? name : key) },
        {
          path: `projects.${key}.messagesFrom`,
          label: t('settings.project.messagesFrom.label'),
          kind: 'list',
          help: [t('settings.project.messagesFrom.help'), ...(others.length === 0 ? [] : [t('settings.project.messagesFrom.reached.help', { projects: others.join(', ') })])].join(' '),
          hint: t('settings.project.messagesFrom.placeholder'),
        },
        { path: `projects.${key}.commandFolder`, label: t('settings.commandFolder.label'), kind: 'text', help: t('settings.commandFolder.help'), placeholder: t('settings.commandFolder.placeholder') },
      ],
      block: 'project-auto-start',
      project: key,
    },
    { heading: t('settings.project.identity.label'), block: 'project-identity', project: key, fields: [], errorPaths: [`projects.${key}.managedBy`] },
  ];
}

/** `managedBy` naming this environment: its ID, and its address when it has one. */
export function managedHere(environment: EnvironmentInfo): JsonObject {
  return { id: environment.id, ...(environment.address === null ? {} : { address: environment.address }) };
}

/**
 * The project's managing environment as its row shows it: its value and help, whether Use this environment would change `managedBy` (left out,
 * another ID, or this ID at an old address), and whether another environment manages it, with its ID and address, so its pairing shows.
 */
export interface Manager {
  value: string;
  help: string;
  stale: boolean;
  other: boolean;
  id: string;
  address: string | null;
}

export function managerOf(state: EditorState, key: string): Manager {
  const by = getAt(state.value ?? undefined, `projects.${key}.managedBy`);
  const environment = state.config.environment;

  if (!isObject(by)) {
    return { value: t('settings.manager.thisUnnamed.label'), help: t('settings.manager.thisUnnamed.help', { duties: t('settings.manager.duties.help') }), stale: true, other: false, id: '', address: null };
  }

  const id = typeof by['id'] === 'string' ? by['id'] : '';
  const address = typeof by['address'] === 'string' ? by['address'] : null;

  if (environment !== undefined && id === environment.id) {
    const old = environment.address !== null && address !== environment.address;

    return { value: old ? t('settings.manager.thisOldAddress.label') : t('settings.nav.environment.label'), help: old ? address === null ? t('settings.manager.noAddress.help') : t('settings.manager.oldAddress.help', { address }) : t('settings.manager.named.help', { id, duties: t('settings.manager.duties.help') }), stale: old, other: false, id, address };
  }

  return {
    value: address === null ? t('settings.environmentShown.tip', { id }) : environmentName({ address }),
    help: address === null ? t('settings.manager.named.help', { id, duties: t('settings.manager.duties.help') }) : t('settings.manager.other.help', { id, address, duties: t('settings.manager.duties.help') }),
    stale: true,
    other: true,
    id,
    address,
  };
}

const sourcesOf = (state: EditorState, key: string): string[] => {
  const sources = state.value?.['sources'];

  return isObject(sources) ? Object.entries(sources).flatMap(([name, entry]) => (isObject(entry) && entry[PROJECT_ENTRY_KEY] === key ? [name] : [])) : [];
};

export const PROJECTS: SettingsPage = {
  category: 'project',
  key: 'projects',
  holds: (page) => page === 'new-project' || named(page, 'project:') !== null,
  // General, first in the project's section, opens the page of the project the picker names, whose menu ends in New project…, and is current
  // on any project's page; with no project, the section offers New project.
  entry: (state) =>
    state.projectKeys.length === 0 ? add(state, t('settings.newProject.label'), 'new-project')
    : state.project === null ? null
    : item(state, named(state.page, 'project:') === null ? `project:${state.project}` : state.page, t('settings.environment.page.label')),
  ...entryPages('projects', (state) => state.projectKeys, projectFields),
  view: (state, page) => {
    const key = named(page, 'project:');

    if (key !== null) {
      if (!state.projectKeys.includes(key)) {
        return { title: t('settings.environment.page.label'), lede: null, buttons: [], notes: [], errors: [], message: t('settings.project.gone.note'), sections: [] };
      }

      const manager = managerOf(state, key);
      const elsewhere = state.config.environment !== undefined && manager.id !== state.config.environment.id ? state.catalog().find((one) => one.key === key) : undefined;
      const buttons: PageButton[] = [
        ...(elsewhere === undefined ? [] : [{ command: 'copy-project' as const, label: t('settings.copy.from.label', { name: elsewhere.from.name }), argument: key, tip: t('settings.copy.from.tip') }]),
        {
          command: 'remove-project',
          label: t('settings.project.remove.label'),
          argument: key,
          danger: true,
          tip: t('settings.project.remove.tip'),
        },
      ];
      const page = settingsPage(state, t('settings.environment.page.label'), projectFields(state, key), buttons, [...state.copyNotes(key), ...(manager.other && sourcesOf(state, key).length === 0 ? [t('settings.project.noSources.note')] : [])], t('settings.project.page.help'));
      const failed = state.copyError(key);

      return failed === null ? page : { ...page, errors: [failed, ...page.errors] };
    }

    const typed = state.newProject.name;
    const joins = joinable(state);

    return {
      ...newPage(t('settings.newProject.label')),
      lede: t('settings.project.page.help'),
      // Join, while another environment the page reaches runs a project this environment does not.
      sections: joins.length === 0 ? [] : [{ heading: t('settings.project.join.label'), advanced: false, summary: '', block: 'join', fields: [] }],
      newName: { label: t('settings.projectKey.label'), help: t('settings.newProject.key.help'), placeholder: t('settings.newProject.key.placeholder'), name: typed, error: state.waits('new-project', true) ? null : state.entryNameError('projects', typed.trim()) },
    };
  },
  create: (state, value) => {
    const key = state.newProject.name.trim();

    if (state.entryNameError('projects', key) !== null) {
      state.show('new-project');
      return null;
    }

    const environment = state.config.environment;

    state.newProject = { name: '' };
    state.hold('new-project');
    return { value: setAt(value, `projects.${key}`, { name: key, ...(environment === undefined ? {} : { managedBy: managedHere(environment) }) }), page: `project:${key}` };
  },
  name: (state, _part, text) => {
    state.newProject = { ...state.newProject, name: text };
  },
};
