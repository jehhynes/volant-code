import { t } from '@volant/shared/language/serverTexts';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { samePath } from '@volant/domain/git/repo';
import { BUILT_IN_SOURCES } from '@volant/domain/sources/builtInSources';
import { parsePlaybook, parsePlaybooks } from '@volant/domain/settings/playbook';
import { parseSettings } from '@volant/domain/settings/settings';
import { retiredModesWarning, retirePermissionModes } from '@volant/domain/settings/retiredModes';
import { TEMPLATE_VARIABLES, templateError, TRIAGE_VARIABLES } from '@volant/domain/settings/template';
import type { Issue } from '@volant/shared/settings/issue';
import type { Json } from '@volant/shared/routes/settingsRoutes';
import type { Playbook, PlaybookError } from '@volant/domain/settings/playbook';
import type { Harness } from '@volant/domain/model';
import type { HarnessDeclarations } from '@volant/domain/contract/harness';
import type { PluginEntry, RepoEntry, Settings, SourceSettings } from '@volant/domain/settings/settings';
import type { SourceIdentity } from '@volant/domain/contract/source';
import type { Result } from '@volant/shared/routes/schema';
import { noKind, pluginSet, sourceOptions } from '../sources/plugins.js';
import type { PluginSet } from '../sources/plugins.js';
import { hasCheckout } from '../sessions/sessionStarts.js';

export interface Config {
  settings: Settings;
  /** Why settings.json was rejected; the previous settings and playbooks stay in force. */
  settingsError: string | null;
  /** The warnings the server logs for the loaded file; none when the file was rejected. */
  settingsWarnings: string[];
  playbooks: Map<string, Playbook>;
  /** The playbooks left out, each invalid on its own. */
  playbookErrors: PlaybookError[];
}


export function settingsPath(configDir: string): string {
  return join(configDir, 'settings.json');
}

/**
 * Why a source's own keys are invalid, which disables it: each issue its kind's parse gives, or that it has no kind, a warning while a plugin
 * failed to load, is off or waits for a save, so a save goes through on a computer that cannot load it.
 */
export function sourceIssues(name: string, kind: string, options: Record<string, unknown>, plugins: PluginSet = pluginSet()): Issue[] {
  const plugin = plugins.get(kind);

  if (plugin === undefined) {
    return [{ path: `sources.${name}`, message: `sources.${name}: ${noKind(kind, plugins)}`, scope: plugins.errors.length > 0 || plugins.waits.length > 0 ? 'warning' : 'source' }];
  }

  const parsed = sourceOptions(plugin, name, options);

  return 'issues' in parsed ? parsed.issues : [];
}

const NO_IDENTITY: SourceIdentity = { defaultRepository: null, labels: [], claims: [] };

/** What a source's kind says of its keys, or why a plugin's answer is unusable; nothing for a kind without `describe` or without a plugin. */
function identityOf(source: SourceSettings, plugins: PluginSet = pluginSet()): Result<SourceIdentity> {
  const describe = plugins.get(source.kind)?.describe;

  if (describe === undefined) {
    return { value: NO_IDENTITY };
  }

  let value: unknown;

  try {
    value = describe(source.options);
  } catch (error) {
    return { error: t('settings.check.source.describeFailed.error', { kind: source.kind, why: (error as Error).message }) };
  }

  return parseIdentity(value) ?? { error: t('settings.check.source.describeShape.error', { kind: source.kind }) };
}

/** A plugin's description as fresh plain objects with only the declared fields and repositories in lowercase; null when malformed. */
function parseIdentity(value: unknown): { value: SourceIdentity } | null {
  const fields = (entry: unknown, keys: string[]): Record<string, string> | null => {
    const record = entry as Record<string, unknown> | null;

    return typeof record === 'object' && record !== null && keys.every((key) => typeof record[key] === 'string') ? Object.fromEntries(keys.map((key) => [key, record[key] as string])) : null;
  };
  const identity = value as Record<string, unknown> | null;

  if (typeof identity !== 'object' || identity === null || !Array.isArray(identity['labels']) || !Array.isArray(identity['claims'])) {
    return null;
  }

  const defaultRepository = identity['defaultRepository'] === null ? null : fields(identity['defaultRepository'], ['repository', 'setting']);
  const labels = identity['labels'].map((label: unknown) => fields(label, ['repository', 'label', 'setting']));
  const claims = identity['claims'].map((claim: unknown) => fields(claim, ['name', 'setting']));

  if ((identity['defaultRepository'] !== null && defaultRepository === null) || labels.includes(null) || claims.includes(null)) {
    return null;
  }

  return {
    value: {
      defaultRepository: defaultRepository === null ? null : { repository: defaultRepository['repository']!.toLowerCase(), setting: defaultRepository['setting']! },
      labels: labels.map((label) => ({ repository: label!['repository']!.toLowerCase(), label: label!['label']!, setting: label!['setting']! })),
      claims: claims.map((claim) => ({ name: claim!['name']!, setting: claim!['setting']! })),
    },
  };
}

