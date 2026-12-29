// Copies a project's settings from another environment into the draft, for Join and Copy settings (docs/multi-environment.md § The web UI).
import type { EditorConfig, Json, JsonObject } from '@volant/shared/routes/settingsRoutes';
import { clone } from '@volant/shared/routes/settingsRoutes';
import { PROJECT_ENTRY_KEY } from '@volant/domain/settings/settings';
import { t } from '../../language/pageTexts.js';
import { getAt, isObject, setAt } from '../fields.js';
import type { ProjectJoin } from './projects.js';
import { sourceKind } from './sources.js';

type Offers = Pick<EditorConfig, 'sourceKinds' | 'sourceFields'>;

/** The draft with the copy, where its new repositories start in `repos`, how many it added, and what the page tells the operator. */
export interface ProjectCopy {
  value: JsonObject;
  repos: { from: number; count: number };
  notes: string[];
}

const listed = (parts: readonly string[]): string => (parts.length < 2 ? parts.join('') : t('settings.copy.list.label', { first: parts.slice(0, -1).join(', '), last: parts.at(-1)! }));

/**
 * Adds to `value` what it lacks of the project `join` as `read`, the settings of the environment `join.from`, holds it. An entry that exists
 * here is never changed. One whose name another project here uses is left out, and so is each source or schedule that names it, since an entry
 * may not name another project's. A repository's folder, and a source's `path` fields, are each computer's own, so they are left out too.
 */
export function copyProject(value: JsonObject, join: ProjectJoin, read: Pick<EditorConfig, 'settings' | 'repos'> & Offers, here: Offers): ProjectCopy {
  const { key, from } = join;
  const next = clone(value);
  const section = (name: string): JsonObject => (isObject(next[name]) ? next[name] : (next[name] = {}));
  const theirs = (name: string): Array<[string, JsonObject]> => {
    const entries = getAt(read.settings.value, name);

    return isObject(entries) ? Object.entries(entries).flatMap(([entry, body]) => (isObject(body) && body[PROJECT_ENTRY_KEY] === key ? [[entry, body] as [string, JsonObject]] : [])) : [];
  };
  const taken: string[] = [];
  const dependent: string[] = [];
  const left = { repos: new Set<Json | undefined>(), playbooks: new Set<Json | undefined>() };
  /** Whether to add an entry, given the one of its name here; noted where another project's holds the name. */
  const free = (what: string, own: Json | undefined): boolean => {
    if (own !== undefined && (!isObject(own) || own[PROJECT_ENTRY_KEY] !== key)) taken.push(what);
    return own === undefined;
  };

  const { color, abbreviation, managedBy } = join;
  const project = section('projects')[key];
  const names = !isObject(project) || project['managedBy'] === undefined;

  if (names) {
    section('projects')[key] = { ...(isObject(project) ? project : { name: join.name, ...(color === undefined ? {} : { color }), ...(abbreviation === undefined ? {} : { abbreviation }) }), managedBy: { ...managedBy } };
  }

  const own = Array.isArray(next['repos']) ? next['repos'] : [];
  const repos: Json[] = [];

  for (const { name, base } of (read.repos ?? []).filter((one) => one.projectKey === key)) {
    const here = own.find((one) => isObject(one) && one['name'] === name);

    if (free(t('settings.copy.repository.label', { name }), here)) repos.push({ [PROJECT_ENTRY_KEY]: key, name, folder: '', ...(base === undefined ? {} : { base }) });
    else if (isObject(here) && here[PROJECT_ENTRY_KEY] !== key) left.repos.add(name);
  }

  if (repos.length > 0) next['repos'] = [...own, ...repos];

  let playbooks = 0;

  for (const [name, body] of theirs('playbooks')) {
    const here = section('playbooks')[name];

    if (free(t('settings.copy.playbook.label', { name }), here)) {
      section('playbooks')[name] = clone(body);
      playbooks++;
    } else if (isObject(here) && here[PROJECT_ENTRY_KEY] !== key) left.playbooks.add(name);
  }

  const missing: string[] = [];
  let sources = 0;

  for (const [name, body] of theirs('sources')) {
    if (!free(t('settings.copy.source.label', { name }), section('sources')[name])) continue;

    if (left.repos.has(body['repository']) || left.playbooks.has(body['triagePlaybook'])) {
      dependent.push(t('settings.copy.source.label', { name }));
      continue;
    }

    const kind = sourceKind(read.settings.value, name);
    const paths = [...(here.sourceFields?.[kind] ?? []), ...(read.sourceFields?.[kind] ?? [])].filter((field) => field.type === 'path' && getAt(body, field.key) !== undefined);

    section('sources')[name] = paths.reduce((entry, field) => setAt(entry, field.key, undefined), clone(body));
    sources++;
    if (!here.sourceKinds.includes(kind)) missing.push(t('settings.copy.kindOfSource.label', { kind, name }));
  }

  let schedules = 0;

  for (const [name, body] of theirs('schedules')) {
    if (!free(t('settings.copy.schedule.label', { name }), section('schedules')[name])) continue;

    if (left.repos.has(body['repo']) || left.playbooks.has(body['playbook'])) {
      dependent.push(t('settings.copy.schedule.label', { name }));
      continue;
    }

    section('schedules')[name] = clone(body);
    schedules++;
  }

  // A section only looked at adds no empty object to the file.
  for (const name of ['playbooks', 'sources', 'schedules']) {
    if (value[name] === undefined && Object.keys(section(name)).length === 0) delete next[name];
  }

  const added = [
    ...(sources === 0 ? [] : [t('settings.copy.sources.label', { count: sources })]),
    ...(playbooks === 0 ? [] : [t('settings.copy.playbooks.label', { count: playbooks })]),
    ...(schedules === 0 ? [] : [t('settings.copy.schedules.label', { count: schedules })]),
    ...(repos.length === 0 ? [] : [t('settings.copy.repositories.label', { count: repos.length })]),
  ];

  return {
    value: next,
    repos: { from: own.length, count: repos.length },
    notes: [
      added.length === 0 ? t('settings.copy.nothing.note', { name: from.name }) : t('settings.copy.done.note', { name: from.name, copied: listed(added) }),
      ...(names ? [t('settings.copy.willManage.note', { name: join.machine })] : []),
      ...(added.length === 0 && !names ? [] : [t('settings.copy.unsaved.note')]),
      ...(repos.length === 0 ? [] : [t('settings.copy.folders.note')]),
      ...(taken.length === 0 ? [] : [t('settings.copy.namesTaken.note', { names: taken.join(', ') })]),
      ...(dependent.length === 0 ? [] : [t('settings.copy.dependent.note', { names: dependent.join(', ') })]),
      ...(missing.length === 0 ? [] : [t('settings.copy.kindsMissing.note', { kinds: missing.join(', ') })]),
    ],
  };
}
