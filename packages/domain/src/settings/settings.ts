import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { BackgroundScheme, SchemeChoice } from '@volant/shared/settings/backgroundScheme';
import type { Field } from '@volant/shared/settings/field';
import type { Issue } from '@volant/shared/settings/issue';
import { formatKeyCombo, keyComboRefusal, parseKeyCombo } from '@volant/shared/settings/keyCombo';
import type { HarnessDeclarations, HarnessValues } from '../contract/harness.js';
import { builtInSource } from '../sources/builtInSources.js';
import { samePath } from '../git/repo.js';
import { validBaseName } from '../git/baseName.js';
import { APPEARANCE_FIELDS, BACKGROUND_FIELDS, THEME_FIELDS, REPO_FIELDS, SCHEDULE_FIELDS, SESSIONS_FIELDS, SOURCE_FIELDS, TRIAGE_FIELDS, UI_FIELDS, UPDATES_FIELDS, WEB_FIELDS } from './sections.js';
import type { SchedulePeriod, Weekday } from './sections.js';
import type { Harness } from '../model.js';
import { modelRefOf } from '@volant/shared/models';
import { characters, isTileColor, MAX_LETTER_CHARS, TILE_COLORS, tileLetter } from '@volant/shared/list/workLook';
import type { TileColor } from '@volant/shared/list/workLook';
import type { SourceIdentity } from '../contract/source.js';

export interface SessionSettings {
  concurrency: number;
  /** The Node.js that Volant Code's hooks and session reports run; a bare name is looked up on the running agent's PATH. */
  nodePath: string;
  /** Where a session writes an artifact nobody gave a place (`artifactsDir`); empty for `artifacts` in the Volant Code folder. */
  artifactsFolder: string;
  /**
   * This environment's auto-start: off, work that would queue without the operator's action, from triage or a schedule, waits in Not started
   * whatever its project and playbook say (`autoStartOf`).
   */
  autoStart: boolean;
}

/** `models`: the default harness, which playbook and ad-hoc sessions run in unless a playbook names its own. */
export interface ModelSettings {
  default: { harness: Harness };
}

export interface TriageSettings {
  /** The harness triage runs in; empty for `models.default.harness`. */
  harness: string;
  /** A model setting's value (`modelRefOf`): an ID or `{ follow }`; empty for the harness's model in Settings. */
  model: string | { follow: string };
  /** The model's effort; empty for the harness's in Settings. */
  effort: string;
  concurrency: number;
  timeoutSeconds: number;
}

