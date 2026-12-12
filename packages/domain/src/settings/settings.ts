import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { BackgroundScheme, SchemeChoice } from '@volant/shared/settings/backgroundScheme';
import type { Field } from '@volant/shared/settings/field';
import type { Issue } from '@volant/shared/settings/issue';
import { formatKeyCombo, keyComboRefusal, parseKeyCombo } from '@volant/shared/settings/keyCombo';
import type { HarnessDeclarations, HarnessValues } from '../contract/harness.js';
import { builtInSource } from '../sources/builtInSources.js';
import { samePath } from '../git/repo.js';
import { OLDER_HARNESS_KEY } from './playbook.js';
import { validBaseName } from '../git/baseName.js';
import { ALERTS_FIELDS, APPEARANCE_FIELDS, BACKGROUND_FIELDS, REPO_FIELDS, SCHEDULE_FIELDS, SESSIONS_FIELDS, SOURCE_FIELDS, TRIAGE_FIELDS, WEB_FIELDS } from './sections.js';
import type { AlertSurface, SchedulePeriod, Weekday } from './sections.js';
import type { Harness } from '../model.js';
import { GENERATIONS, modelRefOf } from '@volant/shared/models';
import type { Generations } from '@volant/shared/models';
import type { SourceIdentity } from '../contract/source.js';

export interface SessionSettings {
  concurrency: number;
  /** The Node.js that Volant Code's hooks and session reports run; a bare name is looked up on the running agent's PATH. */
  nodePath: string;
  installHooks: boolean;
  /** Where a session writes an artifact nobody gave a place (`artifactsDir`); empty for the agent's own scratch folder. */
  artifactsFolder: string;
  /** Work that would queue without the operator's action, from triage or a schedule, queues; off, it waits in Not started. */
  autoStart: boolean;
}

/** `models`: the default harness, which playbook and ad-hoc sessions run in unless a playbook names its own. */
export interface ModelSettings {
  default: { harness: Harness };
  /** Which generations Models shown offers: each family's newest, or every one. */
  generations: Generations;
}

export interface TriageSettings {
  /** The harness triage runs in; empty for `models.default.harness`. */
  harness: string;
  /** A model setting's value (`modelRefOf`): an ID, `"default"`, `{ follow }`, or empty for the harness's own default. */
  model: string | { follow: string };
  /** The model's effort; empty for its default. */
  effort: string;
  concurrency: number;
  timeoutSeconds: number;
}

/** Fields every source has. The source plugin validates its own keys in `options`. */
export interface SourceSettings {
  /** The plugin, such as `github`; the source's name when not set, so one plugin can read several sources. */
  kind: string;
  pollIntervalSeconds: number;
  /** The `repos` entry its tickets run in, for a source whose tickets name no repository; empty when not set. */
  repository: string;
  triagePlaybook: string;
  setupPrompt: string;
  /** Limits triage to this namespace's task playbooks; empty offers them all. */
  namespace: string;
  /** Folders git ignores that the Changes tree's Explore still shows in this source's worktrees, as plain paths relative to the worktree. */
  explorerFolders?: string[];
  options: Record<string, unknown>;
  /** What the source's kind says of these keys (`SourcePlugin.describe`), which the server sets when it loads the file; none means it says nothing. */
  identity?: SourceIdentity;
}

/** A playbook that runs on a calendar or by hand, with no ticket from a source. */
export interface ScheduleSettings {
  playbook: string;
  /** The `repos` entry its sessions run in. */
  repo: string;
  /** Null when it runs only by hand. */
  every: SchedulePeriod | null;
  /** A weekly schedule's weekday or a monthly one's day of the month, 1 to 31; null otherwise. */
  day: Weekday | number | null;
  /** Local time of day in minutes after midnight; null when it runs only by hand. */
  at: number | null;
}

/** The environment that manages a project: its ID, and the page address where it was last seen, which only hints where to reach it. */
export interface ManagedBy {
  id: string;
  address: string | null;
}

/** A project: the sources, repositories, playbooks and schedules whose work shows together. One project holds them all for now. */
export interface ProjectSettings {
  /** What the page shows; a label only. */
  name: string;
  /** Null while left out, when the environment that loads the project manages it. */
  managedBy: ManagedBy | null;
}

export interface AlertSettings {
  surface: AlertSurface;
  /** The web page and system notifications play a short sound when a work item starts needing the operator. */
  needsYouSound: boolean;
}

/** The settings the web page reads, in a stream's `hello` and its `settings` event. */
export interface ViewSettings {
  iframeBrowser?: boolean;
  /** Fold reply details (`web.foldReplyDetails`). */
  foldReplyDetails: boolean;
  /** Show message times and notes (`web.messageTimes`). */
  messageTimes: boolean;
  /** Hold to talk (`web.holdToTalk`). */
  holdToTalk: boolean;
  /** The key held to talk (`web.holdToTalkKey`), such as `Ctrl+Space`. */
  holdToTalkKey: string;
  /** The colour scheme the page shows (`web.appearance.scheme`). */
  scheme: SchemeChoice;
  /** Each colour scheme's background image: its Dim and Blur (`web.background.<scheme>`), and its version, or null with none. */
  background: Record<BackgroundScheme, BackgroundLook & { image: string | null }>;
}

/** How a background image shows: `dim` the percentage it fades towards the page's colour, `blur` its blur radius in pixels. */
export interface BackgroundLook {
  dim: number;
  blur: number;
}

/** `web.appearance`: `scheme` the colour scheme the page shows, `system` following the device's light or dark setting. */
export interface AppearanceSettings {
  scheme: SchemeChoice;
}

