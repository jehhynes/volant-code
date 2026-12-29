// The Settings editor's routes: reading, checking and saving settings.json from local and paired web pages.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Field } from '../settings/field.js';
import type { PluginIcon } from './pluginRoutes.js';
import type { Issue } from '../settings/issue.js';
import type { Route } from './route.js';
import { isObject } from './schema.js';
import { themeSchema } from './themeRoutes.js';
import type { ThemeView } from './themeRoutes.js';
import { updateInfo } from './updateRoutes.js';
import type { UpdateInfo } from './updateRoutes.js';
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

/**
 * This environment as Settings › This environment shows it: its ID, its tailnet page address or null, the ID this folder had before a copy to
 * another computer, and its operating system.
 */
export interface EnvironmentInfo {
  id: string;
  address: string | null;
  /** Why the page does not open at `address` now, with the command that serves it; null when it does, when Tailscale does not say, and with Tailscale off. */
  unserved: string | null;
  copiedFrom: string | null;
  os: string;
  /** Its version and what the last update check found; absent for a server built from source, which never checks. */
  update?: UpdateInfo;
}

/** What `page-settings-read` answers. */
export interface EditorConfig {
  settings: SettingsFile;
  /** Why the file is not in force, so the server runs the settings before it; null while it is, and absent from an older server, which does not say. */
  problem?: string | null;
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
  /** Whether each project of the settings in force has its auto-start on, which the database keeps; a project not saved yet is missing. */
  autoStart?: Readonly<Record<string, boolean>>;
  /** `sessions.autoStart` of the settings in force, which a file not in force can differ from. */
  autoStartAllowed?: boolean;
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
  /** Turned off, so nothing of it loads: in settings.json, or for an included plugin in this environment. */
  off: boolean;
  /** Included with Volant Code: it updates with Volant Code, and its switch is this environment's own, applied at once. */
  included?: boolean;
  /** What it adds, in words, such as `Source kind Forum`, `App`, `Routes`. */
  adds: readonly string[];
  /** Its manifest's description, which its card shows. */
  description?: string;
  /** The https address of its setup guide, which its card links. */
  guide?: string;
  /** Its app's icon, which its card shows. */
  icon?: PluginIcon;
  /** It dictates for the page's mics, so Settings › Display offers it. */
  dictation?: true;
  problem: string | null;
  fields: readonly Field[];
  /** The keys of its `secret` fields that hold a value in this environment; the values are never sent. */
  secrets?: readonly string[];
  /** For a plugin settings.json pins to a GitHub release, that release and what this computer runs. */
  release?: PluginRelease;
}

/** A plugin's release: the one installed on this computer, else the pin's; whether it is installed, which source runs, and whether its files changed. */
export interface PluginRelease {
  repository: string;
  tag: string;
  commit: string;
  sha256: string;
  installed: boolean;
  source: 'release' | 'development';
  /** settings.json names a development folder too, so the plugin's page offers to switch. */
  development: boolean;
  /** Its files changed since install, so it is off and its page offers Reinstall. */
  changed: boolean;
  /** The tag settings.json pins, and whether the release installed here is that pin. */
  pinTag: string;
  current: boolean;
  /** GitHub's numeric ID of the repository, by which the plugin index lists it. */
  repoId: number;
  /** The release installed here was listed in the plugin index at install. */
  listed: boolean;
  /** Its scan line, as verified at install and re-checked against this Volant Code's scan version policy, or null. */
  scan: string | null;
  /** The scan verified at install used a scan version that is now withdrawn. */
  scanWithdrawn: boolean;
  /** What the install read of the repository and release, which its card shows; null where it did not, or for a pin not installed here. */
  owner: string | null;
  publishedAt: string | null;
  license: string | null;
  description: string | null;
}

/** Every error and warning of a draft, each at its settings path. */
export interface SettingsCheck {
  issues: Issue[];
}

