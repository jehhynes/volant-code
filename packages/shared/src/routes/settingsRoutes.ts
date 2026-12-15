// The Settings editor's routes: reading, checking and saving settings.json from local and paired web pages.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Field } from '../settings/field.js';
import type { Issue } from '../settings/issue.js';
import type { Route } from './route.js';
import { isObject } from './schema.js';
import { themeSchema } from './themeRoutes.js';
import type { ThemeView } from './themeRoutes.js';
import type { Schema } from './schema.js';

export type { Field, Issue };

/** A JSON value as settings.json holds it. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** settings.json as the server read it: its value, or null and the error when it is not valid JSON. */
export interface SettingsFile {
  path: string;
  version: string | null;
  value: Json | undefined;
  error: string | null;
}

/** This environment as Settings › Sessions shows it: its ID, its tailnet page address or null, and the ID this folder had before a copy to another computer. */
export interface EnvironmentInfo {
  id: string;
  address: string | null;
  copiedFrom: string | null;
}

/** What `page-settings-read` answers. */
export interface EditorConfig {
  settings: SettingsFile;
  harnesses: readonly string[];
  /** Each harness's name, by ID. */
  harnessLabels: Readonly<Record<string, string>>;
  /** Each harness's settings, by ID. */
  harnessSettings: Readonly<Record<string, HarnessSettings>>;
  /** The harnesses that do not triage, which Settings › Triage does not offer. */
  noTriage?: readonly string[];
  templateVariables: readonly string[];
  sourceKinds: readonly string[];
  sourceLabels?: Readonly<Record<string, string>>;
  sourceFields?: Readonly<Record<string, readonly Field[]>>;
  inUse: Readonly<Record<string, number>>;
  enabled: Readonly<Record<string, boolean>>;
  configDir: string;
  /** settings.json's `repos` entries, each with its project, which a paired device reads only here, since it may not change them. */
  repos?: ReadonlyArray<{ name: string; folder: string; base?: string; projectKey?: string }>;
  /** Each listed repository's remote branches by its folder, which the Base field suggests; for the page on the server's computer only. */
  repoBranches?: Readonly<Record<string, readonly string[]>>;
  /** Whether each loaded source's tickets name their repository, so the source takes no `repository`. */
  namesRepository?: Readonly<Record<string, boolean>>;
  /** This environment, for the page on the server's computer only, which alone edits the projects. */
  environment?: EnvironmentInfo;
  /** The plugins settings.json names, which Settings › Plugins lists. */
  plugins?: readonly PluginInfo[];
  /** The themes Appearance's selects offer, the themes folder's first. */
  themes?: readonly ThemeView[];
  /** The themes folder, beside settings.json. */
  themesFolder?: string;
}

/** A plugin as Settings › Plugins shows it: its manifest's name and version, what it adds, its problem, and its fields. */
export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  /** What it adds, in words, such as `Source kind Forum`, `App`, `Routes`. */
  adds: readonly string[];
  problem: string | null;
  fields: readonly Field[];
}

/** Every error and warning of a draft, each at its settings path. */
export interface SettingsCheck {
  issues: Issue[];
}

const SCOPES: readonly string[] = ['file', 'source', 'playbook', 'warning'] satisfies readonly Issue['scope'][];

const isIssue = (value: unknown): value is Issue => isObject(value) && typeof value['path'] === 'string' && typeof value['message'] === 'string' && SCOPES.includes(value['scope'] as string);

/** `version` is the written file's, so the editor's next save names it. */
export interface SettingsSaved {
  saved: true;
  version: string;
}

/** A draft the server saves: the whole file's value, the version the editor read, and the config folder it read it from. */
/**
 * The settings.json shape a Settings editor reads and writes, which it sends with each read, check and save: 2 keeps each harness's settings
 * under `harnesses.<id>` and the default harness under `models.default`; 3 adds model references (`{ "follow": family }`) and a playbook's
 * `effort` and `speed`, which an editor of shape 2 would drop; 5 drops `models.generations`, which a paired editor of shape 4 would send. A page
 * of an earlier build sends an earlier shape or none, and the server refuses it rather than write its edits in the earlier shape.
 */
export const SETTINGS_SHAPE = 5;

/** Why the server refuses a Settings editor of an earlier shape. */
export const OLDER_SETTINGS_SHAPE = 'Settings changed format. Reload the page, then re-enter your unsaved changes.';

export type SettingsSave = {
  value: unknown;
  version: string | null;
  configDir?: string;
  shape?: number;
};

