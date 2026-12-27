import type { EnvironmentInfo, JsonObject } from '@volant/shared/routes/settingsRoutes';
import { PROJECT_MANAGER } from '@volant/shared/routes/settingsRoutes';
import { PROJECT_ENTRY_KEY } from '@volant/domain/settings/settings';
import { type Section, getAt, isObject, setAt } from '../fields.js';
import type { PageHeader, PageProject } from '@volant/shared/routes/listHeaderRoutes';
import { environmentName } from '../../connection/environment.js';
import { projectColor, projectInitials } from '../../list/projectsMenu.js';
import { isTileColor } from '@volant/shared/list/workLook';
import type { EditorState } from '../settingsModel.js';
import { AUTO_START_HELD, autoStartAllowed } from './sessions.js';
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

      found.set(project.key, { key: project.key, name: project.name, ...(project.color === undefined || !isTileColor(project.color) ? {} : { color: project.color }), ...(project.abbreviation === undefined ? {} : { abbreviation: project.abbreviation }), managedBy: { id, ...(manager === null ? {} : { address: manager.environment.address }) }, machine: manager === null ? `environment ${id}` : environmentName(manager.environment), from: { address: from.environment.address, name: environmentName(from.environment) } });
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

/** What the page of a project another environment manages says while it has no source here, or some are off, as each new one is: a ticket starts here only while its source is on. The list's source icons act on the managing environment, so the page has its own button. */
export const JOINED_SOURCES = "This project has no sources on this environment, so this environment cannot start the project's tickets. Add sources with the same names and kinds as on the managing environment.";
const sourcesOff = (names: readonly string[], saved: boolean): string => `These sources are turned off on this environment: ${names.join(', ')}. This environment cannot start tickets from a source that is off. Sign in to the services the sources use, such as GitHub. ${saved ? 'Then' : 'Select "Save", then'} select "Turn on sources".`;

const LEDE = 'A project groups the sources, repositories, playbooks and schedules whose work shows together.';