/**
 * Errors between sources, which reject the file whole: no source may take another kind's name, a default repository cannot change
 * under stored tickets, a label names one repository and no source, and no two sources may hold one claim, such as a project board,
 * including a source that is off, because an issue would then belong to both. Also gives the settings with each source's identity, which shared
 * code reads in place of the kind's own keys: the one description checked, so a plugin's later answer cannot differ from it.
 */
export function checkSources(settings: Settings, recorded: Readonly<Record<string, string>> = {}, plugins: PluginSet = pluginSet()): { errors: Issue[]; settings: Settings } {
  const errors: Issue[] = [];
  const add = (path: string, message: string): number => errors.push({ path, message, scope: 'file' });
  const sources: Record<string, SourceSettings> = {};
  const claims = new Map<string, string>();
  const labels = new Map<string, string>();
  // A key label, such as `gh`, starts its kind's keys, so no repository label may take one.
  const names = new Set([...Object.keys(settings.sources), ...plugins.all().flatMap((plugin) => plugin.keyLabel ?? []), ...BUILT_IN_SOURCES]);

  for (const [name, source] of Object.entries(settings.sources)) {
    const path = `sources.${name}`;

    if (source.kind !== name && plugins.get(name) !== undefined) {
      add(path, t('settings.check.source.nameIsKind.error', { path, name, kind: source.kind }));
    }

    const described = identityOf(source, plugins);

    if ('error' in described) {
      add(path, `${path}: ${described.error}`);
      continue;
    }

    const identity = described.value;
    sources[name] = { ...source, identity };
    const defaultRepository = identity.defaultRepository;

    // A source whose tickets name their repository gets no second answer for them.
    if (defaultRepository !== null && source.repository !== '') {
      add(`${path}.repository`, t('settings.check.source.repositoryUnused.error', { path, setting: defaultRepository.setting }));
    }

    // Bare keys mean the default repository, so it cannot change under stored tickets.
    if (recorded[name] !== undefined && defaultRepository !== null && defaultRepository.repository !== recorded[name]) {
      add(`${path}.${defaultRepository.setting}`, t('settings.check.source.repositoryFixed.error', { path, setting: defaultRepository.setting, repository: recorded[name], next: defaultRepository.repository }));
    }

    for (const { repository, label, setting } of identity.labels) {
      if (names.has(label)) {
        add(`${path}.${setting}`, t('settings.check.source.labelIsSource.error', { path, setting, label }));
      } else if (labels.has(label) && labels.get(label) !== repository) {
        add(`${path}.${setting}`, t('settings.check.source.labelTaken.error', { path, setting, label, repository: labels.get(label)! }));
      } else {
        labels.set(label, repository);
      }
    }

    for (const claim of identity.claims) {
      const other = claims.get(claim.name);

      if (other === undefined) {
        claims.set(claim.name, name);
      } else {
        add(`${path}.${claim.setting}`, t('settings.check.source.claimTaken.error', { path, setting: claim.setting, source: other, claim: claim.name }));
      }
    }
  }

  return { errors, settings: { ...settings, sources } };
}

/** A hash of a file's text, so a save can refuse to overwrite a change made since it was read. Null for a missing file. */
export function fileVersion(text: string): string;
export function fileVersion(text: string | null): string | null;
export function fileVersion(text: string | null): string | null {
  return text === null ? null : createHash('sha256').update(text).digest('hex');
}