const shapeOf = (body: Record<string, unknown>): { shape?: number } => (typeof body['shape'] === 'number' ? { shape: body['shape'] } : {});

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry : '')) : []);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export function clone<T extends Json | undefined>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** The field types the editor draws: all but `map`. */
const DRAWN_TYPES = ['text', 'integer', 'boolean', 'list', 'path', 'select', 'key', 'model'];

/** The declared fields as the server sent them, leaving out one the editor cannot draw, such as a map. */
function drawnFields(value: unknown): Field[] {
  return Array.isArray(value) ? value.filter((field): field is Field => isObject(field) && typeof field['key'] === 'string' && typeof field['label'] === 'string' && DRAWN_TYPES.includes(String(field['type']))) : [];
}

/** A harness's settings as the server sent them. */
function harnessSettings(value: unknown): HarnessSettings {
  const entry = isObject(value) ? value : {};
  const launch = isObject(entry['launch']) ? entry['launch'] : {};

  return {
    fields: drawnFields(entry['fields']),
    permissionModes: strings(entry['permissionModes']),
    launch: { permissionMode: text(launch['permissionMode']) ?? '', model: text(launch['model']) ?? '', ...(typeof launch['mode'] === 'string' ? { mode: launch['mode'] } : {}) },
  };
}

/** `environment` as the server sent it, or null without a valid one. */
function environmentInfo(value: unknown): { environment: EnvironmentInfo } | null {
  return isObject(value) && typeof value['id'] === 'string'
    ? { environment: { id: value['id'], address: text(value['address']), copiedFrom: text(value['copiedFrom']) } }
    : null;
}

/** Reads the server's answer to `page-settings-read`, taking a missing or mistyped part as empty. */
export function parseConfig(body: Record<string, unknown>): EditorConfig {
  const settings = isObject(body['settings']) ? body['settings'] : {};
  const record = <T>(value: unknown, read: (entry: unknown) => T): Record<string, T> => (isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, read(entry)])) : {});

  return {
    settings: { path: text(settings['path']) ?? '', version: text(settings['version']), value: settings['value'] === undefined ? undefined : clone(settings['value'] as Json), error: text(settings['error']) },
    harnesses: strings(body['harnesses']),
    harnessLabels: record(body['harnessLabels'], (entry) => (typeof entry === 'string' ? entry : '')),
    harnessSettings: record(body['harnessSettings'], harnessSettings),
    noTriage: strings(body['noTriage']),
    templateVariables: strings(body['templateVariables']),
    sourceKinds: strings(body['sourceKinds']),
    sourceLabels: record(body['sourceLabels'], (entry) => typeof entry === 'string' ? entry : ''),
    sourceFields: record(body['sourceFields'], drawnFields),
    inUse: record(body['inUse'], (entry) => (typeof entry === 'number' ? entry : 0)),
    enabled: record(body['enabled'], (entry) => entry === true),
    configDir: text(body['configDir']) ?? '',
    repos: Array.isArray(body['repos'])
      ? body['repos'].flatMap((entry) =>
          isObject(entry) && typeof entry['name'] === 'string' && typeof entry['folder'] === 'string' ? [{ name: entry['name'], folder: entry['folder'], ...(typeof entry['base'] === 'string' ? { base: entry['base'] } : {}), ...(typeof entry['projectKey'] === 'string' ? { projectKey: entry['projectKey'] } : {}) }] : [],
        )
      : [],
    repoBranches: record(body['repoBranches'], strings),
    namesRepository: record(body['namesRepository'], (entry) => entry === true),
    plugins: Array.isArray(body['plugins'])
      ? body['plugins'].flatMap((entry) =>
          isObject(entry) && typeof entry['id'] === 'string' && typeof entry['name'] === 'string'
            ? [{ id: entry['id'], name: entry['name'], version: text(entry['version']) ?? '', adds: strings(entry['adds']), problem: text(entry['problem']), fields: drawnFields(entry['fields']) }]
            : [],
        )
      : [],
    themes: Array.isArray(body['themes']) ? body['themes'].flatMap((entry) => { const parsed = themeSchema.parse(entry); return 'error' in parsed ? [] : [parsed.value]; }) : [],
    themesFolder: text(body['themesFolder']) ?? '',
    ...(environmentInfo(body['environment']) ?? {}),
  };
}