const SCOPES: readonly string[] = ['file', 'source', 'playbook', 'warning'] satisfies readonly Issue['scope'][];

const isIssue = (value: unknown): value is Issue => isObject(value) && typeof value['path'] === 'string' && typeof value['message'] === 'string' && SCOPES.includes(value['scope'] as string);

/** A draft's issues. */
export const issuesSchema: Schema<Issue[]> = { parse: (value) => (Array.isArray(value) && value.every(isIssue) ? { value } : { error: 'Expected issues, each with path, message and scope.' }) };

/** `version` is the written file's, so the editor's next save names it. */
export interface SettingsSaved {
  saved: true;
  version: string;
  /** Why the file written did not take effect, such as a plugin's source kind it put in force clashing with another's. */
  problem?: string;
}

/** A draft the server saves: the whole file's value, the version the editor read, and the config folder it read it from. */
/**
 * The settings.json shape a Settings editor reads and writes, which it sends with each read, check and save: 2 keeps each harness's settings
 * under `harnesses.<id>` and the default harness under `models.default`; 3 adds model references (`{ "follow": family }`) and a playbook's
 * `effort` and `speed`, which an editor of shape 2 would drop; 5 drops `models.generations`, which a paired editor of shape 4 would send;
 * 6 drops `projects.<key>.autoStart`, which the database keeps. A page
 * of an earlier build sends an earlier shape or none, and the server refuses it rather than write its edits in the earlier shape.
 */
export const SETTINGS_SHAPE = 6;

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
const DRAWN_TYPES = ['text', 'integer', 'boolean', 'list', 'path', 'select', 'key', 'model', 'secret'];

/** The declared fields as the server sent them, leaving out one the editor cannot draw, such as a map. */
/** Each plugin in `value` that names an ID and a name, as Settings › Plugins lists it. */
const pluginInfos = (value: unknown): PluginInfo[] =>
  Array.isArray(value)
    ? value.flatMap((entry) =>
        isObject(entry) && typeof entry['id'] === 'string' && typeof entry['name'] === 'string'
          ? [{ id: entry['id'], name: entry['name'], version: text(entry['version']) ?? '', off: entry['off'] === true, adds: strings(entry['adds']), problem: text(entry['problem']), fields: drawnFields(entry['fields']), ...(Array.isArray(entry['secrets']) ? { secrets: strings(entry['secrets']) } : {}), ...(entry['included'] === true ? { included: true } : {}), ...(typeof entry['description'] === 'string' ? { description: entry['description'] } : {}), ...(iconOf(entry['icon']) === null ? {} : { icon: iconOf(entry['icon'])! }), ...(text(entry['guide'])?.startsWith('https://') === true ? { guide: text(entry['guide'])! } : {}), ...(entry['dictation'] === true ? { dictation: true as const } : {}), ...pluginRelease(entry['release']) }]
          : [],
      )
    : [];

const pluginRelease = (value: unknown): { release?: PluginRelease } =>
  isObject(value) && ['repository', 'tag', 'commit', 'sha256'].every((key) => typeof value[key] === 'string') && (value['source'] === 'release' || value['source'] === 'development')
    ? {
        release: {
          repository: String(value['repository']),
          tag: String(value['tag']),
          commit: String(value['commit']),
          sha256: String(value['sha256']),
          installed: value['installed'] === true,
          source: value['source'],
          development: value['development'] === true,
          changed: value['changed'] === true,
          pinTag: text(value['pinTag']) ?? String(value['tag']),
          current: value['current'] !== false,
          repoId: typeof value['repoId'] === 'number' ? value['repoId'] : 0,
          listed: value['listed'] === true,
          scan: text(value['scan']),
          scanWithdrawn: value['scanWithdrawn'] === true,
          owner: text(value['owner']),
          publishedAt: text(value['publishedAt']),
          license: text(value['license']),
          description: text(value['description']),
        },
      }
    : {};