/** `web.background`: each colour scheme's Dim and Blur. */
export type BackgroundSettings = Record<BackgroundScheme, BackgroundLook>;

/** The web page. */
export interface WebSettings {
  /** The port the server serves the page on, read at server start, so an installed page keeps its address; 0 serves it only on the control port. */
  port: number;
  /** Embedded browser experiment; off by default. */
  iframeBrowser: boolean;
  /**
   * Names the page also answers as when a request comes through a local HTTPS proxy, `tailscale serve`, such as
   * `pc.tailnet.ts.net`; read at server start. Empty by default, so the page answers only on this computer.
   */
  allowedHosts: string[];
  /** The `Tailscale-User-Login` values a remote request must carry, such as the operator's Tailscale login; read at server start. */
  allowedLogins: string[];
  /** At server start, adds this machine's Tailscale name to `allowedHosts` and its owner's login to `allowedLogins`, from `tailscale status --json`. */
  tailscale: boolean;
  /** Every message's line on every page shows its time and its optional marks; off by default. */
  messageTimes: boolean;
  /**
   * Fold reply details: show a reply's primary response first, its details folded under it, but the newest reply whole until a newer one
   * comes; off, every reply shows whole.
   */
  foldReplyDetails: boolean;
  /** The experimental hold-to-talk mic button on a touch screen; off by default. */
  holdToTalk: boolean;
  /** The key held to talk, `Ctrl+Space` by default. */
  holdToTalkKey: string;
  /** The colour scheme every device shows. */
  appearance: AppearanceSettings;
  /** How each colour scheme's background image, when one is set, shows behind the page on every device. */
  background: BackgroundSettings;
}

/** A DNS name with at least two labels, lowercase, that is not an IP address: the form a remote host takes. */
export const REMOTE_HOST = /^(?=.{1,253}$)(?!\d+(\.\d+)*$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;


/**
 * A repository work runs in: `name` as work names it, such as `acme/app`, `folder`, its main checkout, and `base`, the branch its changes are
 * compared against, such as `origin/develop`; left out for the remote's default branch.
 */
export interface RepoEntry {
  name: string;
  folder: string;
  base?: string;
}

/** A `repos` entry's name: lowercase letters, digits, `.`, `_` and `-`, with at most one `/`, such as `acme/app`. */
export const REPO_NAME = /^[a-z0-9._-]+(\/[a-z0-9._-]+)?$/;

/** Whether a path is absolute on Windows or Linux: a drive letter, or a leading separator. */
export function absolutePath(path: string): boolean {
  return /^([A-Za-z]:[\\/]|[\\/])/.test(path);
}

export interface Settings {
  /** Source plugin modules the server loads, each an absolute path or one starting with `~`. */
  plugins: string[];
  sessions: SessionSettings;
  models: ModelSettings;
  /** Each registered harness's settings, by its ID, as its declaration's fields read them. */
  harnesses: Readonly<Record<string, HarnessValues>>;
  triage: TriageSettings;
  /** The repositories work runs in, in the order New session offers them. */
  repos: RepoEntry[];
  /** The configured sources, without the built-in ones. */
  sources: Record<string, SourceSettings>;
  schedules: Record<string, ScheduleSettings>;
  /** The projects, by key. */
  projects: Record<string, ProjectSettings>;
  alerts: AlertSettings;
  web: WebSettings;
}

/** A source's or schedule's name: it keys tickets in the store and History. */
const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Whether a folder path is plain and relative, with forward slashes, and names no `.git` or node_modules, which Explore never shows. */
export function invalidExplorerFolder(folder: string): boolean {
  return folder === '' || folder.length > 400 || /[\\\0:]/.test(folder) || folder.split('/').some((part) => part === '' || part === '.' || part === '..' || ['.git', 'node_modules'].includes(part.toLowerCase()));
}

/** A valid file's settings with its `warning` issues, or why the file is rejected, each a `file` issue. */
export type SettingsResult = { settings: Settings; warnings: Issue[] } | { errors: Issue[] };

/** `web` keys under their older names, each with its current name. */
export const RENAMED_WEB_KEYS: Readonly<Record<string, string>> = { remoteHosts: 'allowedHosts', remoteLogins: 'allowedLogins' };

/** `web` with each older key under its current name, in its place; when both names are set, the current one wins. */
function currentWebKeys(web: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(web).flatMap(([key, value]) => {
    const current = RENAMED_WEB_KEYS[key];

    return current === undefined ? [[key, value]] : Object.hasOwn(web, current) ? [] : [[current, value]];
  }));
}

/** The default harness's key in `sessions` before `models.default.harness`. */
const OLDER_DEFAULT_HARNESS = 'provider';

/** The value at `key` of `section`, where a key with a dot names a nested object's key. */
function olderValue(section: Json, key: string): unknown {
  const dot = key.indexOf('.');
  const parent = dot === -1 ? undefined : section[key.slice(0, dot)];

  return dot === -1 ? section[key] : isObject(parent) ? parent[key.slice(dot + 1)] : undefined;
}

/** `sessions` without the older key `key`, and without its nested object once that is empty. */
function withoutOlder(section: Json, key: string): Json {
  const dot = key.indexOf('.');

  if (dot === -1) {
    const { [key]: _gone, ...rest } = section;
    return rest;
  }

  const parentKey = key.slice(0, dot);
  const { [key.slice(dot + 1)]: _gone, ...parent } = section[parentKey] as Json;
  const { [parentKey]: _old, ...rest } = section;

  return Object.keys(parent).length === 0 ? rest : { ...rest, [parentKey]: parent };
}

