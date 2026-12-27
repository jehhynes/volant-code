import { clone, OLDER_SETTINGS_SHAPE, PROJECT_MANAGER_SET, SETTINGS_CHECK, SETTINGS_PROJECT_REMOVE, SETTINGS_PROJECT_RENAME, SETTINGS_READ, SETTINGS_SAVE, SETTINGS_SHAPE } from '@volant/shared/routes/settingsRoutes';
import type { EnvironmentInfo, Json, PluginInfo, SettingsSaved } from '@volant/shared/routes/settingsRoutes';
import type { ThemeView } from '@volant/shared/routes/themeRoutes';
import type { Issue } from '@volant/shared/settings/issue';
import { REFUSAL } from '@volant/shared/routes/route';
import { ENVIRONMENT_ICON } from '@volant/shared/routes/pageRoutes';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import { PROJECT_ENTRY_KEY, REPOSITORY_NAME } from '@volant/domain/settings/settings';
import { TEMPLATE_VARIABLES } from '@volant/domain/settings/template';
import type { HarnessDeclarations } from '@volant/domain/contract/harness';
import type { Snapshot } from '../read-model/snapshot.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import { secretKeys } from '../sources/plugins.js';
import type { PluginRegistry, PluginSet } from '../sources/plugins.js';
import { checkIssues, pluginEntries, readSettingsFile, saveSettings } from './config.js';
import { repoBaseIssues, repoBranches } from './repoBases.js';
import type { Git } from '../git/command.js';
import type { Config } from './config.js';
import { removeProject, renameProject } from './projectRename.js';
import type { ProjectRenameDeps } from './projectRename.js';

export interface SettingsRoutesDeps {
  /** The folder holding settings.json. */
  configDir: string;
  harnesses: HarnessDeclarations;
  /** The plugins in force, and a draft's read as data, so Settings never imports a plugin's code before a save puts it in force. */
  plugins: Pick<PluginRegistry, 'current' | 'check'>;
  config(): Config;
  /** The sources turned on now. */
  enabled(): ReadonlySet<string>;
  /** The default repository each source's tickets record, which the file may not change. */
  recorded(): Readonly<Record<string, string>>;
  snapshot(): Snapshot;
  /** This environment's ID, address, the ID it was copied from and its system, which Settings › This environment shows. */
  environment(): Promise<EnvironmentInfo>;
  /** Keeps the icon every device shows for this environment, which Settings › This environment chooses. */
  setIcon(icon: EnvironmentIcon): void;
  /** The git the repositories' bases are read with; tests replace it. */
  git?: Git;
  /** The store Rename key writes the tickets' project in, and how it puts the renamed settings in force. */
  rename: Pick<ProjectRenameDeps, 'store' | 'loadNow' | 'environment'>;
  /** What Settings › Plugins lists of the plugins in force; none when left out. */
  pluginInfos?: () => PluginInfo[];
  /** The themes Appearance's selects offer, and the themes folder; none when left out. */
  themes?: () => { themes: ThemeView[]; themesFolder: string };
  /**
   * Puts settings.json in force now, with the new plugins it names imported and running, so a save's answer and the read after it show them;
   * answers why the file was refused, or null.
   */
  activate?: () => Promise<string | null>;
}

/** A page of an earlier build reads and writes settings.json in its earlier shape, so its Settings editor is refused until it reloads. */
const OLDER_SHAPE_REPLY = { status: 409 as const, body: { error: OLDER_SETTINGS_SHAPE } };

const LOCAL_ONLY_REPLY = {
  status: 403 as const,
  body: { error: 'Do this from the page on the computer that runs Volant Code.', code: REFUSAL.localOnly },
};

/** What checking and saving a draft made on this computer reads. */
export type DraftDeps = Pick<SettingsRoutesDeps, 'configDir' | 'harnesses' | 'plugins' | 'enabled' | 'recorded' | 'git' | 'activate'>;

/** The issues of a draft made on this computer, by its page or a command. */
export async function checkDraft({ configDir, harnesses, plugins, enabled, recorded, git }: DraftDeps, settings: unknown): Promise<Issue[]> {
  const draft = await plugins.check(pluginEntries(settings, harnesses) ?? []);
  const bases = await repoBaseIssues(settings, harnesses, git);

  return [...checkIssues(settings, harnesses, enabled(), recorded(), draft, readSettingsFile(configDir).value ?? null), ...bases];
}