/** A file's text, null for a missing file; another read error throws. */
export function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }

    throw error;
  }
}

/** Writes through a temporary file, so the server's reload never reads a half-written file. */
export function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}

const changed = (file: string) => t('settings.changedOnDisk.error', { file });

/** The messages of {@link checkErrors}. */
export function checkSettings(value: unknown, harnesses: HarnessDeclarations, enabled: ReadonlySet<string>, recorded: Readonly<Record<string, string>> = {}, plugins: PluginSet = pluginSet(), saved: unknown = undefined): string[] {
  return checkErrors(value, harnesses, enabled, recorded, plugins, saved).map((issue) => issue.message);
}

/** The issues that refuse a save. */
export function checkErrors(value: unknown, harnesses: HarnessDeclarations, enabled: ReadonlySet<string>, recorded: Readonly<Record<string, string>> = {}, plugins: PluginSet = pluginSet(), saved: unknown = undefined): Issue[] {
  return checkIssues(value, harnesses, enabled, recorded, plugins, saved).filter((issue) => issue.scope !== 'warning');
}

/**
 * Each `repos` folder that is not a git checkout's top folder, with a `.git` directory or file, as a start requires: a warning for an entry
 * `saved` lists with that folder, so a deleted clone does not refuse every save, and an error for one added or changed.
 */
export function repoFolderIssues(repos: readonly RepoEntry[], saved: readonly RepoEntry[]): Issue[] {
  return repos.flatMap(({ name, folder }, index) =>
    hasCheckout(folder)
      ? []
      : [{ path: `repos[${index}].folder`, message: t('settings.check.repo.notCheckout.error', { index: String(index), folder }), scope: saved.some((one) => one.name === name && samePath(one.folder, folder)) ? 'warning' : 'file' } satisfies Issue],
  );
}

/** The `repos` entries a settings value lists, none when it is not valid. */
function listedRepos(value: unknown, harnesses: HarnessDeclarations): RepoEntry[] {
  const parsed = parseSettings(JSON.stringify(value ?? null), harnesses);

  return 'errors' in parsed ? [] : parsed.settings.repos;
}

/** Why each plugin the settings name failed to load, and its keys' issues: warnings on that plugin, because the rest of the file loads and only that plugin's sources stay off ({@link sourceIssues}). */
const pluginIssues = (plugins: PluginSet): Issue[] => plugins.errors;

/**
 * Every error the server would report for these settings, with the settings `harnesses` declare: the file's own, which reject it whole, then the keys of each source
 * in `enabled`, which disable that source, unknown variables in `setupPrompt`, and each playbook's, which leave that playbook out.
 * Unknown template variables are included because the server finds them only when rendering fails, and a schedule's playbook because only a run
 * fails on it. With `saved`, the file's value now (null for none), each `repos` folder is checked for a checkout ({@link repoFolderIssues}).
 */
export function checkIssues(value: unknown, harnesses: HarnessDeclarations, enabled: ReadonlySet<string>, recorded: Readonly<Record<string, string>> = {}, plugins: PluginSet = pluginSet(), saved: unknown = undefined): Issue[] {
  const parsed = parseSettings(JSON.stringify(value), harnesses);

  if ('errors' in parsed) {
    return parsed.errors;
  }

  const folders = saved === undefined ? [] : repoFolderIssues(parsed.settings.repos, listedRepos(saved, harnesses));
  const errors = [...checkSources(parsed.settings, recorded, plugins).errors, ...folders];

  const sourcesIn = (value as { sources?: Record<string, { setupPrompt?: string }> }).sources ?? {};

  for (const [name, sourceIn] of Object.entries(sourcesIn)) {
    const setupError = templateError(sourceIn.setupPrompt ?? '');

    if (setupError !== null) {
      errors.push({ path: `sources.${name}.setupPrompt`, message: t('settings.check.source.setupPrompt.error', { source: name, why: setupError }), scope: 'source' });
    }

    const source = parsed.settings.sources[name];

    if (source !== undefined && enabled.has(name)) {
      errors.push(...sourceIssues(name, source.kind, source.options, plugins));
    }
  }

  const playbooks = (value as { playbooks?: Record<string, unknown> }).playbooks ?? {};

  for (const [name, entry] of Object.entries(playbooks)) {
    errors.push(...playbookIssues(name, entry, harnesses, parsed.settings.models.default.harness));
  }

  const { playbooks: loaded, warnings } = parsePlaybooks(playbooks, harnesses, parsed.settings.models.default.harness);

  // A run of a playbook that is missing or needs a worktree would fail, because a schedule has no source to set one up.
  for (const [name, schedule] of Object.entries(parsed.settings.schedules)) {
    const playbook = loaded.get(schedule.playbook);
    const path = `schedules.${name}.playbook`;

    if (playbook?.kind !== 'task') {
      errors.push({ path, message: t('settings.check.schedule.noPlaybook.error', { path, playbook: schedule.playbook }), scope: 'file' });
    } else if (playbook.requiresWorktree) {
      errors.push({ path, message: t('settings.check.schedule.needsWorktree.error', { path, playbook: schedule.playbook }), scope: 'file' });
    }
  }

  return [...errors, ...pluginIssues(plugins), ...parsed.warnings, ...warnings];
}