/**
 * `sessions.provider` and each harness's older keys in `sessions` moved to `models.default.harness` and `harnesses.<id>`, where a current key
 * that is set wins; a value of the wrong shape is left for the parser to report.
 */
function currentHarnessKeys(value: Json, harnesses: HarnessDeclarations): Json {
  if (!isObject(value['sessions'])) {
    return value;
  }

  let sessions = value['sessions'];
  let next: Json = value;

  if (Object.hasOwn(sessions, OLDER_DEFAULT_HARNESS) && (next['models'] === undefined || isObject(next['models']))) {
    const models = (next['models'] ?? {}) as Json;
    const own = models['default'];

    if (own === undefined || isObject(own)) {
      const defaults = (own ?? {}) as Json;

      next = { ...next, models: { ...models, default: Object.hasOwn(defaults, 'harness') ? defaults : { ...defaults, harness: sessions[OLDER_DEFAULT_HARNESS] } } };
      sessions = withoutOlder(sessions, OLDER_DEFAULT_HARNESS);
    }
  }

  for (const [id, { settings }] of harnesses) {
    const all = next['harnesses'];
    const own = isObject(all) ? all[id] : undefined;

    if ((all !== undefined && !isObject(all)) || (own !== undefined && !isObject(own))) {
      continue;
    }

    for (const [key, older] of Object.entries(settings.older ?? {})) {
      const found = olderValue(sessions, older);

      if (found === undefined || (older.includes('.') && !isObject(sessions[older.slice(0, older.indexOf('.'))]))) {
        continue;
      }

      const current = (isObject(next['harnesses']) ? (next['harnesses'][id] ?? {}) : {}) as Json;

      next = { ...next, harnesses: { ...(next['harnesses'] as Json | undefined), [id]: Object.hasOwn(current, key) ? current : { ...current, [key]: found } } };
      sessions = withoutOlder(sessions, older);
    }
  }

  return { ...next, sessions };
}

/** A playbook entry with its older `provider` key under `harness`, unless `harness` is set. */
function currentPlaybookKeys(entry: unknown): unknown {
  if (!isObject(entry) || !Object.hasOwn(entry, OLDER_HARNESS_KEY)) {
    return entry;
  }

  const { [OLDER_HARNESS_KEY]: older, ...rest } = entry;

  return Object.hasOwn(rest, 'harness') ? rest : { ...rest, harness: older };
}