/** A JSON object's schema, refusing anything else with `expected`. */
const object = <T>(expected: string, read: (body: Record<string, unknown>) => T | null): Schema<T> => ({
  parse: (value) => {
    const parsed = isObject(value) ? read(value) : null;

    return parsed === null ? { error: expected } : { value: parsed };
  },
});

/** settings.json with its version, and what the editor offers. */
export const SETTINGS_READ: Route<{ shape?: number }, EditorConfig> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-settings-read`,
  input: object('Expected {shape?}.', shapeOf),
  // The file and its folder must be named; the editor's offers default to none.
  response: object('Expected {settings, configDir, harnesses}.', (body) => (isObject(body['settings']) && typeof body['settings']['path'] === 'string' && typeof body['configDir'] === 'string' ? parseConfig(body) : null)),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The errors and warnings of a draft of settings.json. */
export const SETTINGS_CHECK: Route<{ settings: unknown; shape?: number }, SettingsCheck> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-settings-check`,
  input: object('Expected {settings, shape?}.', (body) => ('settings' in body ? { settings: body['settings'], ...shapeOf(body) } : null)),
  response: object('Expected {issues}, each with path, message and scope.', (body) => (Array.isArray(body['issues']) && body['issues'].every(isIssue) ? { issues: body['issues'] } : null)),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** Writes the whole settings.json; the server refuses with 409 and `{errors}` when the file changed since `version`, the config folder moved or the draft has errors. */
export const SETTINGS_SAVE: Route<SettingsSave, SettingsSaved> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-settings-save`,
  input: object('Expected {value, version, shape?}.', (body) => {
    const version = body['version'];

    // A config folder that is not text names none, so the save is not refused as moved.
    return 'value' in body && (version === null || typeof version === 'string')
      ? { value: body['value'], version, ...(typeof body['configDir'] === 'string' ? { configDir: body['configDir'] } : {}), ...shapeOf(body) }
      : null;
  }),
  response: object('Expected {saved, version}.', (body) => (body['saved'] === true && typeof body['version'] === 'string' ? { saved: true, version: body['version'] } : null)),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** A project's new key, and the settings.json version and config folder the editor read. */
export type ProjectRename = {
  from: string;
  to: string;
  version: string | null;
  configDir?: string;
  shape?: number;
};

/**
 * Renames a project's key on this machine: its tickets, `projects` and every entry's `project`. The server refuses with 409 and `{errors}`
 * when the file changed since `version`, the key is taken or invalid, or a pairing or a waiting notice names the project.
 */
export const SETTINGS_PROJECT_RENAME: Route<ProjectRename, SettingsSaved> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}settings-project-rename`,
  input: object('Expected {from, to, version, shape?}.', (body) => {
    const { from, to, version } = body;

    return typeof from === 'string' && typeof to === 'string' && (version === null || typeof version === 'string')
      ? { from, to, version, ...(typeof body['configDir'] === 'string' ? { configDir: body['configDir'] } : {}), ...shapeOf(body) }
      : null;
  }),
  response: SETTINGS_SAVE.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** A project to remove, and the settings.json version and config folder the editor read. */
export type ProjectRemove = {
  key: string;
  version: string | null;
  configDir?: string;
  shape?: number;
};

/**
 * Removes a project from settings.json on this machine. The server refuses with 409 and `{errors}` while a source, repository, playbook or
 * schedule names it or a work item of it is not done, or when the file changed since `version`.
 */
export const SETTINGS_PROJECT_REMOVE: Route<ProjectRemove, SettingsSaved> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}settings-project-remove`,
  input: object('Expected {key, version, shape?}.', (body) => {
    const { key, version } = body;

    return typeof key === 'string' && (version === null || typeof version === 'string') ? { key, version, ...(typeof body['configDir'] === 'string' ? { configDir: body['configDir'] } : {}), ...shapeOf(body) } : null;
  }),
  response: SETTINGS_SAVE.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** What a harness adds to settings.json: its settings, and those of them a session of it starts with. */
export interface HarnessSettings {
  /** Its settings in its own object of settings.json, `harnesses.<id>`, keyed from there, checked by their type when the file loads. */
  fields: readonly Field[];
  /** The permission modes its sessions can run in, which a playbook run in it may name. */
  permissionModes: readonly string[];
  /**
   * The keys of its fields that hold a new session's permission mode and model, which a task playbook's own override, and, for a harness whose
   * modes switch, `mode`: a select field of `SessionMode` values holding new sessions' mode.
   */
  launch: { permissionMode: string; model: string; mode?: string };
}