/** A playbook entry's parse error and its unknown template variable, so the operator sees both at once, each at the key it names where it names one. */
function playbookIssues(name: string, entry: unknown, harnesses: HarnessDeclarations, defaultHarness: Harness): Issue[] {
  const parsed = parsePlaybook(name, entry, harnesses, defaultHarness);
  const issue = (message: string, key?: string): Issue => ({ path: key === undefined ? `playbooks.${name}` : `playbooks.${name}.${key}`, message: `playbooks.${name}: ${message}`, scope: 'playbook' });
  const errors = 'error' in parsed ? [issue(parsed.error, parsed.key)] : [];
  const fields = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
  const template = fields['template'];

  if (typeof template === 'string') {
    const unknown = templateError(template, fields['kind'] === 'triage' ? TRIAGE_VARIABLES : TEMPLATE_VARIABLES);

    if (unknown !== null) {
      errors.push(issue(unknown, 'template'));
    }
  }

  return errors;
}

export interface SettingsFile {
  path: string;
  version: string | null;
  /** The parsed JSON, `{}` for a missing file, or null when the file is not JSON. */
  value: Json;
  /** Why the file cannot be edited as JSON. */
  error: string | null;
}

/** Reads settings.json for the settings editor, valid or not. */
export function readSettingsFile(configDir: string): SettingsFile {
  const path = settingsPath(configDir);
  const text = readText(path);
  const file: SettingsFile = { path, version: fileVersion(text), value: {}, error: null };

  if (text === null) {
    return file;
  }

  try {
    return { ...file, value: JSON.parse(text) as Json };
  } catch (error) {
    return { ...file, value: null, error: t('settings.check.notJson.error', { why: (error as Error).message }) };
  }
}

/** The plugins a settings value names, or null when it is not valid settings. */
export function pluginEntries(value: unknown, harnesses: HarnessDeclarations): PluginEntry[] | null {
  const parsed = parseSettings(JSON.stringify(value), harnesses);

  return 'errors' in parsed ? null : parsed.settings.plugins;
}

/**
 * settings.json's text from one read, so the plugins resolved for it and the settings loaded from it agree: null for a missing file, or why it
 * could not be read. `retired` says which retired permission modes the read replaced.
 */
export type SettingsText = { text: string | null; retired?: string } | { error: string };

/**
 * Reads settings.json. A file that names a retired permission mode is written back with its replacement first, so the warning that says so is
 * given once; a file that cannot be written loads converted and warns again at its next read.
 */
export function readSettingsText(configDir: string, harnesses: HarnessDeclarations): SettingsText {
  const path = settingsPath(configDir);
  let text: string | null;

  try {
    text = readText(path);
  } catch (error) {
    return { error: (error as Error).message };
  }

  const retired = text === null ? null : retiredIn(text, harnesses);

  if (retired === null) return { text };

  try {
    writeAtomic(path, retired.text);
  } catch (error) {
    return { ...retired, retired: t('settings.notWritten.retired.error', { note: retired.retired, why: (error as Error).message }) };
  }

  return retired;
}