/** Saves a draft made on this computer over `version` and puts it in force, or says why it is refused. */
export async function saveDraft(deps: DraftDeps, value: unknown, version: string | null): Promise<{ errors: string[] } | SettingsSaved> {
  const { configDir, harnesses, plugins, enabled, recorded } = deps;
  const draft = await plugins.check(pluginEntries(value, harnesses) ?? []);
  // By the draft's manifests, for a plugin it adds, and by those in force, for one whose folder it moves or takes out.
  const secrets = [...secretsIn(value, draft), ...secretsIn(value, plugins.current)];

  if (secrets.length > 0) {
    return { errors: [...new Set(secrets.map(({ id, key }) => `plugins.${id}.${key} is a secret, which settings.json does not hold. Enter it on the plugin's page.`))] };
  }

  const result = saveSettings(configDir, value, version, harnesses, enabled(), recorded(), draft);

  return result.version === null ? { errors: result.errors } : inForce(deps, result.version);
}

/** A save's answer once the file is in force, with why it did not take effect where it was refused. */
async function inForce({ activate }: Pick<DraftDeps, 'activate'>, version: string): Promise<SettingsSaved> {
  const refused = (await activate?.()) ?? null;

  return { saved: true, version, ...(refused === null ? {} : { problem: `settings.json was saved, but it did not take effect: ${refused}` }) };
}

