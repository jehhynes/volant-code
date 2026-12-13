import type { EnvironmentInfo, JsonObject } from '@volant/shared/routes/settingsRoutes';
import { type Section, getAt, isObject, setAt } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { type PageButton, type SettingsPage, add, entryPages, group, item, named, newPage, settingsPage } from '../settingsPage.js';

const LEDE = 'A project groups the sources, repositories, playbooks and schedules whose work shows together. Volant Code runs one project for now; it holds every source.';

function projectFields(state: EditorState, key: string): Section[] {
  const by = getAt(state.value ?? undefined, `projects.${key}.managedBy`);
  const elsewhere = isObject(by) && typeof by['id'] === 'string' && state.config.environment !== undefined && by['id'] !== state.config.environment.id;

  return [
    { heading: 'Project', fields: [{ path: `projects.${key}.name`, label: 'Name', kind: 'text', help: 'What the page shows for this project.', required: true }] },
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

/** Which environment `managedBy` names, and whether Use this environment would change it: a missing entry, another ID or another address. */
function managerNote(state: EditorState, key: string): { note: string; stale: boolean } {
  const by = getAt(state.value ?? undefined, `projects.${key}.managedBy`);
  const environment = state.config.environment;

  if (!isObject(by)) {
    return { note: 'No managing environment is named, so this environment manages the project.', stale: true };
  }

  const id = typeof by['id'] === 'string' ? by['id'] : '';
  const address = typeof by['address'] === 'string' ? by['address'] : null;

  if (id === environment?.id) {
    return { note: 'Managed by this environment.', stale: environment.address !== null && address !== environment.address };
  }

  return { note: `Names environment ${id}${address === null ? '' : ` at ${address}`} as the managing one; for now this environment still polls and starts the project's work.`, stale: true };
}

function sourcesNote(state: EditorState): string {
  const sources = state.value === null || !isObject(state.value['sources']) ? [] : Object.keys(state.value['sources']);

  return sources.length === 0 ? 'It holds every source; none is set up.' : `It holds every source: ${sources.join(', ')}.`;
}

export const PROJECTS: SettingsPage = {
  category: 'Work',
  key: 'projects',
  holds: (page) => page === 'new-project' || named(page, 'project:') !== null,
  entry: (state) => {
    const items = state.projectKeys.map((key) => {
      const name = getAt(state.value ?? undefined, `projects.${key}.name`);

      return item(state, `project:${key}`, typeof name === 'string' && name.trim() !== '' ? name : key);
    });

    return group(state, 'projects', 'Projects', state.projectKeys.length === 0 ? [add(state, 'New project', 'new-project')] : items, undefined, 'projects');
  },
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
        ...(environment !== undefined && manager.stale ? [{ command: 'manage-here', label: 'Use this environment', argument: key, primary: true, tip: "Name this environment's ID and address as the project's managing environment." }] : []),
        { command: 'remove-project', label: 'Remove project', argument: key, danger: true },
      ];

      const name = getAt(state.value ?? undefined, `projects.${key}.name`);

      return {
        ...settingsPage(state, typeof name === 'string' && name.trim() !== '' ? name : key, projectFields(state, key), buttons, [manager.note, ...copiedNotes(environment)], LEDE),
        details: [`Key: ${key}, fixed once created.`, sourcesNote(state), ...environmentLines(environment)],
      };
    }

    const { name: typed, touched } = state.newProject;

    return {
      ...newPage('New project'),
      lede: LEDE,
      notes: copiedNotes(environment),
      details: environmentLines(environment),
      newName: { label: 'Key', help: 'Lowercase letters, digits and hyphens, fixed once created. Environments that run the project know it by this key.', placeholder: 'acme-storefront', name: typed, error: typed === '' && !touched ? null : state.entryNameError('projects', typed.trim()) },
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
