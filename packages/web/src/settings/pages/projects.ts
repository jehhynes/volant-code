import type { EnvironmentInfo, JsonObject } from '@volant/shared/routes/settingsRoutes';
import { type Section, getAt, isObject, setAt } from '../fields.js';
import type { PageHeader, PageProject } from '@volant/shared/routes/listHeaderRoutes';
import { environmentName } from '../../connection/environment.js';
import { projectColor, projectInitials } from '../../list/projectsMenu.js';
import { isTileColor } from '@volant/shared/list/workLook';
import type { EditorState } from '../settingsModel.js';
import { type PageButton, type SettingsPage, add, entryPages, group, item, named, newPage, settingsPage } from '../settingsPage.js';

/**
 * A project another environment the page reaches runs, which a machine with no project may join: its key, its name, its tile's colour and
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

/** What a joined project's page asks for: the project's sources, which Join does not copy. */
export const JOINED_SOURCES = "Add this project's sources here by hand, with the same names and kinds, so this machine can take its tickets.";

const LEDE = "A project groups the sources, repositories, playbooks and schedules whose work shows together. Each of them names its project. Check several projects in the list's filter to show their work together; Settings then edits the project its picker shows.";

function projectFields(state: EditorState, key: string): Section[] {
  const by = getAt(state.value ?? undefined, `projects.${key}.managedBy`);
  const elsewhere = isObject(by) && typeof by['id'] === 'string' && state.config.environment !== undefined && by['id'] !== state.config.environment.id;
  const name = getAt(state.value ?? undefined, `projects.${key}.name`);

  return [
    {
      heading: 'Project',
      fields: [
        { path: `projects.${key}.name`, label: 'Name', kind: 'text', help: 'What the page shows for this project.', required: true },
        { path: `projects.${key}.color`, label: 'Colour', kind: 'color', help: "The colour of the project's tile. Auto takes one from its key.", placeholder: projectColor(key) },
        { path: `projects.${key}.abbreviation`, label: 'Abbreviation', kind: 'letter', help: "One or two characters on the project's tile, such as letters, digits or an emoji. Empty shows the name's initials.", placeholder: projectInitials(typeof name === 'string' && name !== '' ? name : key) },
      ],
    },
    ...(elsewhere ? [{ heading: 'Managing environment', block: 'project-link' as const, project: key, fields: [] }] : []),
  ];
}

/** `managedBy` naming this environment: its ID, and its address when it has one. */
export function managedHere(environment: EnvironmentInfo): JsonObject {
  return { id: environment.id, ...(environment.address === null ? {} : { address: environment.address }) };
}

/** Where this environment is. */
function environmentLines(environment: EnvironmentInfo | undefined): string[] {
  return environment === undefined ? [] : [`This environment: ${environment.id}, ${environment.address ?? 'with no tailnet address while Tailscale is off or has not answered'}.`];
}

/** What this folder was copied from, a warning. */
function copiedNotes(environment: EnvironmentInfo | undefined): string[] {
  return environment?.copiedFrom == null ? [] : [`This Volant Code folder was copied from environment ${environment.copiedFrom} on another computer, so it has its own ID.`];
}

/** Which environment `managedBy` names, and whether Use this environment would change it: a missing entry, another ID or another address. Taking over a joined project (another ID) is a quiet button, not the page's main action. */
function managerNote(state: EditorState, key: string): { note: string; stale: boolean; joined: boolean } {
  const by = getAt(state.value ?? undefined, `projects.${key}.managedBy`);
  const environment = state.config.environment;

  if (!isObject(by)) {
    return { note: 'No managing environment is named, so this environment manages the project.', stale: true, joined: false };
  }

  const id = typeof by['id'] === 'string' ? by['id'] : '';
  const address = typeof by['address'] === 'string' ? by['address'] : null;

  if (id === environment?.id) {
    return { note: 'Managed by this environment.', stale: environment.address !== null && address !== environment.address, joined: false };
  }

  return { note: `Managed by ${address === null ? `environment ${id}` : `${environmentName({ address })} (environment ${id})`}. ${JOINED_SOURCES}`, stale: true, joined: true };
}