/** The Settings editor's routes: settings.json read with what the editor offers, a draft checked, and saved. */
export function settingsRoutes(deps: SettingsRoutesDeps): RouteHandler[] {
  const { configDir, harnesses, plugins, config, enabled, recorded, snapshot, environment, setIcon, git, rename, pluginInfos, themes } = deps;
  // A plugin's fields come with the plugins in force, so the tree is built for each request.
  const remoteAllow = () => buildRemoteAllowTree(harnesses, plugins.current);
  const cleared = (value: unknown): unknown => withoutSecrets(value, plugins.current);

  /** Why a write from a Settings window that read another config folder is refused, or null; a body without `configDir` names none. */
  const movedFrom = (read: unknown): string | null =>
    typeof read === 'string' && read !== configDir ? `The config folder is now ${configDir}, not ${read}. Settings reads it again; make your change there.` : null;

  return [
    handleRoute(SETTINGS_READ, async ({ shape }, context) => {
      if (shape !== SETTINGS_SHAPE) {
        return OLDER_SHAPE_REPLY;
      }

      const read = readSettingsFile(configDir);
      const file = { ...read, value: cleared(read.value) as typeof read.value };
      const settings = context.remote && isPlainObject(file.value) ? { ...file, value: projectRemote(file.value, remoteAllow()) } : file;

      return {
        status: 200,
        body: {
          settings,
          problem: config().settingsError,
          configDir,
          harnesses: harnesses.map(([id]) => id),
          harnessLabels: Object.fromEntries(harnesses.map(([id, { label }]) => [id, label])),
          harnessSettings: Object.fromEntries(harnesses.map(([id, { settings }]) => [id, settings])),
          noTriage: harnesses.flatMap(([id, { noTriage }]) => (noTriage === undefined ? [] : [id])),
          templateVariables: [...TEMPLATE_VARIABLES],
          sourceKinds: plugins.current.all().map((plugin) => plugin.kind),
          sourceLabels: Object.fromEntries(plugins.current.all().map((plugin) => [plugin.kind, plugin.label])),
          sourceFields: Object.fromEntries(plugins.current.all().map((plugin) => [plugin.kind, plugin.settings.fields])),
          plugins: pluginInfos?.() ?? [],
          ...(themes?.() ?? {}),
          inUse: openPlaybooks(snapshot()),
          enabled: Object.fromEntries(Object.keys(config().settings.sources).map((name) => [name, enabled().has(name)])),
          repos: listedRepos(file.value),
          // The Base field's suggestions, for the page on this computer, which alone edits the repositories.
          ...(context.remote ? {} : { repoBranches: await repoBranches(listedRepos(file.value), git), environment: await environment() }),
          namesRepository: Object.fromEntries(Object.entries(config().settings.sources).map(([name, source]) => [name, (source.identity?.defaultRepository ?? null) !== null])),
        },
      };
    }),
    handleRoute(SETTINGS_CHECK, async ({ settings, shape }, context) => {
      if (shape !== SETTINGS_SHAPE) {
        return OLDER_SHAPE_REPLY;
      }

      if (context.remote) {
        if (hasDisallowedKeys(settings, remoteAllow())) {
          return LOCAL_ONLY_REPLY;
        }

        const onDisk = cleared(readSettingsFile(configDir).value);
        const merged = isPlainObject(settings) ? mergeRemote(isPlainObject(onDisk) ? onDisk : {}, settings, remoteAllow()) : settings;
        // A paired device's draft never names a plugin's folder, release or off, which the merge keeps from the file; its plugin keys are checked.
        const draft = await plugins.check(pluginEntries(merged, harnesses) ?? []);

        return { status: 200, body: { issues: checkIssues(merged, harnesses, enabled(), recorded(), draft, onDisk ?? null) } };
      }

      return { status: 200, body: { issues: await checkDraft(deps, settings) } };
    }),
    handleRoute(SETTINGS_SAVE, async ({ value, version, configDir: read, shape }, context): Promise<ReplyTo<typeof SETTINGS_SAVE>> => {
      if (shape !== SETTINGS_SHAPE) {
        return { status: 409, body: { errors: [OLDER_SETTINGS_SHAPE] } };
      }

      const moved = movedFrom(read);

      if (moved !== null) {
        return { status: 409, body: { errors: [moved] } };
      }

      if (context.remote) {
        if (hasDisallowedKeys(value, remoteAllow())) {
          return LOCAL_ONLY_REPLY;
        }

        const onDisk = cleared(readSettingsFile(configDir).value);
        const merged = isPlainObject(value) ? mergeRemote(isPlainObject(onDisk) ? onDisk : {}, value, remoteAllow()) : value;
        const draft = await plugins.check(pluginEntries(merged, harnesses) ?? []);
        const result = saveSettings(configDir, merged, version, harnesses, enabled(), recorded(), draft);

        if (result.version === null) {
          return { status: 409, body: { errors: result.errors } };
        }

        return { status: 200, body: await inForce(deps, result.version) };
      }

      const result = await saveDraft(deps, value, version);

      return 'errors' in result ? { status: 409, body: result } : { status: 200, body: result };
    }),
    handleRoute(SETTINGS_PROJECT_RENAME, async ({ from, to, version, configDir: read, shape }): Promise<ReplyTo<typeof SETTINGS_PROJECT_RENAME>> => {
      if (shape !== SETTINGS_SHAPE) {
        return { status: 409, body: { errors: [OLDER_SETTINGS_SHAPE] } };
      }

      const moved = movedFrom(read);

      if (moved !== null) {
        return { status: 409, body: { errors: [moved] } };
      }

      const draft = await plugins.check(pluginEntries(readSettingsFile(configDir).value, harnesses) ?? []);
      const result = renameProject({ configDir, harnesses, enabled, recorded, ...rename }, draft, from, to, version);

      return result.version === null ? { status: 409, body: { errors: result.errors } } : { status: 200, body: { saved: true, version: result.version } };
    }),
    handleRoute(PROJECT_MANAGER_SET, async ({ project, managedBy }): Promise<ReplyTo<typeof PROJECT_MANAGER_SET>> => {
      const self = rename.environment();
      const why = await settingsWriter(deps)((value) => {
        const projects = value['projects'];
        const entry = isPlainObject(projects) && Object.hasOwn(projects, project) ? projects[project] : undefined;

        if (!isPlainObject(projects) || !isPlainObject(entry)) return `This environment does not run the project ${project}.`;

        const before = entry['managedBy'];
        // Tickets underway on the environment that managed the project show here as new, so none starts by itself until the operator looks.
        const takes = managedBy.id === self && isPlainObject(before) && before['id'] !== self;

        return { ...value, projects: { ...projects, [project]: { ...entry, managedBy, ...(takes ? { autoStart: false } : {}) } } };
      });
      const refused = why ?? (await deps.activate?.()) ?? null;

      return refused === null ? { status: 200, body: { done: true } } : { status: 409, body: { error: refused } };
    }),
    handleRoute(SETTINGS_PROJECT_REMOVE, async ({ key, version, configDir: read, shape }): Promise<ReplyTo<typeof SETTINGS_PROJECT_REMOVE>> => {
      if (shape !== SETTINGS_SHAPE) {
        return { status: 409, body: { errors: [OLDER_SETTINGS_SHAPE] } };
      }

      const moved = movedFrom(read);

      if (moved !== null) {
        return { status: 409, body: { errors: [moved] } };
      }

      const draft = await plugins.check(pluginEntries(readSettingsFile(configDir).value, harnesses) ?? []);
      const result = removeProject({ configDir, harnesses, enabled, recorded, store: rename.store, loadNow: rename.loadNow }, draft, key, version);

      return result.version === null ? { status: 409, body: { errors: result.errors } } : { status: 200, body: { saved: true, version: result.version } };
    }),
    handleRoute(ENVIRONMENT_ICON, async ({ icon }) => {
      setIcon(icon);
      return { status: 200, body: { done: true } };
    }),
  ];
}