/** A settings.json value with each older key under its current name, so a save from Settings writes the current names. */
export function withCurrentKeys(value: unknown, harnesses: HarnessDeclarations): unknown {
  if (!isObject(value)) {
    return value;
  }

  const web = isObject(value['web']) ? { ...value, web: currentWebKeys(value['web']) } : value;
  const moved = currentHarnessKeys(web, harnesses);

  return isObject(moved['playbooks']) ? { ...moved, playbooks: Object.fromEntries(Object.entries(moved['playbooks']).map(([name, entry]) => [name, currentPlaybookKeys(entry)])) } : moved;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** How the file's own keys are named in an error, such as `settings.extra`, whose path is the key alone. */
const ROOT = 'settings';

/** The name `sessions.nodePath` must end with, after any directory. */
export const NODE_NAME = /(^|\/)node(\.exe)?$/i;

/** Whether a path, with either slash, can be `sessions.nodePath`: Node.js by name, with no spaces or shell characters. */
export function isNodeCommand(path: string): boolean {
  const value = path.replaceAll('\\', '/');

  return /^[A-Za-z0-9_.:/+-]+$/.test(value) && NODE_NAME.test(value);
}

class Reader {
  readonly errors: Issue[] = [];
  readonly warnings: Issue[] = [];

  fail(path: string, message: string): void {
    this.errors.push({ path, message, scope: 'file' });
  }

  warn(path: string, message: string): void {
    this.warnings.push({ path, message, scope: 'warning' });
  }

  section(parent: Json, key: string, path: string): Json {
    const value = parent[key];

    if (value === undefined) {
      return {};
    }

    if (!isObject(value)) {
      this.fail(path, `${path} must be an object.`);
      return {};
    }

    return value;
  }

  unknown(section: Json, known: readonly string[], path: string): void {
    for (const key of Object.keys(section)) {
      if (!known.includes(key)) {
        this.fail(path === ROOT ? key : `${path}.${key}`, `${path}.${key} is not a setting.`);
      }
    }
  }

  integer(section: Json, key: string, path: string, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      this.fail(`${path}.${key}`, max === Number.MAX_SAFE_INTEGER ? `${path}.${key} must be a whole number of at least ${min}.` : `${path}.${key} must be a whole number from ${min} to ${max}.`);
      return fallback;
    }

    return value;
  }

  /** A model reference as stored: a string (an ID, `"default"`, or empty for the inherited one) or `{ "follow": family }`, kept in that shape. */
  modelRef(section: Json, key: string, path: string, fallback: string): string | { follow: string } {
    const value = section[key];

    if (typeof value === 'string' && value.length > 200) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a model ID under 200 characters.`);
      return fallback;
    }

    if (value === undefined || typeof value === 'string') {
      return this.string(section, key, path, fallback);
    }

    const ref = modelRefOf(value);

    if (ref === undefined || ref === 'default' || !('follow' in ref)) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a model ID, "default", or {"follow": family}.`);
      return fallback;
    }

    return { follow: ref.follow };
  }

  string(section: Json, key: string, path: string, fallback: string): string {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'string') {
      this.fail(`${path}.${key}`, `${path}.${key} must be a string.`);
      return fallback;
    }

    return value;
  }

  boolean(section: Json, key: string, path: string, fallback: boolean): boolean {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'boolean') {
      this.fail(`${path}.${key}`, `${path}.${key} must be true or false.`);
      return fallback;
    }

    return value;
  }

  /** A whole number with no range. */
  wholeNumber(section: Json, key: string, path: string, fallback: number): number {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a whole number.`);
      return fallback;
    }

    return value;
  }

  /** A list of strings, kept as written. */
  strings(section: Json, key: string, path: string, fallback: string[]): string[] {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (!Array.isArray(value) || value.some((one) => typeof one !== 'string')) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a list of strings.`);
      return fallback;
    }

    return [...(value as string[])];
  }

  /** An object whose values are strings, such as labels by repository. */
  stringMap(section: Json, key: string, path: string, values?: readonly string[]): Record<string, string> {
    const value = section[key];

    if (value === undefined) {
      return {};
    }

    if (!isObject(value) || Object.values(value).some((one) => typeof one !== 'string')) {
      this.fail(`${path}.${key}`, `${path}.${key} must be an object of strings.`);
      return {};
    }

    const bad = values === undefined ? undefined : Object.entries(value).find(([, one]) => !values.includes(one as string));

    if (bad !== undefined) {
      this.fail(`${path}.${key}.${bad[0]}`, `${path}.${key}.${bad[0]} must be one of ${values!.join(', ')}.`);
      return {};
    }

    return { ...(value as Record<string, string>) };
  }

  /** A number within a range, whole or not. */
  number(section: Json, key: string, path: string, fallback: number, min: number, max: number): number {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a number from ${min} to ${max}.`);
      return fallback;
    }

    return value;
  }

  /** A list of strings, each matching `pattern` once lowercased, without repeats; `what` names one in the error. */
  names(section: Json, key: string, path: string, pattern: RegExp, what: string): string[] {
    const value = section[key];

    if (value === undefined) {
      return [];
    }

    if (!Array.isArray(value) || value.some((one) => typeof one !== 'string' || !pattern.test(one.trim().toLowerCase()))) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a list of ${what}.`);
      return [];
    }

    return [...new Set(value.map((one: string) => one.trim().toLowerCase()))];
  }

  /** A string from a fixed list. */
  choice<T extends string>(section: Json, key: string, path: string, choices: readonly T[], fallback: T): T {
    const value = this.string(section, key, path, fallback);

    if (!(choices as readonly string[]).includes(value)) {
      this.fail(`${path}.${key}`, `${path}.${key} must be one of ${choices.join(', ')}.`);
      return fallback;
    }

    return value as T;
  }

  /**
   * A Node.js executable that hook commands and the report command name as their first word, run by bash, PowerShell or cmd. Those shells
   * agree only on a word with no whitespace, quotes or shell characters, written with forward slashes, so a path is refused otherwise and its
   * backslashes are turned to slashes. Its name must be `node` or `node.exe`, which is how Volant Code tells its own hook entries apart.
   */
  nodePath(section: Json, key: string, path: string, fallback: string): string {
    const value = this.path(section, key, path, fallback).replaceAll('\\', '/');

    if (!isNodeCommand(value)) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a path to node or node.exe with no spaces or shell characters.`);
      return fallback;
    }

    return value;
  }

  /** A key combination that can hold to talk (`keyComboRefusal`), written in its usual form, such as `Ctrl+Space`. */
  keyCombo(section: Json, key: string, path: string, fallback: string): string {
    const value = this.string(section, key, path, fallback);
    const refusal = keyComboRefusal(value);

    if (refusal !== null) {
      this.fail(`${path}.${key}`, `${path}.${key} ${refusal}`);
      return fallback;
    }

    return formatKeyCombo(parseKeyCombo(value)!);
  }

  /** A non-empty string naming an executable. */
  path(section: Json, key: string, path: string, fallback: string): string {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'string' || value === '') {
      this.fail(`${path}.${key}`, `${path}.${key} must be a path.`);
      return fallback;
    }

    return value;
  }
}

/**
 * Parses `settings.json`, with the settings each of `harnesses` declares under `sessions`. Any error outside `playbooks` rejects the whole
 * file, so the server keeps the last valid settings.
 */
export function parseSettings(text: string, harnesses: HarnessDeclarations): SettingsResult {
  let root: unknown;

  try {
    root = JSON.parse(text);
  } catch (error) {
    return { errors: [{ path: '', message: `settings.json is not valid JSON: ${(error as Error).message}`, scope: 'file' }] };
  }

  if (!isObject(root)) {
    return { errors: [{ path: '', message: 'settings.json must contain an object.', scope: 'file' }] };
  }

  const read = new Reader();
  read.unknown(root, ['plugins', 'sessions', 'models', 'harnesses', 'triage', 'repos', 'sources', 'schedules', 'projects', 'alerts', 'web', 'playbooks'], ROOT);
  const plugins = parsePlugins(read, root['plugins']);
  // Each playbook is checked on its own by `parsePlaybooks`, so an invalid one is left out rather than rejecting the file.
  read.section(root, 'playbooks', 'playbooks');

  const sessionsIn = read.section(root, 'sessions', 'sessions');
  const sessions = parseSessions(read, sessionsIn, harnesses);
  const models = parseModels(read, read.section(root, 'models', 'models'), sessionsIn, harnesses);
  const harnessSettings = parseHarnesses(read, read.section(root, 'harnesses', 'harnesses'), sessionsIn, harnesses);
  const triageIn = read.section(root, 'triage', 'triage');
  const triage = readFields(read, triageIn, 'triage', TRIAGE_FIELDS, {
    harness: () => (triageIn['harness'] === undefined || triageIn['harness'] === '' ? '' : read.choice(triageIn, 'harness', 'triage', harnesses.map(([id]) => id), '')),
  }) as unknown as TriageSettings;
  const repos = parseRepos(read, root['repos']);
  const names = new Set(repos.map((entry) => entry.name));
  const sources = parseSources(read, read.section(root, 'sources', 'sources'), names);
  const schedules = parseSchedules(read, read.section(root, 'schedules', 'schedules'), names);
  const projects = parseProjects(read, read.section(root, 'projects', 'projects'));
  const alerts = parseAlerts(read, read.section(root, 'alerts', 'alerts'));
  const web = parseWeb(read, read.section(root, 'web', 'web'));

  return read.errors.length > 0 ? { errors: read.errors } : { settings: { plugins, sessions, models, harnesses: harnessSettings, triage, repos, sources, schedules, projects, alerts, web }, warnings: read.warnings };
}

/** `repos`: entries with a valid, distinct name and a distinct absolute folder. */
function parseRepos(read: Reader, value: unknown): RepoEntry[] {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    read.fail('repos', 'repos must be a list of repositories, each with a name and a folder.');
    return [];
  }

  const repos: RepoEntry[] = [];

  value.forEach((entry: unknown, index) => {
    const path = `repos[${index}]`;

    if (!isObject(entry)) {
      read.fail(path, `${path} must be an object with a name and a folder.`);
      return;
    }

    read.unknown(entry, REPO_FIELDS.map((field) => field.key), path);

    const name = entry['name'];
    const folder = entry['folder'];
    const base = entry['base'] ?? '';
    const named = typeof name === 'string' && REPO_NAME.test(name);
    const placed = typeof folder === 'string' && absolutePath(folder);

    if (!named) {
      read.fail(`${path}.name`, `${path}.name must be lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.`);
    } else if (repos.some((one) => one.name === name)) {
      read.fail(`${path}.name`, `${path}.name: ${name} is listed twice.`);
    }

    if (!placed) {
      read.fail(`${path}.folder`, `${path}.folder must be an absolute path.`);
    } else {
      const other = repos.find((one) => samePath(one.folder, folder));

      if (other !== undefined) {
        read.fail(`${path}.folder`, `${path}.folder: ${folder} is already listed as ${other.name}.`);
      }
    }

    if (base !== '' && !validBaseName(base)) {
      read.fail(`${path}.base`, `${path}.base must be a branch as git names it, such as origin/develop, or empty for the remote's default branch.`);
    }

    if (named && placed && (base === '' || validBaseName(base))) {
      repos.push({ name, folder, ...(base === '' ? {} : { base }) });
    }
  });

  return repos;
}

