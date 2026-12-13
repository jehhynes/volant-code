// Rename key and Remove project (a project's General page in Settings): each one machine's own act. Rename key gives a project a new key in its tickets
// and settings.json, so two machines that both hold the key stop sharing it; Remove project takes an empty project out of settings.json.
import type { HarnessDeclarations } from '@volant/domain/contract/harness';
import { PROJECT_ENTRY_KEY, PROJECT_KEY } from '@volant/domain/settings/settings';
import type { Store } from '../db/store.js';
import type { PluginSet } from '../sources/plugins.js';
import { readSettingsFile, saveSettings } from './config.js';
import type { SaveResult } from './config.js';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The settings sections whose entries each name their project: maps by name, and `repos`, a list. */
const ENTRY_SECTIONS = ['sources', 'schedules', 'playbooks'] as const;

/** `value` with project `from` keyed `to` in `projects`, in its place, and in every entry's `projectKey`. */
export function renamedSettings(value: Json, from: string, to: string): Json {
  const rename = (entry: unknown): unknown => (isObject(entry) && entry[PROJECT_ENTRY_KEY] === from ? { ...entry, [PROJECT_ENTRY_KEY]: to } : entry);
  const projects = value['projects'] as Json;
  const next: Json = { ...value, projects: Object.fromEntries(Object.entries(projects).map(([key, project]) => [key === from ? to : key, project])) };

  for (const section of ENTRY_SECTIONS) {
    const entries = value[section];

    if (isObject(entries)) {
      next[section] = Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, rename(entry)]));
    }
  }

  if (Array.isArray(value['repos'])) {
    next['repos'] = value['repos'].map(rename);
  }

  return next;
}

/** What each kind of link row is called in a refusal. */
const LINK_ROWS = { grants: 'a pairing another machine made with this one', peers: "this machine's pairing with the project's managing machine", notices: 'a notice still waiting to be sent' } as const;

export interface ProjectRenameDeps {
  configDir: string;
  harnesses: HarnessDeclarations;
  store: Pick<Store, 'transaction' | 'work' | 'link' | 'pageState'>;
  enabled(): ReadonlySet<string>;
  recorded(): Readonly<Record<string, string>>;
  /** Puts the saved settings in force before the command answers. */
  loadNow(): void;
  /** This environment's ID, under which its link rows are kept. */
  environment(): string;
}

/**
 * Renames project `from` to `to` on this machine: its tickets, its recent folders and settings.json together, in one store transaction that a refused save rolls
 * back, then puts the settings in force. Refuses while this machine's link rows name the project, or when the file changed since `version`.
 */
export function renameProject(deps: ProjectRenameDeps, plugins: PluginSet, from: string, to: string, version: string | null): SaveResult {
  const refused = (error: string): SaveResult => ({ errors: [error], version: null });
  const file = readSettingsFile(deps.configDir);
  const value = file.value;

  if (file.error !== null || !isObject(value) || !isObject(value['projects'])) {
    return refused(file.error ?? 'settings.json must hold an object whose projects is an object.');
  }

  if (!Object.hasOwn(value['projects'], from)) {
    return refused(`Settings has no project ${from}.`);
  }

  if (!PROJECT_KEY.test(to)) {
    return refused("A project's key must be lowercase letters, digits and hyphens.");
  }

  if (to === from || Object.hasOwn(value['projects'], to)) {
    return refused(`Settings already has a project with the key ${to}.`);
  }

  const linked = deps.store.link.naming(deps.environment(), from);

  if (linked.length > 0) {
    return refused(`${linked.map((kind) => LINK_ROWS[kind]).join(', and ')} names ${from}, so its key cannot change. Forget the pairing in Devices, or let the notice be answered, then rename it.`.replace(/^./, (first) => first.toUpperCase()));
  }

  try {
    const saved = deps.store.transaction(() => {
      deps.store.work.renameProject(from, to);
      deps.store.pageState.moveRecentFolders(from, to);

      const result = saveSettings(deps.configDir, renamedSettings(value, from, to), version, deps.harnesses, deps.enabled(), deps.recorded(), plugins);

      if (result.version === null) {
        throw new SaveRefused(result);
      }

      return result;
    });

    deps.loadNow();
    return saved;
  } catch (error) {
    if (error instanceof SaveRefused) {
      return error.result;
    }

    throw error;
  }
}

/** A refused save inside the rename's transaction, which rolls it back. */
class SaveRefused extends Error {
  constructor(readonly result: SaveResult) {
    super(result.errors.join(' '));
  }
}

/** The kind of entry each settings section holds, as a refusal names it. */
const ENTRY_KINDS = { sources: 'source', schedules: 'schedule', playbooks: 'playbook', repos: 'repository' } as const;

export type ProjectRemoveDeps = Pick<ProjectRenameDeps, 'configDir' | 'harnesses' | 'enabled' | 'recorded' | 'loadNow'> & { store: Pick<Store, 'work'> };

/**
 * Removes project `key` from settings.json on this machine and puts the settings in force. Refuses while an entry names it or a work item of
 * its tickets is not done, or when the file changed since `version`; its stored work stays as it is.
 */
export function removeProject(deps: ProjectRemoveDeps, plugins: PluginSet, key: string, version: string | null): SaveResult {
  const refused = (error: string): SaveResult => ({ errors: [error], version: null });
  const file = readSettingsFile(deps.configDir);
  const value = file.value;

  if (file.error !== null || !isObject(value) || !isObject(value['projects'])) {
    return refused(file.error ?? 'settings.json must hold an object whose projects is an object.');
  }

  if (!Object.hasOwn(value['projects'], key)) {
    return refused(`Settings has no project ${key}.`);
  }

  const named = Object.entries(ENTRY_KINDS).flatMap(([section, kind]) => {
    const entries = value[section];
    const list = Array.isArray(entries) ? entries.map((entry) => [isObject(entry) && typeof entry['name'] === 'string' ? entry['name'] : '', entry] as const) : isObject(entries) ? Object.entries(entries) : [];

    return list.filter(([, entry]) => isObject(entry) && entry[PROJECT_ENTRY_KEY] === key).map(([name]) => `${kind} ${name}`);
  });

  if (named.length > 0) {
    return refused(`Move or delete what this project holds first: ${named.join(', ')}.`);
  }

  const open = deps.store.work.openInProject(key);

  if (open > 0) {
    return refused(`${open === 1 ? 'A work item of this project is' : `${String(open)} work items of this project are`} not done. Mark ${open === 1 ? 'it' : 'them'} done or delete ${open === 1 ? 'it' : 'them'} first.`);
  }

  const { [key]: _removed, ...projects } = value['projects'];
  const result = saveSettings(deps.configDir, { ...value, projects }, version, deps.harnesses, deps.enabled(), deps.recorded(), plugins);

  if (result.version !== null) {
    deps.loadNow();
  }

  return result;
}