/**
 * Sets project `key`'s `autoStart` in settings.json, the first project's for null (`sessions.autoStart` while settings name no project), keeping
 * every other key, with the checks of a save from Settings; returns why it could not, or null. The reload that the write causes puts it in force and shows it in every
 * page's list header.
 */
export function autoStartSetter({ configDir, harnesses, plugins, enabled, recorded }: Pick<SettingsRoutesDeps, 'configDir' | 'harnesses' | 'plugins' | 'enabled' | 'recorded'>): (on: boolean, key: string | null) => Promise<string | null> {
  return async (on, chosen) => {
    const file = readSettingsFile(configDir);

    if (file.error !== null) {
      return file.error;
    }

    // A missing file reads as {}; any other value that is not an object is refused, so the switch never replaces it.
    if (!isPlainObject(file.value)) {
      return 'settings.json must contain an object.';
    }

    const value = file.value;
    const projects = value['projects'] ?? {};
    const sessions = value['sessions'] ?? {};

    if (!isPlainObject(projects) || !isPlainObject(sessions)) {
      return 'projects and sessions must be objects in settings.json.';
    }

    const key = chosen ?? Object.keys(projects)[0];
    const project = key === undefined ? undefined : projects[key];
    const next =
      key === undefined ? { ...value, sessions: { ...sessions, autoStart: on } } : isPlainObject(project) ? { ...value, projects: { ...projects, [key]: { ...project, autoStart: on } } } : null;

    if (next === null) {
      return `projects.${key!} must be an object in settings.json.`;
    }

    const draft = await plugins.check(pluginEntries(value, harnesses) ?? []);
    const result = saveSettings(configDir, next, file.version, harnesses, enabled(), recorded(), draft);

    return result.version === null ? result.errors.join(' ') : null;
  };
}

/**
 * Writes plugin `id`'s entry under `plugins` in settings.json, or takes it out for undefined, keeping every other key, with the checks of a save
 * from Settings; why it could not, or null. Install from GitHub… writes a release pin with it, and writes the entry before back where the
 * release fails to start.
 */
export function pluginEntryWriter(deps: Pick<SettingsRoutesDeps, 'configDir' | 'harnesses' | 'plugins' | 'enabled' | 'recorded'>): (id: string, entry: Record<string, unknown> | undefined) => Promise<string | null> {
  const write = settingsWriter(deps);

  return (id, entry) =>
    write((value) => {
      const named = value['plugins'] ?? {};

      if (!isPlainObject(named)) return 'plugins must be an object in settings.json.';

      const { [id]: _before, ...others } = named;

      return { ...value, plugins: entry === undefined ? others : { ...named, [id]: entry } };
    });
}

/** Turns web.tailscale on in settings.json, keeping every other key; why it was not written, or null. */
export function tailscaleTurnOn(deps: Pick<SettingsRoutesDeps, 'configDir' | 'harnesses' | 'plugins' | 'enabled' | 'recorded'>): () => Promise<string | null> {
  const write = settingsWriter(deps);

  return () =>
    write((value) => {
      const web = value['web'] ?? {};

      return isPlainObject(web) ? { ...value, web: { ...web, tailscale: true } } : 'web must be an object in settings.json.';
    });
}

/** A settings.json's `pluginRepositories` as the parser reads them: each `owner/name` once, whatever its case, anything else left out. */
const repositoriesIn = (value: unknown): string[] => {
  const names = isPlainObject(value) && Array.isArray(value['pluginRepositories']) ? value['pluginRepositories'] : [];

  return names.filter((one, index): one is string => typeof one === 'string' && REPOSITORY_NAME.test(one) && names.findIndex((other) => typeof other === 'string' && other.toLowerCase() === one.toLowerCase()) === index);
};