/** Why a `repos` name a source or schedule gives is refused: none named, or one the list lacks. */
function repoNameError(path: string, value: string, names: ReadonlySet<string>): string | null {
  return value === '' || names.has(value) ? null : `${path} names ${value}, which is not in Settings › Repositories.`;
}

/** Why an old `repoRoot` key is refused. */
const movedRoot = (path: string) => `${path}.repoRoot is no longer a setting; list its folder in Settings › Repositories.`;

/** The value an unset key takes: its declared default, else empty for its type. */
function fieldDefault(field: Field): unknown {
  const given = field.default;

  switch (field.type) {
    case 'boolean':
      return given === true;
    case 'integer':
      return typeof given === 'number' ? given : 0;
    case 'list':
      return Array.isArray(given) ? [...given] : [];
    case 'map':
      return {};
    default:
      return typeof given === 'string' ? given : '';
  }
}

/** The values a section's declared fields take when none is set. */
export function fieldDefaults(fields: readonly Field[]): Record<string, unknown> {
  return Object.fromEntries(fields.map((field) => [field.key, fieldDefault(field)]));
}

/** A declared setting, checked by its type, its choices and its range; an unset one is its default. */
function fieldValue(read: Reader, section: Json, key: string, path: string, field: Field): unknown {
  const fallback = fieldDefault(field);

  switch (field.type) {
    case 'boolean':
      return read.boolean(section, key, path, fallback as boolean);
    case 'integer':
      return field.min === undefined && field.max === undefined
        ? read.wholeNumber(section, key, path, fallback as number)
        : read.integer(section, key, path, fallback as number, field.min ?? Number.MIN_SAFE_INTEGER, field.max);
    case 'list':
      return read.strings(section, key, path, fallback as string[]);
    case 'map':
      return read.stringMap(section, key, path, field.options);
    case 'path':
      return read.path(section, key, path, fallback as string);
    case 'key':
      return read.keyCombo(section, key, path, fallback as string);
    case 'select':
      return read.choice(section, key, path, field.options ?? [], fallback as string);
    case 'text':
      return read.string(section, key, path, fallback as string);
    case 'model':
      return read.modelRef(section, key, path, (fallback as string | undefined) ?? '');
  }
}

/**
 * A section's declared fields, after refusing a key it does not declare; `fields are read in declaration order; `own` reads the keys that
 * hold more than their type says, such as a list of host names.
 */
function readFields(read: Reader, section: Json, path: string, fields: readonly Field[], own: Readonly<Record<string, () => unknown>> = {}): Record<string, unknown> {
  read.unknown(section, fields.map((field) => field.key), path);

  return Object.fromEntries(fields.map((field) => [field.key, own[field.key]?.() ?? fieldValue(read, section, field.key, path, field)]));
}