/** The text with its retired permission modes replaced, and the warning that names them; null for text that names none or is not JSON. */
function retiredIn(text: string, harnesses: HarnessDeclarations): { text: string; retired: string } | null {
  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }

  const converted = retirePermissionModes(value, harnesses);

  return converted.changed.length === 0 ? null : { text: `${JSON.stringify(converted.value, null, 2)}\n`, retired: retiredModesWarning(converted.changed) };
}

/** The plugins settings.json names, or null when it is unreadable or invalid, so the plugins in force stay. */
export function filePluginEntries(read: SettingsText, harnesses: HarnessDeclarations): PluginEntry[] | null {
  if ('error' in read) {
    return null;
  }

  if (read.text === null) {
    return [];
  }

  try {
    return pluginEntries(JSON.parse(read.text), harnesses);
  } catch {
    return null;
  }
}

/** A file's parsed value, undefined for a missing or invalid one. */
function savedValue(text: string | null): unknown {
  try {
    return text === null ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A save's refusal, or the version of the text it wrote, so the editor can keep editing over it. */
export type SaveResult = { errors: string[]; version: null } | { errors: []; version: string };

/** Writes settings.json as formatted JSON. Refuses when the file changed since `version` was read, or with the errors of {@link checkSettings}. */
export function saveSettings(
  configDir: string,
  value: unknown,
  version: string | null,
  harnesses: HarnessDeclarations,
  enabled: ReadonlySet<string>,
  recorded: Readonly<Record<string, string>> = {},
  plugins: PluginSet = pluginSet(),
): SaveResult {
  const path = settingsPath(configDir);
  const before = readText(path);

  if (fileVersion(before) !== version) {
    return { errors: [changed('settings.json')], version: null };
  }

  const errors = checkSettings(value, harnesses, enabled, recorded, plugins, savedValue(before) ?? null);

  if (errors.length > 0) {
    return { errors, version: null };
  }

  const text = `${JSON.stringify(value, null, 2)}\n`;

  writeAtomic(path, text);
  return { errors: [], version: fileVersion(text) };
}

/** Reads settings.json and loads it with {@link configOf}. */
export function loadConfig(
  configDir: string,
  harnesses: HarnessDeclarations,
  previous: Config | undefined = undefined,
  recorded: Readonly<Record<string, string>> = {},
  plugins: PluginSet = pluginSet(),
): Config {
  return configOf(readSettingsText(configDir, harnesses), harnesses, previous, recorded, plugins);
}

/**
 * settings.json's settings and playbooks, with the settings `harnesses` declare and the source kinds of `plugins`, which were resolved for
 * this same text. A missing file means the defaults and no playbooks; an invalid one keeps `previous`, by default the defaults.
 * `recorded` holds the default repository each source's tickets record, which the file may not change.
 */
export function configOf(
  read: SettingsText,
  harnesses: HarnessDeclarations,
  previous: Config | undefined = undefined,
  recorded: Readonly<Record<string, string>> = {},
  plugins: PluginSet = pluginSet(),
): Config {
  const defaults = (): Config => ({ settings: (parseSettings('{}', harnesses) as { settings: Settings }).settings, settingsError: null, settingsWarnings: [], playbooks: new Map(), playbookErrors: [] });
  const rejected = (errors: readonly Issue[]): Config => ({ ...(previous ?? defaults()), settingsError: errors.map((issue) => issue.message).join(' '), settingsWarnings: [] });

  if ('error' in read) {
    return { ...(previous ?? defaults()), settingsError: t('settings.notReadFile.error', { why: read.error }), settingsWarnings: [] };
  }

  if (read.text === null) {
    return defaults();
  }

  const parsed = parseSettings(read.text, harnesses);

  if ('errors' in parsed) {
    return rejected(parsed.errors);
  }

  const sources = checkSources(parsed.settings, recorded, plugins);

  if (sources.errors.length > 0) {
    return rejected(sources.errors);
  }

  const { playbooks, errors: playbookErrors, warnings } = parsePlaybooks((JSON.parse(read.text) as { playbooks?: unknown }).playbooks, harnesses, parsed.settings.models.default.harness);

  const retired = read.retired === undefined ? [] : [read.retired];

  return { settings: sources.settings, settingsError: null, settingsWarnings: [...retired, ...[...pluginIssues(plugins), ...parsed.warnings, ...warnings].map((issue) => issue.message)], playbooks, playbookErrors };
}