/** settings.json's `pluginRepositories` as the file holds them now, which a write just made changes before the settings reload. */
export const pluginRepositoriesOf = (configDir: string): string[] => repositoriesIn(readSettingsFile(configDir).value);

/**
 * Changes settings.json's `pluginRepositories` as `change` makes them from the list the file holds when it is written, leaving the key out when
 * the list is empty; answers why the file was not written, or `change`'s refusal, or null.
 */
export function pluginRepositoriesWriter(deps: Pick<SettingsRoutesDeps, 'configDir' | 'harnesses' | 'plugins' | 'enabled' | 'recorded'>): (change: (names: string[]) => string[] | string) => Promise<string | null> {
  const write = settingsWriter(deps);

  return (change) =>
    write((value) => {
      const names = change(repositoriesIn(value));
      const { pluginRepositories: _before, ...others } = value;

      return typeof names === 'string' ? names : names.length === 0 ? others : { ...others, pluginRepositories: names };
    });
}

/** Writes the change `change` makes to settings.json as it is on disk, checked as a save is; answers why it was not written, or null. */
function settingsWriter({ configDir, harnesses, plugins, enabled, recorded }: Pick<SettingsRoutesDeps, 'configDir' | 'harnesses' | 'plugins' | 'enabled' | 'recorded'>) {
  return async (change: (value: Record<string, unknown>) => Record<string, unknown> | string): Promise<string | null> => {
    const file = readSettingsFile(configDir);

    if (file.error !== null) return file.error;
    if (!isPlainObject(file.value)) return 'settings.json must contain an object.';

    const next = change(file.value);

    if (typeof next === 'string') return next;

    const draft = await plugins.check(pluginEntries(next, harnesses) ?? []);

    try {
      const result = saveSettings(configDir, next, file.version, harnesses, enabled(), recorded(), draft);

      return result.version === null ? result.errors.join(' ') : null;
    } catch (error) {
      return `settings.json was not written: ${(error as Error).message}`;
    }
  };
}

/** The plugins' secrets that `value`, settings.json or a draft of it, holds, which only a hand edit or another program puts there. */
function secretsIn(value: unknown, set: PluginSet): Array<{ id: string; key: string }> {
  const entries = isPlainObject(value) && isPlainObject(value['plugins']) ? value['plugins'] : {};

  return set.plugins.flatMap(({ id, manifest }) => {
    const entry = Object.hasOwn(entries, id) ? entries[id] : undefined;

    return isPlainObject(entry) ? secretKeys(manifest).filter((key) => Object.hasOwn(entry, key)).map((key) => ({ id, key })) : [];
  });
}

/** `value`, settings.json as the file holds it, without the plugins' secrets, so no page reads one, and a save from what a page read takes them out. */
export function withoutSecrets(value: unknown, set: PluginSet): unknown {
  const secrets = secretsIn(value, set);

  if (secrets.length === 0) return value;

  const copy = clone(value as { plugins: Record<string, Record<string, Json>> });

  for (const { id, key } of secrets) delete copy.plugins[id]![key];
  return copy;
}

/** Recursive allowlist for settings keys visible and editable on linked/paired devices (`true` allows the whole subtree). */
type AllowTree = true | { [key: string]: AllowTree };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Builds the allowlist matching all Settings pages visible on linked devices (everything except Devices and Advanced). */
function buildRemoteAllowTree(harnesses: HarnessDeclarations, plugins: PluginSet): { [key: string]: AllowTree } {
  const sessions: { [key: string]: AllowTree } = {
    concurrency: true,
    autoStart: true,
  };
  // A harness's advanced fields, such as its program's path, stay local.
  const own = Object.fromEntries(harnesses.map(([id, decl]) => [id, Object.fromEntries(decl.settings.fields.filter((field) => field.advanced !== true).map((field): [string, AllowTree] => [field.key, true]))]));
  // A plugin's own fields, never its folder, which chooses the code the server runs.
  const pluginFields = Object.fromEntries(plugins.plugins.map((plugin) => [plugin.id, Object.fromEntries((plugin.manifest?.fields ?? []).filter((field) => field.type !== 'secret').map((field): [string, AllowTree] => [field.key, true]))]));

  return {
    sessions,
    models: { default: { harness: true } },
    harnesses: own,
    plugins: pluginFields,
    triage: true,
    sources: true,
    playbooks: true,
    schedules: true,
    web: {
      messageTimes: true,
      focusMode: true,
      iframeBrowser: true,
      dictation: true,
      holdToTalk: true,
      holdToTalkKey: true,
      appearance: true,
      background: true,
    },
  };
}

