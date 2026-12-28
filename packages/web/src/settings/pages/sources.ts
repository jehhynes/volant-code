import { builtInSource } from '@volant/domain/sources/builtInSources';
import type { EditorConfig, Json } from '@volant/shared/routes/settingsRoutes';
import { SOURCE_FIELDS } from '@volant/domain/settings/sections';
import { PROJECT_ENTRY_KEY } from '@volant/domain/settings/settings';
import { t } from '../../language/pageTexts.js';
import { type Field, type Section, declaredAt, declaredField, getAt, isObject, setAt, withCurrent } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { managerOf } from './projects.js';
import { repoOptions } from './repos.js';
import { type NavEntry, type SettingsPage, add, entryPages, group, item, named, newPage, settingsPage } from '../settingsPage.js';

/** A source kind's name as the server gives it, else the kind. */
const sourceLabel = (kind: string, config?: EditorConfig): string => config?.sourceLabels?.[kind] ?? kind;

/** The keys every source has, which a change of kind keeps because each plugin rejects another's: the declared fields, and its project, which no field shows. */
export const COMMON_SOURCE_KEYS = [PROJECT_ENTRY_KEY, ...SOURCE_FIELDS.map((entry) => entry.key)];

/** A source's `kind`, or its name when it sets none. */
export function sourceKind(settings: Json | undefined | null, name: string): string {
  const kind = getAt(settings ?? undefined, `sources.${name}.kind`);

  return typeof kind === 'string' && kind !== '' ? kind : name;
}

/** A source's title: its kind's label, such as GitHub, or for a source named apart from its kind, the name and that label. */
export function sourceTitle(state: EditorState, name: string): string {
  const kind = sourceKind(state.value, name);

  return kind === name ? sourceLabel(name, state.config) : `${name} (${sourceLabel(kind, state.config)})`;

}

/**
 * A source's page: its kind's own fields under Connection and Advanced, and the keys every source has, with the kind under Advanced, since it
 * rarely changes once the source works.
 */
export function sourceFields(state: EditorState, name: string): Section[] {
  const path = `sources.${name}`;
  const value = state.value ?? undefined;
  const common = (key: string): Field => declaredAt(SOURCE_FIELDS, path, key);
  const triage = state.playbookNames.filter((entry) => state.playbookValue(entry)?.kind === 'triage').map((entry) => ({ value: entry, label: entry }));
  const choices: Readonly<Record<string, Partial<Field>>> = {
    kind: { kind: 'select', options: withCurrent([{ value: '', label: t('settings.sources.kind.sameAsName.label', { name }) }, ...state.config.sourceKinds.map((entry) => ({ value: entry, label: sourceLabel(entry, state.config) }))], getAt(value, `${path}.kind`)) },
    namespace: { kind: 'select', options: withCurrent([{ value: '', label: t('settings.sources.namespace.every.label') }, ...state.namespaces.map((entry) => ({ value: entry, label: entry }))], getAt(value, `${path}.namespace`)) },
    triagePlaybook: { kind: 'select', options: withCurrent([{ value: '', label: t('settings.none.label') }, ...triage], getAt(value, `${path}.triagePlaybook`)) },
    setupPrompt: { kind: 'prompt' },
    repository: { kind: 'select', options: repoOptions(state, getAt(value, `${path}.repository`)) },
  };
  const fields = (keys: readonly string[]): Field[] => keys.map((key) => ({ ...common(key), ...choices[key] }));
  const kind = sourceKind(value, name);
  const options = (state.config.sourceFields?.[kind] ?? []).map((entry) => ({ field: declaredField(entry, `${path}.${entry.key}`), advanced: entry.advanced === true }));
  const plain = options.filter((entry) => !entry.advanced).map((entry) => entry.field);
  const advanced = [...fields(['kind']), ...options.filter((entry) => entry.advanced).map((entry) => entry.field)];
  const sections: Section[] = plain.length > 0 ? [{ heading: t('settings.sources.connection.label'), fields: plain }] : [];

  // A source whose tickets name their repository takes none; one that is not loaded yet offers it.
  const names = state.config.namesRepository?.[name] === true;

  sections.push({ heading: t('settings.sources.work.label'), fields: fields([...(names ? [] : ['repository']), 'namespace', 'triagePlaybook', 'setupPrompt', 'explorerFolders', 'pollIntervalSeconds']) });

  if (advanced.length > 0) {
    sections.push({ heading: t('settings.advanced.page.label'), fields: advanced, advanced: true });
  }

  return sections;
}

function newSourceKind(state: EditorState): string {
  return state.newSource.kind || state.config.sourceKinds[0] || '';
}

function newSourceError(state: EditorState): string | null {
  const name = state.newSource.name.trim();

  return builtInSource(name) === null ? state.entryNameError('sources', name) : t('settings.sources.nameReserved.error', { name });
}

export const SOURCES: SettingsPage = {
  category: 'project',
  key: 'sources',
  holds: (page) => page === 'new-source' || named(page, 'source:') !== null,
  entry: (state) => {
    const sources = state.sourceNames;
    // Only the managing environment's sources turn on and off.
    const joined = state.project !== null && managerOf(state, state.project).other;
    const entries: NavEntry[] = sources.map((name) => item(state, `source:${name}`, sourceTitle(state, name), joined || state.config.enabled[name] === true ? undefined : t('common.off.label')));

    // A kind's shortcut names its source after the kind, so it is offered only while no project has a source of that name.
    const taken = isObject(state.value?.['sources']) ? Object.keys(state.value['sources']) : [];

    for (const kind of state.config.sourceKinds.filter((entry) => !taken.includes(entry))) {
      entries.push({ kind: 'add', key: `add-source:${kind}`, label: t('settings.sources.newOfKind.label', { kind: sourceLabel(kind, state.config) }), addSource: kind, current: false, dirty: false, errors: false });
    }

    entries.push(add(state, t('settings.sources.new.label'), 'new-source'));
    return group(state, 'sources', t('settings.sources.page.label'), entries, undefined, 'sources');
  },
  ...entryPages('sources', (state) => state.sourceNames, sourceFields),
  view: (state, page) => {
    const name = named(page, 'source:');

    if (name !== null) {
      const kind = sourceKind(state.value, name);
      const notes = state.config.sourceKinds.includes(kind) ? [] : [t('settings.sources.kindMissing.note', { kind })];

      return settingsPage(state, sourceTitle(state, name), sourceFields(state, name), [{ command: 'remove-source', label: t('settings.sources.remove.label'), argument: name, danger: true }], notes);
    }

    const typed = state.newSource.name;

    return {
      ...newPage(t('settings.sources.new.label')),
      newName: {
        label: t('settings.newEntry.name.label'),
        help: t('settings.sources.new.help'),
        placeholder: t('settings.sources.new.placeholder'),
        name: typed,
        error: state.waits('new-source', true) ? null : newSourceError(state),
        kinds: state.config.sourceKinds.map((kind) => ({ value: kind, label: sourceLabel(kind, state.config) })),
        kind: newSourceKind(state),
      },
    };
  },
  create: (state, value) => {
    if (newSourceError(state) !== null) {
      state.show('new-source');
      return null;
    }

    const name = state.newSource.name.trim();
    const kind = newSourceKind(state);

    state.newSource = { name: '', kind: '' };
    state.hold('new-source');
    return { value: setAt(value, `sources.${name}`, state.inProject(kind === name ? {} : { kind })), page: `source:${name}` };
  },
  name: (state, part, text) => {
    state.newSource = { ...state.newSource, [part === 'kind' ? 'kind' : 'name']: text };
  },
};