const declared = (fields: readonly Field[], key: string): Field => fields.find((field) => field.key === key)!;

/** The older keys in `sessions` that harnesses' fields were read from, as `[parent, key]` with an empty parent for a top-level key. */
function olderKeys(harnesses: HarnessDeclarations): [string, string][] {
  return harnesses.flatMap(([, { settings }]) =>
    Object.values(settings.older ?? {}).map((older): [string, string] => (older.includes('.') ? [older.slice(0, older.indexOf('.')), older.slice(older.indexOf('.') + 1)] : ['', older])),
  );
}

/** The `sessions` object: the settings every harness shares, besides the older keys that `models` and `harnesses` read. */
function parseSessions(read: Reader, sessionsIn: Json, harnesses: HarnessDeclarations): SessionSettings {
  const older = olderKeys(harnesses);
  const parents = [...new Set(older.flatMap(([parent]) => (parent === '' ? [] : [parent])))];

  read.unknown(sessionsIn, [...SESSIONS_FIELDS.map((field) => field.key), OLDER_DEFAULT_HARNESS, ...older.map(([parent, key]) => (parent === '' ? key : parent))], 'sessions');

  for (const parent of parents) {
    read.unknown(read.section(sessionsIn, parent, `sessions.${parent}`), older.filter(([one]) => one === parent).map(([, key]) => key), `sessions.${parent}`);
  }

  return {
    concurrency: fieldValue(read, sessionsIn, 'concurrency', 'sessions', declared(SESSIONS_FIELDS, 'concurrency')),
    nodePath: read.nodePath(sessionsIn, 'nodePath', 'sessions', fieldDefault(declared(SESSIONS_FIELDS, 'nodePath')) as string),
    installHooks: fieldValue(read, sessionsIn, 'installHooks', 'sessions', declared(SESSIONS_FIELDS, 'installHooks')),
    artifactsFolder: fieldValue(read, sessionsIn, 'artifactsFolder', 'sessions', declared(SESSIONS_FIELDS, 'artifactsFolder')),
    autoStart: fieldValue(read, sessionsIn, 'autoStart', 'sessions', declared(SESSIONS_FIELDS, 'autoStart')),
  } as SessionSettings;
}

/** `models`: the default harness, else the older `sessions.provider`, else the first registered. */
function parseModels(read: Reader, modelsIn: Json, sessionsIn: Json, harnesses: HarnessDeclarations): ModelSettings {
  const ids = harnesses.map(([id]) => id);

  read.unknown(modelsIn, ['default', 'generations'], 'models');

  const defaults = read.section(modelsIn, 'default', 'models.default');

  read.unknown(defaults, ['harness'], 'models.default');

  if (Object.hasOwn(defaults, 'harness') && Object.hasOwn(sessionsIn, OLDER_DEFAULT_HARNESS)) {
    read.warn(`sessions.${OLDER_DEFAULT_HARNESS}`, `sessions.${OLDER_DEFAULT_HARNESS} is ignored because models.default.harness is set; remove it.`);
  }

  const [section, path] = Object.hasOwn(defaults, 'harness') || !Object.hasOwn(sessionsIn, OLDER_DEFAULT_HARNESS) ? [defaults, 'models.default'] : [sessionsIn, 'sessions'];
  const key = section === defaults ? 'harness' : OLDER_DEFAULT_HARNESS;
  // No registered harness leaves the harness empty, unless the file names one.
  const harness = ids.length === 0 && section[key] === undefined ? '' : read.choice(section, key, path, ids, ids[0] ?? '');

  return { default: { harness }, generations: read.choice(modelsIn, 'generations', 'models', GENERATIONS, 'newest') as Generations };
}

/**
 * `harnesses`: each registered harness's object, read through its own declaration. A field that is not set there is read from its older key in
 * `sessions`, and one set in both places takes the current key, with a warning.
 */
function parseHarnesses(read: Reader, harnessesIn: Json, sessionsIn: Json, harnesses: HarnessDeclarations): Record<string, HarnessValues> {
  read.unknown(harnessesIn, harnesses.map(([id]) => id), 'harnesses');

  return Object.fromEntries(
    harnesses.map(([id, { settings }]) => {
      const path = `harnesses.${id}`;
      const own = read.section(harnessesIn, id, path);

      read.unknown(own, settings.fields.map((field) => field.key), path);

      return [
        id,
        Object.fromEntries(
          settings.fields.map((field) => {
            const older = settings.older?.[field.key];
            const dot = older?.indexOf('.') ?? -1;
            const olderSection = older === undefined ? undefined : dot === -1 ? sessionsIn : sessionsIn[older.slice(0, dot)];
            const olderKey = older === undefined ? '' : older.slice(dot + 1);
            const hasOlder = isObject(olderSection) && Object.hasOwn(olderSection, olderKey);

            if (Object.hasOwn(own, field.key) || !hasOlder) {
              if (hasOlder) {
                read.warn(`sessions.${older!}`, `sessions.${older!} is ignored because ${path}.${field.key} is set; remove it.`);
              }

              return [field.key, fieldValue(read, own, field.key, path, field)];
            }

            return [field.key, fieldValue(read, olderSection, olderKey, dot === -1 ? 'sessions' : `sessions.${older!.slice(0, dot)}`, field)];
          }),
        ),
      ];
    }),
  );
}