/** Projects `value` to only the keys permitted by `allow`, so local-only/Advanced/unknown settings are never sent to paired devices. */
function projectRemote(value: Record<string, unknown>, allow: { [key: string]: AllowTree }): Record<string, Json> {
  const out: Record<string, Json> = {};

  for (const [key, subAllow] of Object.entries(allow)) {
    if (!Object.hasOwn(value, key)) {
      continue;
    }

    const entry = value[key];

    if (subAllow === true) {
      out[key] = clone(entry as Json);
    } else if (isPlainObject(entry)) {
      const sub = projectRemote(entry, subAllow);

      if (Object.keys(sub).length > 0) {
        out[key] = sub;
      }
    }
  }

  return out;
}

/** True when `draft` contains any key outside `allow` or replaces a scoped section with a non-object. */
function hasDisallowedKeys(draft: unknown, allow: { [key: string]: AllowTree }): boolean {
  if (!isPlainObject(draft)) {
    return false;
  }

  for (const key of Object.keys(draft)) {
    if (!Object.hasOwn(allow, key)) {
      return true;
    }

    const subAllow = allow[key]!;

    if (subAllow === true) {
      continue;
    }

    const entry = draft[key];

    if (!isPlainObject(entry) || hasDisallowedKeys(entry, subAllow)) {
      return true;
    }
  }

  return false;
}

/** Merges an allowlisted remote `draft` onto `current`, preserving every local-only and unknown key in `current`. */
function mergeRemote(current: Record<string, unknown>, draft: Record<string, unknown>, allow: { [key: string]: AllowTree }): Record<string, Json> {
  const out: Record<string, Json> = {};

  // Keep every local-only or unknown key from the on-disk file untouched.
  for (const [key, entry] of Object.entries(current)) {
    if (!Object.hasOwn(allow, key)) {
      out[key] = clone(entry as Json);
    }
  }

  // Apply allowlisted keys from the remote draft (recursing into scoped sections like `sessions` and `web`).
  for (const [key, subAllow] of Object.entries(allow)) {
    if (subAllow === true) {
      if (Object.hasOwn(draft, key)) {
        out[key] = clone(draft[key] as Json);
      }
    } else if (current[key] !== undefined && !isPlainObject(current[key])) {
      // A section the device may edit only in part, in a shape it cannot read, such as `plugins` as the list of an earlier build, stays.
      out[key] = clone(current[key] as Json);
    } else {
      const curSub = isPlainObject(current[key]) ? current[key] : {};
      const draftSub = isPlainObject(draft[key]) ? draft[key] : {};
      const merged = mergeRemote(curSub, draftSub, subAllow);

      if (Object.keys(merged).length > 0) {
        out[key] = merged;
      }
    }
  }

  return out;
}

/** The `repos` entries of settings.json's value that hold a name and a folder, each with its project. */
function listedRepos(value: unknown): Array<{ name: string; folder: string; base?: string; projectKey?: string }> {
  const repos = isPlainObject(value) ? value['repos'] : undefined;

  return Array.isArray(repos)
    ? repos.flatMap((entry) =>
        isPlainObject(entry) && typeof entry['name'] === 'string' && typeof entry['folder'] === 'string'
          ? [{ name: entry['name'], folder: entry['folder'], ...(typeof entry['base'] === 'string' && entry['base'] !== '' ? { base: entry['base'] } : {}), ...(typeof entry[PROJECT_ENTRY_KEY] === 'string' ? { projectKey: entry[PROJECT_ENTRY_KEY] } : {}) }]
          : [],
      )
    : [];
}

/** Open work items per playbook, so deleting a playbook can say what still uses it. */
function openPlaybooks(snapshot: Snapshot): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const item of snapshot.workItems) if (item.status !== 'done' && item.playbook !== null) counts[item.playbook] = (counts[item.playbook] ?? 0) + 1;

  return counts;
}