/** Fields every source has. The source plugin validates its own keys in `options`. */
export interface SourceSettings {
  /** The key of the project its tickets belong to. */
  project: string;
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

/** A playbook that runs on a calendar, with no ticket from a source. */
export interface ScheduleSettings {
  /** The key of the project its runs belong to. */
  project: string;
  playbook: string;
  /** The `repos` entry its sessions run in. */
  repo: string;
  /** Null in an entry without a period, as earlier versions wrote for one run by hand: it loads, so the rest of the file does, and never runs. */
  every: SchedulePeriod | null;
  /** A weekly schedule's weekday or a monthly one's day of the month, 1 to 31; null otherwise. */
  day: Weekday | number | null;
  /** Local time of day in minutes after midnight; null without a period. */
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
  /** The key an earlier version kept the project's auto-start under, read only to copy it to the database (`PageStateQueries.importAutoStart`). */
  autoStart?: boolean;
  /** Its tile's color; left out, the page hashes the key into one. */
  color?: TileColor;
  /** Its tile's one or two characters, in capitals; left out, the page takes the name's initials. */
  abbreviation?: string;
  /** The keys of the other projects whose sessions on paired environments may message its sessions; this environment need not run them. */
  messagesFrom?: string[];
  /** A folder of prompt files that its sessions' message boxes list as slash commands, as an absolute path. */
  commandFolder?: string;
}

/** The settings the web page reads, in a stream's `hello` and its `settings` event. */
export interface ViewSettings {
  iframeBrowser?: boolean;
  /** Focus mode (`web.focusMode`). */
  focusMode: boolean;
  /** Show message times and notes (`web.messageTimes`). */
  messageTimes: boolean;
  /** The dictation plugin's ID, or `off` (`web.dictation`). */
  dictation: string;
  /** Hold to talk (`web.holdToTalk`). */
  holdToTalk: boolean;
  /** The key held to talk (`web.holdToTalkKey`), such as `Ctrl+Space`. */
  holdToTalkKey: string;
  /** The language the page shows, or `system` (`web.language`). */
  language: string;
  /** The color scheme the page shows (`web.appearance.scheme`). */
  scheme: SchemeChoice;
  /** Each color scheme's background image: its Dim and Blur (`web.background.<scheme>`), and its version, or null with none. */
  background: Record<BackgroundScheme, BackgroundLook & { image: string | null }>;
  /** The stylesheet the page links for the themes chosen, null for 2026's, each scheme's token file, and why a theme did not load. */
  appearance: { href: string | null; tokens: Record<BackgroundScheme, string | null>; failures: string[] };
}

/** How a background image shows: `dim` the percentage it fades toward the page's color, `blur` its blur radius in pixels. */
export interface BackgroundLook {
  dim: number;
  blur: number;
}

/**
 * `web.appearance`: `scheme` the color scheme the page shows, `system` following the device's light or dark setting, and `theme` the theme
 * each scheme shows by ID, a file in the config folder's `themes/` or a bundled one; empty for 2026 Light or 2026 Dark.
 */
export interface AppearanceSettings {
  scheme: SchemeChoice;
  theme: Record<BackgroundScheme, string>;
}

/** `web.background`: each color scheme's Dim and Blur. */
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
  /** Gives an environment paired with this one a device pairing code for one of its devices (multi-environment.md § Auto pairing); off by default. */
  autoPair: boolean;
  /** Every message's line on every page shows its time and its optional marks; off by default. */
  messageTimes: boolean;
  /**
   * Focus mode: show a reply's primary response first, its details folded under it, but the newest reply whole until a newer one
   * comes; off, every reply shows whole.
   */
  focusMode: boolean;
  /** The ID of the plugin whose page module dictates for the mics, or `off` for no mics. */
  dictation: string;
  /** The experimental hold-to-talk mic button on a touch screen; off by default. */
  holdToTalk: boolean;
  /** The key held to talk, `Ctrl+Space` by default. */
  holdToTalkKey: string;
  /** The language every device shows, or `system` for each browser's own. */
  language: string;
  /** The color scheme every device shows. */
  appearance: AppearanceSettings;
  /** How each color scheme's background image, when one is set, shows behind the page on every device. */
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
  /** As a project's `commandFolder`, for sessions in this repository; its commands come before the project's. */
  commandFolder?: string;
  /** The key of the project it belongs to, as parsed settings give it; a repository built by hand, as in a test, may leave it out. */
  project?: string;
}

/** A `repos` entry's name: lowercase letters, digits, `.`, `_` and `-`, with at most one `/`, such as `acme/app`. */
export const REPO_NAME = /^[a-z0-9._-]+(\/[a-z0-9._-]+)?$/;

/** Whether a path is absolute on Windows or Linux: a drive letter, or a leading separator. */
export function absolutePath(path: string): boolean {
  return /^([A-Za-z]:[\\/]|[\\/])/.test(path);
}

/** The GitHub release a plugin's `release` pins: its repository's URL and numeric ID, the tag, the tag's commit and the zip's SHA-256. */
export interface ReleasePin {
  repository: string;
  repoId: number;
  tag: string;
  commit: string;
  sha256: string;
}

/**
 * A plugin settings.json names under `plugins`: its ID, its development folder starting with `~`, its release pin, or both, whether it is off,
 * and its own keys.
 */
export interface PluginEntry {
  id: string;
  path?: string;
  release?: ReleasePin;
  /** Turned off in Settings › Plugins: its manifest is read, and nothing of it loads. */
  off?: true;
  options: Record<string, unknown>;
}

export interface Settings {
  /** The plugins the server loads, in the order settings.json names them. */
  plugins: PluginEntry[];
  /** GitHub repositories, as `owner/name`, that Settings › Plugins › Browse offers beside the plugin index's, unlisted; none when absent. */
  pluginRepositories?: string[];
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
  web: WebSettings;
  ui: UiSettings;
  updates: UpdatesSettings;
}