/** An icon as a plugin's manifest gives it, read as data; null for none. */
const iconOf = (value: unknown): PluginIcon | null => (isObject(value) && (typeof value['codicon'] === 'string' || typeof value['path'] === 'string') ? (value as unknown as PluginIcon) : null);

/** A release's tag and publication time, or null. */
const latestOf = (value: unknown): { tag: string; publishedAt: string | null } | null => (isObject(value) && typeof value['tag'] === 'string' ? { tag: value['tag'], publishedAt: text(value['publishedAt']) } : null);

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
  const update = isObject(value) ? updateInfo(value['update']) : null;

  return isObject(value) && typeof value['id'] === 'string'
    ? { environment: { id: value['id'], address: text(value['address']), unserved: text(value['unserved']), copiedFrom: text(value['copiedFrom']), os: text(value['os']) ?? '', ...(update === null ? {} : { update }) } }
    : null;
}

/** Reads the server's answer to `page-settings-read`, taking a missing or mistyped part as empty. */
export function parseConfig(body: Record<string, unknown>): EditorConfig {
  const settings = isObject(body['settings']) ? body['settings'] : {};
  const record = <T>(value: unknown, read: (entry: unknown) => T): Record<string, T> => (isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, read(entry)])) : {});

  return {
    settings: { path: text(settings['path']) ?? '', version: text(settings['version']), value: settings['value'] === undefined ? undefined : clone(settings['value'] as Json), error: text(settings['error']) },
    ...(typeof body['problem'] === 'string' || body['problem'] === null ? { problem: body['problem'] } : {}),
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
    autoStart: record(body['autoStart'], (entry) => entry === true),
    autoStartAllowed: body['autoStartAllowed'] !== false,
    configDir: text(body['configDir']) ?? '',
    repos: Array.isArray(body['repos'])
      ? body['repos'].flatMap((entry) =>
          isObject(entry) && typeof entry['name'] === 'string' && typeof entry['folder'] === 'string' ? [{ name: entry['name'], folder: entry['folder'], ...(typeof entry['base'] === 'string' ? { base: entry['base'] } : {}), ...(typeof entry['projectKey'] === 'string' ? { projectKey: entry['projectKey'] } : {}) }] : [],
        )
      : [],
    repoBranches: record(body['repoBranches'], strings),
    namesRepository: record(body['namesRepository'], (entry) => entry === true),
    plugins: pluginInfos(body['plugins']),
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
  response: object('Expected {saved, version}.', (body) =>
    body['saved'] === true && typeof body['version'] === 'string' ? { saved: true, version: body['version'], ...(typeof body['problem'] === 'string' ? { problem: body['problem'] } : {}) } : null,
  ),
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

/** Turns `project`'s auto-start on or off in the database, at once, whether or not the page's list shows the project; 409 for a project the settings in force do not name. */
export const SETTINGS_PROJECT_AUTO_START: Route<{ project: string; enabled: boolean }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}settings-project-auto-start`,
  input: object('Expected {project, enabled}.', ({ project, enabled }) => (typeof project === 'string' && typeof enabled === 'boolean' ? { project, enabled } : null)),
  response: object('Expected {done}.', (body) => (body['done'] === true ? { done: true } : null)),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The capability an environment names when it takes `PROJECT_MANAGER_SET`. */
export const PROJECT_MANAGER = 'project-manager';

/**
 * Names `project`'s managing environment in settings.json, in force when it answers, for a page of any environment that runs the project
 * (docs/multi-environment.md § Managing a project). An environment that takes the role from another turns the project's auto-start off with it.
 */
export const PROJECT_MANAGER_SET: Route<{ project: string; managedBy: { id: string; address?: string } }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}settings-project-manager`,
  input: object('Expected {project, managedBy: {id, address?}}.', (body) => {
    const { project, managedBy } = body;

    return typeof project === 'string' && isObject(managedBy) && typeof managedBy['id'] === 'string' && (managedBy['address'] === undefined || typeof managedBy['address'] === 'string')
      ? { project, managedBy: { id: managedBy['id'], ...(typeof managedBy['address'] === 'string' ? { address: managedBy['address'] } : {}) } }
      : null;
  }),
  response: object('Expected {done}.', (body) => (body['done'] === true ? { done: true } : null)),
  access: { localOnly: false, scope: 'page', project: 'machine' },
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