/** `sources`: each configured source's common keys, its own keys left in `options` for its kind to check; `names` are the `repos` entries' names. */
function parseSources(read: Reader, sourcesIn: Json, names: ReadonlySet<string>): Settings['sources'] {
  const sources: Record<string, SourceSettings> = {};
  const common = new Set(SOURCE_FIELDS.map((field) => field.key));

  for (const name of Object.keys(sourcesIn)) {
    const path = `sources.${name}`;
    const sourceIn = read.section(sourcesIn, name, path);
    const { enabled, repoRoot, ...rest } = sourceIn;
    const own = Object.fromEntries(Object.entries(rest).filter(([key]) => common.has(key)));
    const options = Object.fromEntries(Object.entries(rest).filter(([key]) => !common.has(key)));
    const entry = builtInSource(name)?.sourcesEntry ?? null;

    if (!NAME.test(name)) {
      read.fail(path, `${path}: a source's name must be lowercase letters, digits and hyphens.`);
    } else if (entry !== null) {
      // A built-in source has no section, so its keys get no checks of their own.
      read.fail(path, `${path}: ${entry.refused}`);
      continue;
    }

    if (enabled !== undefined) {
      read.fail(`${path}.enabled`, `${path}.enabled is not a setting; turn a source on and off in the list's header.`);
    }

    if (repoRoot !== undefined) {
      read.fail(`${path}.repoRoot`, movedRoot(path));
    }

    const values = readFields(read, own, path, SOURCE_FIELDS, { explorerFolders: () => parseExplorerFolders(read, own['explorerFolders'], path) });
    const { kind, pollIntervalSeconds, repository, triagePlaybook, setupPrompt, namespace, explorerFolders } = values as unknown as Omit<SourceSettings, 'options'> & { explorerFolders: string[] };
    const unlisted = repoNameError(`${path}.repository`, repository, names);

    if (unlisted !== null) {
      read.fail(`${path}.repository`, unlisted);
    }

    sources[name] = { kind: kind || name, pollIntervalSeconds, repository, triagePlaybook, setupPrompt, namespace, ...(explorerFolders.length > 0 ? { explorerFolders } : {}), options };
  }

  return sources;
}

function parseSchedules(read: Reader, schedulesIn: Json, names: ReadonlySet<string>): Record<string, ScheduleSettings> {
  const schedules: Record<string, ScheduleSettings> = {};

  for (const name of Object.keys(schedulesIn)) {
    const path = `schedules.${name}`;

    if (!NAME.test(name)) {
      read.fail(path, `${path}: a schedule's name must be lowercase letters, digits and hyphens.`);
      continue;
    }

    schedules[name] = parseSchedule(read, read.section(schedulesIn, name, path), path, names);
  }

  return schedules;
}

/** An environment ID: a UUID as its server creates it, in lowercase. */
export const ENVIRONMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Whether this environment manages its project: with no project, or when the project's `managedBy` is left out or names this environment's ID.
 * One project holds every source for now, so the answer is the environment's (multi-environment.md § Managing a project).
 */
export function managesHere(projects: Readonly<Record<string, ProjectSettings>>, environmentId: string): boolean {
  return Object.values(projects).every((project) => project.managedBy === null || project.managedBy.id === environmentId);
}

/** A project's name's longest length. */
export const PROJECT_NAME_MAX = 80;