/** `updates`: Volant Code's own. */
export interface UpdatesSettings {
  /** Whether the server asks the npm registry daily for a newer version. */
  check: boolean;
}

/** `ui`: how the selectors look on every device. */
export interface UiSettings {
  /** Whether the selectors offer the effort levels above High; off by default. */
  extremeEffort: boolean;
}

/** A source's or schedule's name: it keys tickets in the store and History. */
const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** A project's key, which tickets carry: lowercase letters, digits and hyphens. */
export const PROJECT_KEY = NAME;

/**
 * The key of a `sources`, `repos`, `playbooks` or `schedules` entry that names its project. Not `project`, which a GitHub source already uses
 * for its project board.
 */
export const PROJECT_ENTRY_KEY = 'projectKey';

/** Whether a folder path is plain and relative, with forward slashes, and names no `.git` or node_modules, which Explore never shows. */
export function invalidExplorerFolder(folder: string): boolean {
  return folder === '' || folder.length > 400 || /[\\\0:]/.test(folder) || folder.split('/').some((part) => part === '' || part === '.' || part === '..' || ['.git', 'node_modules'].includes(part.toLowerCase()));
}

/** A valid file's settings with its `warning` issues, or why the file is rejected, each a `file` issue. */
export type SettingsResult = { settings: Settings; warnings: Issue[] } | { errors: Issue[] };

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

  /** A model reference as stored: a string (an ID, or empty for the inherited one) or `{ "follow": family }`, kept in that shape. */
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

    if (ref === undefined || !('follow' in ref)) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a model ID or {"follow": family}.`);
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

  /** An entry's `projectKey`, which must name a key of `projects`; null after an error. */
  project(entry: Json, path: string, projects: Readonly<Record<string, ProjectSettings>>): string | null {
    const value = entry[PROJECT_ENTRY_KEY];

    if (typeof value !== 'string' || !Object.hasOwn(projects, value)) {
      this.fail(`${path}.${PROJECT_ENTRY_KEY}`, `${path}.${PROJECT_ENTRY_KEY} must name a project of the project picker in Settings.`);
      return null;
    }

    return value;
  }

  /** Refuses a repository or playbook an entry of `project` names that is in another project. */
  sameProject(path: string, project: string | null, owners: Owners, named: { repository?: string; repo?: string; triagePlaybook?: string; playbook?: string }): void {
    if (project === null) {
      return;
    }

    for (const [key, value] of Object.entries(named)) {
      const owner = value === undefined || value === '' ? undefined : (key === 'repository' || key === 'repo' ? owners.repos : owners.playbooks).get(value);

      if (owner !== undefined && owner !== project) {
        this.fail(`${path}.${key}`, `${path}.${key} names ${value}, which is in project ${owner}, not ${project}.`);
      }
    }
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
    return { errors: [{ path: '', message: 'settings.json must contain a JSON object.', scope: 'file' }] };
  }

  const read = new Reader();
  read.unknown(root, ['plugins', 'pluginRepositories', 'sessions', 'models', 'harnesses', 'triage', 'repos', 'sources', 'schedules', 'projects', 'alerts', 'web', 'ui', 'updates', 'playbooks'], ROOT);
  const plugins = parsePlugins(read, root['plugins']);
  const pluginRepositories = parsePluginRepositories(read, root['pluginRepositories']);
  // Each playbook is checked on its own by `parsePlaybooks`, so an invalid one is left out rather than rejecting the file.
  read.section(root, 'playbooks', 'playbooks');

  const sessionsIn = read.section(root, 'sessions', 'sessions');
  const sessions = parseSessions(read, sessionsIn);
  const models = parseModels(read, read.section(root, 'models', 'models'), harnesses);
  const harnessSettings = parseHarnesses(read, read.section(root, 'harnesses', 'harnesses'), harnesses);
  const triageIn = read.section(root, 'triage', 'triage');
  const triage = readFields(read, triageIn, 'triage', TRIAGE_FIELDS, {
    harness: () => {
      if (triageIn['harness'] === undefined || triageIn['harness'] === '') return '';
      const chosen = read.choice(triageIn, 'harness', 'triage', harnesses.map(([id]) => id), '');
      const noTriage = harnesses.find(([id]) => id === chosen)?.[1].noTriage;
      // A harness that does not triage is no choice for it; the reason says why.
      if (noTriage !== undefined) read.fail('triage.harness', noTriage);
      return noTriage === undefined ? chosen : '';
    },
  }) as unknown as TriageSettings;
  const projects = parseProjects(read, read.section(root, 'projects', 'projects'));
  const repoProjects = new Map<string, string>();
  const repos = parseRepos(read, root['repos'], projects, repoProjects);
  const names = new Set(repos.map((entry) => entry.name));
  const playbookProjects = parsePlaybookProjects(read, root['playbooks'], projects);
  const owners: Owners = { repos: repoProjects, playbooks: playbookProjects };
  const sources = parseSources(read, read.section(root, 'sources', 'sources'), names, projects, owners);
  const schedules = parseSchedules(read, read.section(root, 'schedules', 'schedules'), names, projects, owners);
  if (root['alerts'] !== undefined) {
    read.warn('alerts', ALERTS_RETIRED);
  }

  const web = parseWeb(read, read.section(root, 'web', 'web'));
  const ui = readFields(read, read.section(root, 'ui', 'ui'), 'ui', UI_FIELDS) as unknown as UiSettings;
  const updates = readFields(read, read.section(root, 'updates', 'updates'), 'updates', UPDATES_FIELDS) as unknown as UpdatesSettings;

  return read.errors.length > 0 ? { errors: read.errors } : { settings: { plugins, ...(pluginRepositories.length === 0 ? {} : { pluginRepositories }), sessions, models, harnesses: harnessSettings, triage, repos, sources, schedules, projects, web, ui, updates }, warnings: read.warnings };
}

/** `repos`: entries with a valid, distinct name, a distinct absolute folder and a project; `owners` takes each one's project by name. */
function parseRepos(read: Reader, value: unknown, projects: Readonly<Record<string, ProjectSettings>>, owners: Map<string, string>): RepoEntry[] {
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

    read.unknown(entry, [...REPO_FIELDS.map((field) => field.key), PROJECT_ENTRY_KEY], path);

    const project = read.project(entry, path, projects);

    const name = entry['name'];
    const folder = entry['folder'];
    const base = entry['base'] ?? '';
    const commandFolder = parseCommandFolder(read, entry, path);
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

    if (named && project !== null) {
      owners.set(name, project);
    }

    if (named && placed && (base === '' || validBaseName(base))) {
      repos.push({ name, folder, ...(base === '' ? {} : { base }), ...(commandFolder === '' ? {} : { commandFolder }), ...(project === null ? {} : { project }) });
    }
  });

  return repos;
}

/** Why a `repos` name a source or schedule gives is refused: none named, or one the list lacks. */
function repoNameError(path: string, value: string, names: ReadonlySet<string>): string | null {
  return value === '' || names.has(value) ? null : `${path} names ${value}, which is not in Settings › Repositories.`;
}

/** Why an old `alerts` section is ignored: each device chooses its own alerts. */
const ALERTS_RETIRED = "alerts is no longer a setting, so it is ignored: each device chooses its alerts in the bell's panel, under This device.";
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
    case 'secret':
      throw new Error(`${path}: only a plugin's manifest declares a secret.`);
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