/**
 * Add plugin folder…'s look at a folder on this computer, read as data with nothing imported: the plugin as Settings › Plugins would list it, the
 * `path` settings.json names it by, and `link` when the folder is outside the home folder, so Add makes `~/volant-plugins/<id>` lead to it; 409
 * with why it is refused.
 */
export const PLUGIN_INSPECT: Route<{ folder: string }, { plugin: PluginInfo; path: string; link: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-inspect`,
  input: object('Expected {folder}.', (body) => (typeof body['folder'] === 'string' ? { folder: body['folder'] } : null)),
  response: object('Expected {plugin, path, link}.', (body) => {
    const [plugin] = pluginInfos([body['plugin']]);

    return plugin !== undefined && typeof body['path'] === 'string' && typeof body['link'] === 'boolean' ? { plugin, path: body['path'], link: body['link'] } : null;
  }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** Makes `~/volant-plugins/<id>` a junction or symbolic link to `folder`, or keeps one that leads there; its path, or 409 when that name is taken. */
export const PLUGIN_LINK: Route<{ folder: string; id: string }, { path: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-link`,
  input: object('Expected {folder, id}.', (body) => (typeof body['folder'] === 'string' && typeof body['id'] === 'string' ? { folder: body['folder'], id: body['id'] } : null)),
  response: object('Expected {path}.', (body) => (typeof body['path'] === 'string' ? { path: body['path'] } : null)),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/**
 * Reads settings.json again with each plugin's changed server module imported anew, and answers the plugins as Settings › Plugins lists them,
 * with why the file was refused, or null.
 */
export const PLUGIN_RELOAD: Route<Record<string, never>, { plugins: PluginInfo[]; problem: string | null }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-reload`,
  input: { parse: () => ({ value: {} }) },
  response: object('Expected {plugins, problem}.', (body) => (Array.isArray(body['plugins']) && (body['problem'] === null || typeof body['problem'] === 'string') ? { plugins: pluginInfos(body['plugins']), problem: body['problem'] } : null)),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/**
 * Turns included plugin `id` on or off in this environment, at once, and answers the plugins as Settings › Plugins lists them, with why the
 * settings were refused, in which case the choice stays as it was.
 */
export const PLUGIN_ENABLE: Route<{ id: string; on: boolean }, { plugins: PluginInfo[]; problem: string | null }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-enable`,
  input: object('Expected {id, on}.', (body) => (typeof body['id'] === 'string' && typeof body['on'] === 'boolean' ? { id: body['id'], on: body['on'] } : null)),
  response: PLUGIN_RELOAD.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The longest secret a plugin's setting takes, in characters. */
const SECRET_MAX = 10_000;

/**
 * Keeps the value typed for plugin `id`'s `secret` field `key` in this environment, or removes it with null, at once, and answers the plugins as
 * Settings › Plugins lists them, which say only that it is set. A paired device may set one, as it may a plugin's other fields.
 */
export const PLUGIN_SECRET: Route<{ id: string; key: string; value: string | null }, { plugins: PluginInfo[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-secret`,
  input: object('Expected {id, key, value}, value as text or null.', (body) => {
    const { id, key, value } = body;
    const given = typeof value === 'string' ? value.trim() : value;

    return typeof id === 'string' && typeof key === 'string' && (given === null || (typeof given === 'string' && given !== '' && given.length <= SECRET_MAX)) ? { id, key, value: given } : null;
  }),
  response: object('Expected {plugins}.', (body) => (Array.isArray(body['plugins']) ? { plugins: pluginInfos(body['plugins']) } : null)),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** A GitHub release staged for Install and turn on's confirm: the plugin as its manifest declares it, where it comes from, and the tag this computer runs now. */
export interface ReleaseInspection {
  /** Names the staged copy that Install and turn on installs. */
  token: string;
  plugin: PluginInfo;
  owner: string;
  description: string | null;
  /** The release's publication time and the repository's license (SPDX ID), which the install record keeps for its card; null where GitHub gives none. */
  publishedAt: string | null;
  license: string | null;
  repository: string;
  tag: string;
  commit: string;
  sha256: string;
  installed: string | null;
  /** The commit and zip SHA-256 settings.json pinned, or this computer installed, for the same tag, where they differ from these. */
  changed: { commit: string; sha256: string; since: 'pinned' | 'install' } | null;
  /** The machine names of the paired environments "Also update my other environments" installs on. */
  environments: string[];
  /** Whether the plugin index lists its repository; a listed release's scan record was verified. */
  listed: boolean;
  /** A listed release's scan line, its details (findings, unexplained hits, files not read, scan version and policy revision) and its run. */
  scan: { line: string; details: string[]; runUrl: string } | null;
  /** A listed plugin's open reports, or null where the count is unavailable. */
  reports: { open: number; url: string } | null;
}

/** An environment's answer to "Also update my other environments": whether the release runs there, and what happened in words. */
export interface EnvironmentInstall {
  machine: string;
  done: boolean;
  message: string;
}

/** Downloading a release and unpacking it under the archive rules can take a while. */
const RELEASE_MS = 180_000;

/**
 * Install from GitHub…'s look at a repository's latest release, or its release `tag`, with the operator's gh: downloaded into a new staging
 * folder, checked against its checksums, extracted under the archive rules and read as data, with nothing run; 409 with why it is refused.
 */
export const PLUGIN_RELEASE_INSPECT: Route<{ repository: string; tag?: string }, ReleaseInspection> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-release-inspect`,
  input: object('Expected {repository, tag?}.', (body) =>
    typeof body['repository'] === 'string' && (body['tag'] === undefined || typeof body['tag'] === 'string') ? { repository: body['repository'], ...(typeof body['tag'] === 'string' ? { tag: body['tag'] } : {}) } : null,
  ),
  response: object('Expected a release inspection.', (body) => {
    const [plugin] = pluginInfos([body['plugin']]);
    const texts = ['token', 'owner', 'repository', 'tag', 'commit', 'sha256'].map((key) => text(body[key]));

    return plugin === undefined || texts.includes(null)
      ? null
      : {
          token: texts[0]!,
          plugin,
          owner: texts[1]!,
          description: text(body['description']),
          publishedAt: text(body['publishedAt']),
          license: text(body['license']),
          repository: texts[2]!,
          tag: texts[3]!,
          commit: texts[4]!,
          sha256: texts[5]!,
          installed: text(body['installed']),
          changed: changedOf(body['changed']),
          environments: strings(body['environments']),
          listed: body['listed'] === true,
          scan: isObject(body['scan']) && typeof body['scan']['line'] === 'string' && typeof body['scan']['runUrl'] === 'string' ? { line: body['scan']['line'], details: strings(body['scan']['details']), runUrl: body['scan']['runUrl'] } : null,
          reports: reportsOf(body['reports']),
        };
  }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: RELEASE_MS,
};

const reportsOf = (value: unknown): { open: number; url: string } | null =>
  isObject(value) && typeof value['open'] === 'number' && typeof value['url'] === 'string' ? { open: value['open'], url: value['url'] } : null;

const changedOf = (value: unknown): ReleaseInspection['changed'] =>
  isObject(value) && typeof value['commit'] === 'string' && typeof value['sha256'] === 'string' && (value['since'] === 'pinned' || value['since'] === 'install') ? { commit: value['commit'], sha256: value['sha256'], since: value['since'] } : null;

const environmentInstalls = (value: unknown): EnvironmentInstall[] =>
  Array.isArray(value) ? value.flatMap((one) => (isObject(one) && typeof one['machine'] === 'string' && typeof one['done'] === 'boolean' && typeof one['message'] === 'string' ? [{ machine: one['machine'], done: one['done'], message: one['message'] }] : [])) : [];

/** Installing here, then on each paired environment, can take a release's time for each. */
const EVERYWHERE_MS = 2 * RELEASE_MS + 30_000;

/**
 * Install and turn on: installs the release the inspection `token` names and starts it, restoring the version before where it fails to start;
 * with `pinOnly` (Set release pin), only pins it in settings.json beside the development folder. With `everywhere`, once that succeeded, each
 * paired environment installs the same pinned tag and digest. Whether it runs, what happened in words, and each environment's answer; 409
 * where the inspection is gone.
 */
export const PLUGIN_RELEASE_INSTALL: Route<{ token: string; pinOnly?: boolean; everywhere?: boolean }, { done: boolean; message: string; others: EnvironmentInstall[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-release-install`,
  input: object('Expected {token, pinOnly?, everywhere?}.', (body) =>
    typeof body['token'] === 'string' ? { token: body['token'], ...(body['pinOnly'] === true ? { pinOnly: true } : {}), ...(body['everywhere'] === true ? { everywhere: true } : {}) } : null,
  ),
  response: object('Expected {done, message, others}.', (body) =>
    typeof body['done'] === 'boolean' && typeof body['message'] === 'string' ? { done: body['done'], message: body['message'], others: environmentInstalls(body['others']) } : null,
  ),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: EVERYWHERE_MS,
};

/** A pinned plugin's update check: the newer latest release offered, or null; and why none is offered where that is not plain, or null. */
export interface PluginUpdate {
  id: string;
  latest: string | null;
  note: string | null;
  /** The installed release's tag or zip changed, so the page offers to install the release again. */
  changed?: true;
}

/**
 * The update check of the pinned plugins, from each repository's latest release with the operator's gh: of plugin `id` now, on its page, or of
 * every pinned plugin, as Settings › Plugins opens, at most once a day.
 */
export const PLUGIN_UPDATES: Route<{ id?: string }, { updates: PluginUpdate[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-updates`,
  input: object('Expected {id?}.', (body) => (body['id'] === undefined ? {} : typeof body['id'] === 'string' ? { id: body['id'] } : null)),
  response: object('Expected {updates}.', (body) =>
    Array.isArray(body['updates'])
      ? { updates: body['updates'].flatMap((one) => (isObject(one) && typeof one['id'] === 'string' ? [{ id: one['id'], latest: text(one['latest']), note: text(one['note']), ...(one['changed'] === true ? { changed: true as const } : {}) }] : [])) }
      : null,
  ),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: RELEASE_MS,
};

/** Use development folder or Use release: records the source this computer runs plugin `id` from and starts it; the plugins, and why it does not run, or null. */
export const PLUGIN_SOURCE: Route<{ id: string; source: 'release' | 'development' }, { plugins: PluginInfo[]; problem: string | null }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-source`,
  input: object('Expected {id, source}.', (body) => (typeof body['id'] === 'string' && (body['source'] === 'release' || body['source'] === 'development') ? { id: body['id'], source: body['source'] } : null)),
  response: object('Expected {plugins, problem}.', (body) => (Array.isArray(body['plugins']) && (body['problem'] === null || typeof body['problem'] === 'string') ? { plugins: pluginInfos(body['plugins']), problem: body['problem'] } : null)),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** A plugin the plugin index lists, as Browse shows it: its entry, its availability (null where status.json was not read) and its open reports (null where reports.json was not). */
export interface IndexPlugin {
  id: string;
  name: string;
  description: string;
  author: string;
  repository: string;
  repoId: number;
  available: true | string | null;
  reports: { open: number; url: string } | null;
  /** From status.json, for display: the repository's current owner and license, and its latest release; null where it does not say. */
  owner: string | null;
  license: string | null;
  latest: { tag: string; publishedAt: string | null } | null;
}

/** Browse: the plugins the plugin index lists, read with the operator's gh; 409 with "Could not read the plugin index." and why. */
export const PLUGIN_INDEX: Route<Record<string, never>, { plugins: IndexPlugin[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-index`,
  input: { parse: () => ({ value: {} }) },
  response: object('Expected {plugins}.', (body) =>
    Array.isArray(body['plugins'])
      ? {
          plugins: body['plugins'].flatMap((one) =>
            isObject(one) && ['id', 'name', 'description', 'author', 'repository'].every((key) => typeof one[key] === 'string') && typeof one['repoId'] === 'number'
              ? [
                  {
                    id: String(one['id']),
                    name: String(one['name']),
                    description: String(one['description']),
                    author: String(one['author']),
                    repository: String(one['repository']),
                    repoId: one['repoId'],
                    available: one['available'] === true ? true : text(one['available']),
                    reports: reportsOf(one['reports']),
                    owner: text(one['owner']),
                    license: text(one['license']),
                    latest: latestOf(one['latest']),
                  },
                ]
              : [],
          ),
        }
      : null,
  ),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  // gh reads three files, each in up to 30 s.
  timeoutMs: 60_000,
};

/**
 * A repository settings.json's `pluginRepositories` adds to Browse, unlisted, as this environment's gh reads it: its plugin's ID (from its latest
 * release's zip, null where none was read), its description, owner, license and latest release, and whether it is available here, or why not.
 */
export interface AddedPlugin {
  /** `owner/name`, as settings.json holds it. */
  repository: string;
  url: string;
  id: string | null;
  description: string | null;
  owner: string | null;
  license: string | null;
  latest: { tag: string; publishedAt: string | null } | null;
  available: true | string;
}

const addedPlugins = (body: Record<string, unknown>): { plugins: AddedPlugin[] } | null =>
  Array.isArray(body['plugins'])
    ? {
        plugins: body['plugins'].flatMap((one) =>
          isObject(one) && typeof one['repository'] === 'string' && typeof one['url'] === 'string' && (one['available'] === true || typeof one['available'] === 'string')
            ? [{ repository: one['repository'], url: one['url'], id: text(one['id']), description: text(one['description']), owner: text(one['owner']), license: text(one['license']), latest: latestOf(one['latest']), available: one['available'] as true | string }]
            : [],
        ),
      }
    : null;

/** Browse's added repositories (settings.json's `pluginRepositories`), each read with this environment's gh. */
export const PLUGIN_REPOSITORIES: Route<Record<string, never>, { plugins: AddedPlugin[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-repositories`,
  input: { parse: () => ({ value: {} }) },
  response: object('Expected {plugins}.', addedPlugins),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  // gh reads two answers per repository, each in up to 30 s.
  timeoutMs: 120_000,
};

/**
 * Add from GitHub…: checks that this environment's gh reads repository `owner/name` and that its latest release is a plugin release, then adds it
 * to settings.json's `pluginRepositories`; it installs nothing. Answers the added repositories, or 409 with why not.
 */
export const PLUGIN_REPOSITORY_ADD: Route<{ repository: string }, { plugins: AddedPlugin[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-repository-add`,
  input: object('Expected {repository}.', (body) => (typeof body['repository'] === 'string' ? { repository: body['repository'] } : null)),
  response: object('Expected {plugins}.', addedPlugins),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: 120_000,
};

/** Remove from Browse: takes repository `owner/name` out of settings.json's `pluginRepositories`; an installed copy stays. */
export const PLUGIN_REPOSITORY_REMOVE: Route<{ repository: string }, { plugins: AddedPlugin[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-repository-remove`,
  input: object('Expected {repository}.', (body) => (typeof body['repository'] === 'string' ? { repository: body['repository'] } : null)),
  response: object('Expected {plugins}.', addedPlugins),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: 120_000,
};