function sourcesNote(state: EditorState): string {
  const sources = state.value === null || !isObject(state.value['sources']) ? [] : Object.keys(state.value['sources']);

  return sources.length === 0 ? 'It holds every source; none is set up.' : `It holds every source: ${sources.join(', ')}.`;
}

export const PROJECTS: SettingsPage = {
  category: 'Work',
  key: 'projects',
  holds: (page) => page === 'new-project' || named(page, 'project:') !== null,
  // Project, first under Work, opens the page of the project the picker names, whose menu ends in New project…, and is current on any
  // project's page, as one just created or joined that the list does not show yet; with no project, the navigation offers New project.
  entry: (state) =>
    state.projectKeys.length === 0 ? group(state, 'projects', 'Projects', [add(state, 'New project', 'new-project')], undefined, 'projects')
    : state.project === null ? null
    : item(state, named(state.page, 'project:') === null ? `project:${state.project}` : state.page, 'Project'),
  ...entryPages('projects', (state) => state.projectKeys, projectFields),
  view: (state, page) => {
    const key = named(page, 'project:');
    const environment = state.config.environment;

    if (key !== null) {
      if (!state.projectKeys.includes(key)) {
        return { title: key, lede: null, buttons: [], notes: [], errors: [], message: 'This project no longer exists.', sections: [] };
      }

      const manager = managerNote(state, key);
      const buttons: PageButton[] = [
        ...(environment !== undefined && manager.stale ? [{ command: 'manage-here', label: 'Use this environment', argument: key, primary: !manager.joined, tip: "Name this environment's ID and address as the project's managing environment." }] : []),
        {
          command: 'rename-project',
          label: 'Rename key…',
          argument: key,
          ...(state.dirty ? { disabled: true, tip: 'Save or discard your changes first.' } : { tip: 'Give the project a new key on this machine.' }),
        },
        {
          command: 'remove-project',
          label: 'Remove project…',
          argument: key,
          danger: true,
          ...(state.dirty ? { disabled: true, tip: 'Save or discard your changes first.' } : { tip: 'Take this project out of Settings on this machine, once nothing names it and its work is done.' }),
        },
      ];

      return {
        ...settingsPage(state, 'Project settings', projectFields(state, key), buttons, [manager.note, ...copiedNotes(environment)], LEDE),
        details: [`Key: ${key}. Rename key changes it on this machine only.`, ...environmentLines(environment)],
      };
    }

    const { name: typed, touched } = state.newProject;
    const joins = joinable(state);

    return {
      ...newPage('New project'),
      lede: LEDE,
      notes: copiedNotes(environment),
      details: environmentLines(environment),
      // Join, while another environment the page reaches runs a project this machine does not.
      sections: joins.length === 0 ? [] : [{ heading: 'Join a project another environment runs', advanced: false, summary: '', block: 'join', fields: [] }],
      newName: { label: 'Key', help: 'Lowercase letters, digits and hyphens; only Rename key… changes it later. Environments that run the project know it by this key.', placeholder: 'acme-storefront', name: typed, error: typed === '' && !touched ? null : state.entryNameError('projects', typed.trim()) },
    };
  },
  create: (state, value) => {
    const key = state.newProject.name.trim();

    if (state.entryNameError('projects', key) !== null) {
      state.newProject = { ...state.newProject, touched: true };
      return null;
    }

    const environment = state.config.environment;

    state.newProject = { name: '', touched: false };
    return { value: setAt(value, `projects.${key}`, { name: key, ...(environment === undefined ? {} : { managedBy: managedHere(environment) }) }), page: `project:${key}` };
  },
  name: (state, _part, text) => {
    state.newProject = { ...state.newProject, name: text };
  },
};