/** The `sessions` object: the settings every harness shares. */
function parseSessions(read: Reader, sessionsIn: Json): SessionSettings {
  // `installHooks` is a retired setting, ignored so a settings.json that still holds it loads.
  read.unknown(sessionsIn, [...SESSIONS_FIELDS.map((field) => field.key), 'installHooks'], 'sessions');

  return {
    concurrency: fieldValue(read, sessionsIn, 'concurrency', 'sessions', declared(SESSIONS_FIELDS, 'concurrency')),
    nodePath: read.nodePath(sessionsIn, 'nodePath', 'sessions', fieldDefault(declared(SESSIONS_FIELDS, 'nodePath')) as string),
    artifactsFolder: fieldValue(read, sessionsIn, 'artifactsFolder', 'sessions', declared(SESSIONS_FIELDS, 'artifactsFolder')),
    autoStart: fieldValue(read, sessionsIn, 'autoStart', 'sessions', declared(SESSIONS_FIELDS, 'autoStart')),
  } as SessionSettings;
}

/** `models`: the default harness, else the first registered. */
function parseModels(read: Reader, modelsIn: Json, harnesses: HarnessDeclarations): ModelSettings {
  const ids = harnesses.map(([id]) => id);

  // `generations` is a retired setting, ignored so a settings.json that still holds it loads.
  read.unknown(modelsIn, ['default', 'generations'], 'models');

  const defaults = read.section(modelsIn, 'default', 'models.default');

  read.unknown(defaults, ['harness'], 'models.default');

  // No registered harness leaves the harness empty, unless the file names one.
  const harness = ids.length === 0 && defaults['harness'] === undefined ? '' : read.choice(defaults, 'harness', 'models.default', ids, ids[0] ?? '');

  return { default: { harness } };
}