/** The project's General page: its name, tile, auto-start and the projects that may message it, then its key and managing environment, which its block draws as rows. */
function projectFields(state: EditorState, key: string): Section[] {
  const name = getAt(state.value ?? undefined, `projects.${key}.name`);
  const others = state.catalog().filter((one) => one.key !== key).map((one) => (one.name === one.key ? one.key : `${one.key} (${one.name})`));

  return [
    {
      heading: '',
      fields: [
        { path: `projects.${key}.name`, label: 'Name', kind: 'text', help: 'What the page shows for this project.', required: true },
        { path: `projects.${key}.color`, label: 'Color', kind: 'color', help: "The color of the project's tile. Auto takes one from its key.", placeholder: projectColor(key) },
        { path: `projects.${key}.abbreviation`, label: 'Abbreviation', kind: 'letter', help: "One or two characters on the project's tile, such as letters, digits or an emoji. Empty shows the name's initials.", placeholder: projectInitials(typeof name === 'string' && name !== '' ? name : key) },
        {
          path: `projects.${key}.autoStart`,
          label: 'Auto-start',
          kind: 'boolean',
          help: autoStartAllowed(state)
            ? "Work from triage or a schedule starts by itself when its playbook says so; off, it waits in Not started. The list header's switch sets the same. On by default."
            : AUTO_START_HELD,
          // Unset, the project's work starts by itself while `sessions.autoStart` is on (domain `autoStartOf`).
          fallback: true,
          ...(autoStartAllowed(state) ? {} : { disabled: true }),
        },
        {
          path: `projects.${key}.messagesFrom`,
          label: 'Takes messages from',
          kind: 'list',
          help: `The keys of other projects whose sessions on paired environments may message this project's sessions, one per line; this environment need not run them. Settings › Devices must also let that environment's sessions message here.${others.length === 0 ? '' : ` Projects on the environments this page reaches: ${others.join(', ')}.`}`,
          hint: 'Only this project',
        },
      ],
    },
    { heading: 'Identity', block: 'project-identity', project: key, fields: [], errorPaths: [`projects.${key}.managedBy`] },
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

/** What a managing environment does. */
export const MANAGES = "The managing environment checks the project's sources for new tickets, triages new tickets and runs the project's schedules. When \"Auto-start\" is on, the managing environment can also start work automatically. Every other environment runs only the work you start on that environment.";

export function managerOf(state: EditorState, key: string): Manager {
  const by = getAt(state.value ?? undefined, `projects.${key}.managedBy`);
  const environment = state.config.environment;

  if (!isObject(by)) {
    return { value: 'This environment (not named)', help: `No managing environment is named, so this environment manages the project. ${MANAGES}`, stale: true, other: false, id: '', address: null };
  }

  const id = typeof by['id'] === 'string' ? by['id'] : '';
  const address = typeof by['address'] === 'string' ? by['address'] : null;

  if (environment !== undefined && id === environment.id) {
    const old = environment.address !== null && address !== environment.address;

    return { value: old ? 'This environment, old address' : 'This environment', help: old ? `The project has ${address === null ? 'no address for this environment' : `an old address for this environment: ${address}`}. Select "Use this environment" to update the address.` : `Environment ${id}. ${MANAGES}`, stale: old, other: false, id, address };
  }

  return {
    value: address === null ? `Environment ${id}` : environmentName({ address }),
    help: `Environment ${id}${address === null ? '' : ` at ${address}`}. ${MANAGES}`,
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

/** The saved sources of `key` that are off here. */
export const offSources = (state: EditorState, key: string): string[] => sourcesOf(state, key).filter((name) => state.config.enabled[name] === false);

/** What a joined project's page says of its sources here, or none. */
const sourceNotes = (state: EditorState, key: string): string[] => {
  const names = sourcesOf(state, key);
  const off = names.filter((name) => state.config.enabled[name] !== true);

  return names.length === 0 ? [JOINED_SOURCES] : off.length === 0 ? [] : [sourcesOff(off, offSources(state, key).length === off.length)];
};

export const PROJECTS: SettingsPage = {
  category: 'Project',
  key: 'projects',
  holds: (page) => page === 'new-project' || named(page, 'project:') !== null,
  // General, first in the project's section, opens the page of the project the picker names, whose menu ends in New project…, and is current
  // on any project's page; with no project, the section offers New project.
  entry: (state) =>
    state.projectKeys.length === 0 ? add(state, 'New project', 'new-project')
    : state.project === null ? null
    : item(state, named(state.page, 'project:') === null ? `project:${state.project}` : state.page, 'General'),
  ...entryPages('projects', (state) => state.projectKeys, projectFields),
  view: (state, page) => {
    const key = named(page, 'project:');

    if (key !== null) {
      if (!state.projectKeys.includes(key)) {
        return { title: 'General', lede: null, buttons: [], notes: [], errors: [], message: 'This project no longer exists.', sections: [] };
      }

      const manager = managerOf(state, key);
      const elsewhere = state.config.environment !== undefined && manager.id !== state.config.environment.id ? state.catalog().find((one) => one.key === key) : undefined;
      const buttons: PageButton[] = [
        ...(elsewhere === undefined ? [] : [{ command: 'copy-project' as const, label: `Copy settings from ${elsewhere.from.name}`, argument: key, tip: 'Add the sources, playbooks, schedules and repositories that are missing from this environment. Settings already on this environment will stay the same.' }]),
        ...(manager.other && offSources(state, key).length > 0 ? [{ command: 'sources-on' as const, label: 'Turn on sources', argument: key, tip: "Turn on this project's sources on this environment." }] : []),
        {
          command: 'remove-project',
          label: 'Remove project…',
          argument: key,
          danger: true,
          tip: 'Take this project out of settings.json on this environment.',
        },
      ];
      const page = settingsPage(state, 'General', projectFields(state, key), buttons, [...state.copyNotes(key), ...(manager.other ? sourceNotes(state, key) : [])], LEDE);
      const failed = state.copyError(key);

      return failed === null ? page : { ...page, errors: [failed, ...page.errors] };
    }

    const typed = state.newProject.name;
    const joins = joinable(state);

    return {
      ...newPage('New project'),
      lede: LEDE,
      // Join, while another environment the page reaches runs a project this environment does not.
      sections: joins.length === 0 ? [] : [{ heading: 'Join a project another environment runs', advanced: false, summary: '', block: 'join', fields: [] }],
      newName: { label: 'Key', help: 'Lowercase letters, digits and hyphens; only Rename… changes it later. Environments that run the project know it by this key.', placeholder: 'acme-storefront', name: typed, error: state.waits('new-project', true) ? null : state.entryNameError('projects', typed.trim()) },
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