/** An environment's page address, `https://` and a host name with nothing after it but `/`, in the form compared: lowercase, without the `/`; null for another value. */
export function environmentAddress(text: string): string | null {
  const match = /^https:\/\/([^/:?#@\s]+)\/?$/i.exec(text.trim());
  const host = match?.[1]?.toLowerCase() ?? '';

  return REMOTE_HOST.test(host) ? `https://${host}` : null;
}

/** `projects`: each project's name and the environment that manages it. */
function parseProjects(read: Reader, projectsIn: Json): Record<string, ProjectSettings> {
  const projects: Record<string, ProjectSettings> = {};

  for (const key of Object.keys(projectsIn)) {
    const path = `projects.${key}`;
    const entry = read.section(projectsIn, key, path);

    if (!NAME.test(key)) {
      read.fail(path, `${path}: a project's key must be lowercase letters, digits and hyphens.`);
      continue;
    }

    read.unknown(entry, ['name', 'managedBy'], path);

    const name = read.string(entry, 'name', path, '').trim();

    if (name === '' || name.length > PROJECT_NAME_MAX) {
      read.fail(`${path}.name`, `${path}.name must be a name of 1 to ${PROJECT_NAME_MAX} characters.`);
    }

    const managedBy = entry['managedBy'];

    if (managedBy !== undefined && !isObject(managedBy)) {
      read.fail(`${path}.managedBy`, `${path}.managedBy must be an object.`);
    }

    projects[key] = { name, managedBy: isObject(managedBy) ? parseManagedBy(read, managedBy, `${path}.managedBy`) : null };
  }

  // One project holds every source until a source names its project; more would each claim them all.
  if (Object.keys(projects).length > 1) {
    read.warn('projects', `Settings lists ${Object.keys(projects).length} projects. Volant Code supports one project and does not assign sources to a project yet. Keep one project entry.`);
  }

  return projects;
}

function parseManagedBy(read: Reader, entry: Json, path: string): ManagedBy {
  read.unknown(entry, ['id', 'address'], path);

  const id = read.string(entry, 'id', path, '');
  const given = entry['address'] === undefined ? null : read.string(entry, 'address', path, '');
  const address = given === null ? null : environmentAddress(given);

  if (!ENVIRONMENT_ID.test(id)) {
    read.fail(`${path}.id`, `${path}.id must be an environment's ID, as Settings › Projects shows it.`);
  }

  if (given !== null && address === null) {
    read.fail(`${path}.address`, `${path}.address must be an environment's page address, such as https://pc.tailnet.ts.net, with no port or path.`);
  }

  return { id, address };
}

function parseAlerts(read: Reader, alertsIn: Json): AlertSettings {
  return readFields(read, alertsIn, 'alerts', ALERTS_FIELDS) as unknown as AlertSettings;
}

/** `web`, where an older key loads as its current one, which wins when both are set. */
function parseWeb(read: Reader, webIn: Json): WebSettings {
  for (const [older, current] of Object.entries(RENAMED_WEB_KEYS)) {
    if (Object.hasOwn(webIn, older) && Object.hasOwn(webIn, current)) {
      read.warn(`web.${older}`, `web.${older} is ignored because web.${current} is set; remove it.`);
    }
  }

  const all = currentWebKeys(webIn);
  const { appearance: _appearance, background: _background, ...web } = all;
  const fields = readFields(
    read,
    web,
    'web',
    WEB_FIELDS,
    {
      allowedHosts: () => read.names(web, 'allowedHosts', 'web', REMOTE_HOST, 'host names such as pc.tailnet.ts.net, without a port'),
      allowedLogins: () => read.names(web, 'allowedLogins', 'web', /^[^\s,;]+$/, 'logins without spaces'),
    },
  );

  const backgroundIn = read.section(all, 'background', 'web.background');

  read.unknown(backgroundIn, BACKGROUND_SCHEMES, 'web.background');

  const background = Object.fromEntries(BACKGROUND_SCHEMES.map((scheme) => [scheme, readFields(read, read.section(backgroundIn, scheme, `web.background.${scheme}`), `web.background.${scheme}`, BACKGROUND_FIELDS)]));

  const appearance = readFields(read, read.section(all, 'appearance', 'web.appearance'), 'web.appearance', APPEARANCE_FIELDS);

  return { ...fields, appearance, background } as unknown as WebSettings;
}

/** A source's `explorerFolders`: distinct plain relative folder paths; a trailing slash is dropped. */
function parseExplorerFolders(read: Reader, value: unknown, path: string): string[] {
  if (value === undefined) {
    return [];
  }

  const folders = Array.isArray(value) ? value.map((one) => (typeof one === 'string' ? one.trim().replace(/\/+$/, '') : '')) : null;

  if (folders === null || folders.some(invalidExplorerFolder)) {
    read.fail(`${path}.explorerFolders`, `${path}.explorerFolders must be a list of folders relative to the worktree, such as out/reports, with forward slashes and no .., .git or node_modules.`);
    return [];
  }

  return [...new Set(folders)];
}

/** `plugins`: distinct module paths, each absolute or starting with `~`. */
function parsePlugins(read: Reader, value: unknown): string[] {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string' && /^(~[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(entry))) {
    read.fail('plugins', 'plugins must list module paths, each absolute or starting with ~.');
    return [];
  }

  return [...new Set(value as string[])];
}

/** A schedule's `day` in the form its period reads: a weekday's choice or a day of the month. */
const dayField = (type: Field['type']): Field => SCHEDULE_FIELDS.find((field) => field.key === 'day' && field.type === type)!;

function parseSchedule(read: Reader, entry: Json, path: string, names: ReadonlySet<string>): ScheduleSettings {
  const { repoRoot, ...rest } = entry;

  read.unknown(rest, [...new Set(SCHEDULE_FIELDS.map((field) => field.key))], path);

  if (repoRoot !== undefined) {
    read.fail(`${path}.repoRoot`, movedRoot(path));
  }

  const playbook = read.string(entry, 'playbook', path, '');
  const repo = read.string(entry, 'repo', path, '');
  const every = entry['every'] === undefined ? null : (read.choice(entry, 'every', path, declared(SCHEDULE_FIELDS, 'every').options ?? [], 'day') as SchedulePeriod);
  let day: Weekday | number | null = null;
  let at: number | null = null;

  if (playbook === '') {
    read.fail(`${path}.playbook`, `${path}.playbook must name a task playbook.`);
  }

  if (repo === '') {
    read.fail(`${path}.repo`, `${path}.repo must name a repository in Settings › Repositories.`);
  } else if (repoNameError(`${path}.repo`, repo, names) !== null) {
    read.fail(`${path}.repo`, repoNameError(`${path}.repo`, repo, names)!);
  }

  if (every === 'week') {
    const weekdays = dayField('select').options ?? [];

    day = read.choice(entry, 'day', path, weekdays, 'mon') as Weekday;

    if (entry['day'] === undefined) {
      read.fail(`${path}.day`, `${path}.day must be one of ${weekdays.join(', ')}.`);
    }
  } else if (every === 'month') {
    const { min = 1, max } = dayField('integer');

    day = read.integer(entry, 'day', path, min, min, max);

    if (entry['day'] === undefined) {
      read.fail(`${path}.day`, `${path}.day must be a whole number from ${min} to ${max}.`);
    }
  } else if (entry['day'] !== undefined) {
    read.fail(`${path}.day`, `${path}.day applies only to a weekly or monthly schedule.`);
  }

  if (every === null) {
    if (entry['at'] !== undefined) {
      read.fail(`${path}.at`, `${path}.at applies only with every.`);
    }
  } else {
    const match = typeof entry['at'] === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(entry['at']) : null;

    if (match === null) {
      read.fail(`${path}.at`, `${path}.at must be a time from 00:00 to 23:59, such as 09:00.`);
    } else {
      at = Number(match[1]) * 60 + Number(match[2]);
    }
  }

  return { playbook, repo, every, day, at };
}