/** `harnesses`: each registered harness's object, read through its own declaration. */
function parseHarnesses(read: Reader, harnessesIn: Json, harnesses: HarnessDeclarations): Record<string, HarnessValues> {
  read.unknown(harnessesIn, harnesses.map(([id]) => id), 'harnesses');

  return Object.fromEntries(
    harnesses.map(([id, { settings }]) => {
      const path = `harnesses.${id}`;
      const own = read.section(harnessesIn, id, path);

      read.unknown(own, settings.fields.map((field) => field.key), path);

      return [id, Object.fromEntries(settings.fields.map((field) => [field.key, fieldValue(read, own, field.key, path, field)]))];
    }),
  );
}

/**
 * `sources`: each configured source's common keys and project, its own keys left in `options` for its kind to check; `names` are the `repos`
 * entries' names.
 */
function parseSources(read: Reader, sourcesIn: Json, names: ReadonlySet<string>, projects: Readonly<Record<string, ProjectSettings>>, owners: Owners): Settings['sources'] {
  const sources: Record<string, SourceSettings> = {};
  const common = new Set(SOURCE_FIELDS.map((field) => field.key));

  for (const name of Object.keys(sourcesIn)) {
    const path = `sources.${name}`;
    const sourceIn = read.section(sourcesIn, name, path);
    const { enabled, repoRoot, [PROJECT_ENTRY_KEY]: _project, ...rest } = sourceIn;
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

    const project = read.project(sourceIn, path, projects);

    read.sameProject(path, project, owners, { repository, triagePlaybook });
    sources[name] = { project: project ?? '', kind: kind || name, pollIntervalSeconds, repository, triagePlaybook, setupPrompt, namespace, ...(explorerFolders.length > 0 ? { explorerFolders } : {}), options };
  }

  return sources;
}

function parseSchedules(read: Reader, schedulesIn: Json, names: ReadonlySet<string>, projects: Readonly<Record<string, ProjectSettings>>, owners: Owners): Record<string, ScheduleSettings> {
  const schedules: Record<string, ScheduleSettings> = {};

  for (const name of Object.keys(schedulesIn)) {
    const path = `schedules.${name}`;

    if (!NAME.test(name)) {
      read.fail(path, `${path}: a schedule's name must be lowercase letters, digits and hyphens.`);
      continue;
    }

    const entry = read.section(schedulesIn, name, path);
    const schedule = parseSchedule(read, entry, path, names);
    const project = read.project(entry, path, projects);

    read.sameProject(path, project, owners, { repo: schedule.repo, playbook: schedule.playbook });
    schedules[name] = { project: project ?? '', ...schedule };
  }

  return schedules;
}

/** An environment ID: a UUID as its server creates it, in lowercase. */
export const ENVIRONMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Whether the environment `environmentId` manages `project`: when the project's `managedBy` is left out or names that ID, or when settings
 * name no such project, as with none (multi-environment.md § Managing a project).
 */
