import type { EnvironmentInfo, JsonObject } from '@volant/shared/routes/settingsRoutes';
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
 * environment's machine name.
 */
export interface ProjectJoin {
  readonly key: string;
  readonly name: string;
  readonly color?: string;
  readonly abbreviation?: string;
  readonly managedBy: { readonly id: string; readonly address?: string };
  readonly machine: string;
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

  for (const one of all) {
    const named = headerOf(one.environment.address)?.project ?? null;
    const projects = one.environment.own || !one.link.connected() ? [] : (catalogOf(one.environment.address) ?? (named === null ? [] : [named]));

    for (const project of projects) {
      const id = project.managedBy ?? one.link.id();

      if (id === null || found.has(project.key)) continue;

      // An address only where the page reaches the manager now; one remembered for an environment not reached may be stale.
      const manager = all.find((each) => !each.environment.own && each.link.connected() && each.link.id() === id) ?? null;

      found.set(project.key, { key: project.key, name: project.name, ...(project.color === undefined || !isTileColor(project.color) ? {} : { color: project.color }), ...(project.abbreviation === undefined ? {} : { abbreviation: project.abbreviation }), managedBy: { id, ...(manager === null ? {} : { address: manager.environment.address }) }, machine: manager === null ? `environment ${id}` : environmentName(manager.environment) });
    }
  }

  return [...found.values()];
}

/** The projects New project offers to join: those other environments run that the settings being edited do not name. */
export const joinable = (state: Pick<EditorState, 'catalog' | 'projectKeys'>): ProjectJoin[] => state.catalog().filter((one) => !state.projectKeys.includes(one.key));

/** What a joined project's page asks for while the project has no source here: its sources, which Join does not copy. */
export const JOINED_SOURCES = "Add this project's sources here by hand, with the same names and kinds, so this environment can take its tickets.";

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

export function managerOf(state: EditorState, key: string): Manager {
  const by = getAt(state.value ?? undefined, `projects.${key}.managedBy`);
  const environment = state.config.environment;

  if (!isObject(by)) {
    return { value: 'This environment (not named)', help: 'No managing environment is named, so this environment manages the project. Name one before another environment runs the project.', stale: true, other: false, id: '', address: null };
  }

  const id = typeof by['id'] === 'string' ? by['id'] : '';
  const address = typeof by['address'] === 'string' ? by['address'] : null;

  if (environment !== undefined && id === environment.id) {
    const old = environment.address !== null && address !== environment.address;

    return { value: old ? 'This environment, old address' : 'This environment', help: old ? `It is named at ${address ?? 'no address'}; Use this environment names its address now.` : `Environment ${id}.`, stale: old, other: false, id, address };
  }

  return {
    value: address === null ? `Environment ${id}` : environmentName({ address }),
    help: `Environment ${id}${address === null ? '' : ` at ${address}`}. It polls the project's sources and starts its work by itself; this environment starts only what you start here.`,
    stale: true,
    other: true,
    id,
    address,
  };
}

/** How many sources belong to `key`: those that name it, and those that name no project. */
const sourcesOf = (state: EditorState, key: string): number => {
  const sources = state.value?.['sources'];

  return isObject(sources) ? Object.values(sources).filter((entry) => !isObject(entry) || entry[PROJECT_ENTRY_KEY] === undefined || entry[PROJECT_ENTRY_KEY] === key).length : 0;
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

      const buttons: PageButton[] = [
        {
          command: 'remove-project',
          label: 'Remove project…',
          argument: key,
          danger: true,
          tip: 'Take this project out of settings.json on this environment.',
        },
      ];
      const joined = managerOf(state, key).other && sourcesOf(state, key) === 0;

      return settingsPage(state, 'General', projectFields(state, key), buttons, joined ? [JOINED_SOURCES] : [], LEDE);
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