export function manages(projects: Readonly<Record<string, ProjectSettings>>, project: string | null, environmentId: string): boolean {
  const managedBy = project === null ? null : (projects[project]?.managedBy ?? null);

  return managedBy === null || managedBy.id === environmentId;
}

/** Whether work from triage or a schedule of `project` starts by itself: `sessions.autoStart` on and the project's own auto-start, which the database keeps, on. */
export function autoStartOf(settings: Pick<Settings, 'sessions'>, project: string | null, projectOn: (project: string) => boolean): boolean {
  return settings.sessions.autoStart && (project === null || projectOn(project));
}

/** The project of the source `name`'s tickets: the source's, else the first project, else none, as for a source settings no longer name. */
export function sourceProject(settings: Pick<Settings, 'projects' | 'sources'>, name: string): string {
  return settings.sources[name]?.project ?? soleProject(settings.projects) ?? '';
}

/** The project every page and source shows until a page chooses among several: the first the settings name, null with none. */
export function soleProject(projects: Readonly<Record<string, ProjectSettings>>): string | null {
  return Object.keys(projects)[0] ?? null;
}

/** Each `repos` entry's and each playbook's project, by name, for the check that an entry's references stay in its project. */
interface Owners {
  repos: ReadonlyMap<string, string>;
  playbooks: ReadonlyMap<string, string>;
}

/** Each playbook's project, by name, after checking it; an invalid playbook's other keys are `parsePlaybooks`' to report. */
function parsePlaybookProjects(read: Reader, playbooksIn: unknown, projects: Readonly<Record<string, ProjectSettings>>): Map<string, string> {
  const owners = new Map<string, string>();

  for (const [name, entry] of Object.entries(isObject(playbooksIn) ? playbooksIn : {})) {
    const project = isObject(entry) ? read.project(entry, `playbooks.${name}`, projects) : null;

    if (project !== null) {
      owners.set(name, project);
    }
  }

  return owners;
}

/** A project's name's longest length. */
export const PROJECT_NAME_MAX = 80;

/** An environment's page address, `https://` and a host name with nothing after it but `/`, in the form compared: lowercase, without the `/`; null for another value. */
export function environmentAddress(text: string): string | null {
  const match = /^https:\/\/([^/:?#@\s]+)\/?$/i.exec(text.trim());
  const host = match?.[1]?.toLowerCase() ?? '';

  return REMOTE_HOST.test(host) ? `https://${host}` : null;
}

/** `projects`: each project's name, the environment that manages it, its tile's color and abbreviation, and the projects that may message it. */
function parseProjects(read: Reader, projectsIn: Json): Record<string, ProjectSettings> {
  const projects: Record<string, ProjectSettings> = {};

  for (const key of Object.keys(projectsIn)) {
    const path = `projects.${key}`;
    const entry = read.section(projectsIn, key, path);

    if (!NAME.test(key)) {
      read.fail(path, `${path}: a project's key must be lowercase letters, digits and hyphens.`);
      continue;
    }

    read.unknown(entry, ['name', 'managedBy', 'autoStart', 'color', 'abbreviation', 'messagesFrom', 'commandFolder'], path);

    const name = read.string(entry, 'name', path, '').trim();

    if (name === '' || name.length > PROJECT_NAME_MAX) {
      read.fail(`${path}.name`, `${path}.name must be a name of 1 to ${PROJECT_NAME_MAX} characters.`);
    }

    const managedBy = entry['managedBy'];

    if (managedBy !== undefined && !isObject(managedBy)) {
      read.fail(`${path}.managedBy`, `${path}.managedBy must be an object.`);
    }

    const color = entry['color'] === undefined ? null : read.string(entry, 'color', path, '');

    if (color !== null && !isTileColor(color)) {
      read.fail(`${path}.color`, `${path}.color must be one of ${TILE_COLORS.join(', ')}.`);
    }

    const abbreviation = entry['abbreviation'] === undefined ? null : read.string(entry, 'abbreviation', path, '');

    if (abbreviation !== null && (abbreviation === '' || /\s/u.test(abbreviation) || characters(abbreviation).length > MAX_LETTER_CHARS)) {
      read.fail(`${path}.abbreviation`, `${path}.abbreviation must be one or two characters, without spaces.`);
    }

    const messagesFrom = read.strings(entry, 'messagesFrom', path, []);
    const notKey = messagesFrom.find((one) => !NAME.test(one));

    if (notKey !== undefined) {
      read.fail(`${path}.messagesFrom`, `${path}.messagesFrom: "${notKey}" is not a project's key, which is lowercase letters, digits and hyphens.`);
    }

    const commandFolder = parseCommandFolder(read, entry, path);

    if (entry['autoStart'] !== undefined) {
      read.warn(`${path}.autoStart`, `${path}.autoStart is ignored, because the database keeps each project's auto-start. Remove it once every computer that uses this file runs a version that says so.`);
    }

    projects[key] = {
      name,
      managedBy: isObject(managedBy) ? parseManagedBy(read, managedBy, `${path}.managedBy`) : null,
      ...(entry['autoStart'] === undefined ? {} : { autoStart: read.boolean(entry, 'autoStart', path, true) }),
      ...(color !== null && isTileColor(color) ? { color } : {}),
      ...(abbreviation === null || tileLetter(abbreviation) === '' ? {} : { abbreviation: tileLetter(abbreviation) }),
      ...(messagesFrom.length === 0 ? {} : { messagesFrom }),
      ...(commandFolder === '' ? {} : { commandFolder }),
    };
  }

  return projects;
}

/** An entry's `commandFolder`, empty when left out or not an absolute path. */
function parseCommandFolder(read: Reader, entry: Json, path: string): string {
  const folder = read.string(entry, 'commandFolder', path, '');

  if (folder === '' || absolutePath(folder)) return folder;

  read.fail(`${path}.commandFolder`, `${path}.commandFolder must be an absolute path, or empty.`);
  return '';
}

function parseManagedBy(read: Reader, entry: Json, path: string): ManagedBy {
  read.unknown(entry, ['id', 'address'], path);

  const id = read.string(entry, 'id', path, '');
  const given = entry['address'] === undefined ? null : read.string(entry, 'address', path, '');
  const address = given === null ? null : environmentAddress(given);

  if (!ENVIRONMENT_ID.test(id)) {
    read.fail(`${path}.id`, `${path}.id must be an environment's ID, as Settings › This environment shows it.`);
  }

  if (given !== null && address === null) {
    read.fail(`${path}.address`, `${path}.address must be an environment's page address, such as https://pc.tailnet.ts.net, with no port or path.`);
  }

  return { id, address };
}

/** `web`. */
function parseWeb(read: Reader, webIn: Json): WebSettings {
  const { appearance: _appearance, background: _background, ...web } = webIn;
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

  const backgroundIn = read.section(webIn, 'background', 'web.background');

  read.unknown(backgroundIn, BACKGROUND_SCHEMES, 'web.background');

  const background = Object.fromEntries(BACKGROUND_SCHEMES.map((scheme) => [scheme, readFields(read, read.section(backgroundIn, scheme, `web.background.${scheme}`), `web.background.${scheme}`, BACKGROUND_FIELDS)]));

  const appearanceIn = read.section(webIn, 'appearance', 'web.appearance');
  const { theme: _theme, ...appearanceFields } = appearanceIn;
  const appearance = {
    ...readFields(read, appearanceFields, 'web.appearance', APPEARANCE_FIELDS),
    theme: readFields(read, read.section(appearanceIn, 'theme', 'web.appearance.theme'), 'web.appearance.theme', THEME_FIELDS),
  };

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

/** A plugin's ID: lowercase letters, digits and hyphens. */
export const PLUGIN_ID = /^[a-z0-9][a-z0-9-]*$/;

/** The keys under `plugins.<id>` that Volant Code reads, which no plugin's own field may take. */
export const PLUGIN_RESERVED_KEYS: readonly string[] = ['path', 'off', 'release'];

/** Whether `value` is a release pin as settings.json holds one. */
export function isReleasePin(value: unknown): value is ReleasePin {
  return (
    isObject(value) &&
    typeof value['repository'] === 'string' &&
    /^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(value['repository']) &&
    Number.isSafeInteger(value['repoId']) &&
    (value['repoId'] as number) > 0 &&
    typeof value['tag'] === 'string' &&
    value['tag'] !== '' &&
    typeof value['commit'] === 'string' &&
    /^[0-9a-f]{40}$/.test(value['commit']) &&
    typeof value['sha256'] === 'string' &&
    /^[0-9a-f]{64}$/.test(value['sha256'])
  );
}

/**
 * `plugins`: a map of plugin IDs to `{ path?, release?, off?, ...its own keys }`, `path` a folder starting with `~`, since several computers share
 * the file, and `release` the GitHub release it is pinned to; an entry with neither holds only keys, such as an included plugin's. A plugin's
 * problem warns on that plugin and leaves it out, never rejecting the file; so does the list of module paths of earlier builds.
 */
/** A GitHub repository as Browse names it: `owner/name`. */
export const REPOSITORY_NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** `pluginRepositories`: each `owner/name` once; another value is a warning and left out. */
function parsePluginRepositories(read: Reader, value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    read.warn('pluginRepositories', 'pluginRepositories must be a list of GitHub repositories, as ["octo/volant-notes"].');
    return [];
  }

  const names: string[] = [];

  value.forEach((one: unknown, index) => {
    if (typeof one !== 'string' || !REPOSITORY_NAME.test(one)) read.warn(`pluginRepositories[${index}]`, 'Each of pluginRepositories names a GitHub repository as owner/name.');
    else if (!names.some((name) => name.toLowerCase() === one.toLowerCase())) names.push(one);
  });

  return names;
}

function parsePlugins(read: Reader, value: unknown): PluginEntry[] {
  if (value === undefined) {
    return [];
  }

  if (Array.isArray(value)) {
    read.warn('plugins', 'plugins now maps each plugin\'s ID to its folder; replace the list with "plugins": { "<id>": { "path": "<folder>" } }.');
    return [];
  }

  if (!isObject(value)) {
    read.warn('plugins', 'plugins must map each plugin\'s ID to its folder, as "plugins": { "<id>": { "path": "~/<folder>" } }.');
    return [];
  }

  return Object.entries(value).flatMap(([id, entry]): PluginEntry[] => {
    const path = `plugins.${id}`;

    if (!PLUGIN_ID.test(id)) {
      read.warn(path, `${path}: a plugin's ID must be lowercase letters, digits and hyphens.`);
      return [];
    }

    if (!isObject(entry)) {
      read.warn(path, `${path} must be an object of the plugin's settings, as "${id}": { "path": "~/volant-plugins/${id}" }.`);
      return [];
    }

    // An entry with neither a folder nor a release holds only keys: an included plugin's, else a plugin the registry says is missing.
    const folder = entry['path'];
    const release = entry['release'];

    if (folder !== undefined && (typeof folder !== 'string' || !/^~([\\/]|$)/.test(folder))) {
      read.warn(`${path}.path`, `${path}.path must be the plugin's folder under your home folder, starting with ~, as "~/volant-plugins/${id}".`);
      return [];
    }

    if (release !== undefined && !isReleasePin(release)) {
      read.warn(`${path}.release`, `${path}.release must be { repository, repoId, tag, commit, sha256 } as Volant Code wrote it; install the plugin again.`);
      return [];
    }

    const { path: _path, off, release: _release, ...options } = entry as Json;

    if (off !== undefined && typeof off !== 'boolean') {
      read.warn(`${path}.off`, `${path}.off must be true or false.`);
      return [];
    }

    return [{ id, ...(typeof folder === 'string' ? { path: folder } : {}), ...(release === undefined ? {} : { release: release as ReleasePin }), ...(off === true ? { off } : {}), options }];
  });
}

/** A schedule's `day` in the form its period reads: a weekday's choice or a day of the month. */
const dayField = (type: Field['type']): Field => SCHEDULE_FIELDS.find((field) => field.key === 'day' && field.type === type)!;

function parseSchedule(read: Reader, entry: Json, path: string, names: ReadonlySet<string>): Omit<ScheduleSettings, 'project'> {
  const { repoRoot, [PROJECT_ENTRY_KEY]: _project, ...rest } = entry;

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
