import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registry } from '@volant/shared/registry';
import type { Issue } from '@volant/shared/settings/issue';
import type { Result, Schema } from '@volant/shared/routes/schema';
import type { Source, SourceOptionsIssue, SourceOptionsParse, SourcePlugin } from '@volant/domain/contract/source';
import { PLUGIN_ID, PLUGIN_RESERVED_KEYS } from '@volant/domain/settings/settings';
import type { PluginEntry, ReleasePin, SourceSettings } from '@volant/domain/settings/settings';
import type { PluginManifest, PluginModule } from '@volant/domain/contract/plugin';
import type { Field } from '@volant/shared/settings/field';
import { SOURCE_FIELDS } from '@volant/domain/settings/sections';
import { linksIn } from '@volant/domain/links/linkKinds';
import type { LinkKinds } from '@volant/domain/links/linkKinds';
import { installsFolder, inventoryChanges, readInstall, shownFolder } from '../plugins/installs.js';
import type { InstallRecord } from '../plugins/installs.js';
const KIND = /^[a-z0-9][a-z0-9-]*$/;

/** A source kind a plugin's module adds. */
export const sourcePlugin: Schema<SourcePlugin> = { parse: parsePlugin };

function parsePlugin(value: unknown): Result<SourcePlugin> {
  const plugin = value as Partial<SourcePlugin> | null;

  if (typeof plugin !== 'object' || plugin === null) {
    return { error: 'it is not a source plugin.' };
  }

  if (typeof plugin.kind !== 'string' || !KIND.test(plugin.kind)) {
    return { error: 'its kind must be lowercase letters, digits and hyphens.' };
  }

  if (typeof plugin.label !== 'string' || plugin.label === '' || typeof plugin.settings?.parse !== 'function' || typeof plugin.create !== 'function') {
    return { error: 'it needs a label, settings with a parse, and create.' };
  }

  if (plugin.describe !== undefined && typeof plugin.describe !== 'function') {
    return { error: 'its describe must be a function.' };
  }

  if (plugin.icon !== undefined && !isIcon(plugin.icon)) {
    return { error: 'its icon needs a numeric viewBox with positive dimensions, a path, and optional color (hex, or {dark, light} in hex), width from 1 to 64, fillRule of nonzero or evenodd, outline true and keyColor ({dark, light} in hex).' };
  }

  if (plugin.keyLabel !== undefined && (typeof plugin.keyLabel !== 'string' || !/^\S+$/.test(plugin.keyLabel))) {
    return { error: 'its keyLabel must be text without spaces.' };
  }

  if (!Array.isArray(plugin.settings.fields) || !plugin.settings.fields.every((field) => isField(field))) {
    return { error: 'its settings.fields must list fields, each with a key, a label, a type of text, integer, boolean, list, map, path or select, and optional string help and hint, a default of the field\'s type, boolean advanced, and for a select its options as strings.' };
  }

  // A key every source has is read before the plugin sees its keys, so the plugin's own would never reach it.
  const common = plugin.settings.fields.find((field) => SOURCE_FIELDS.some((one) => one.key === field.key.split('.')[0]));

  if (common !== undefined) {
    return { error: `its settings.fields declares ${common.key}, which every source has.` };
  }

  return { value: plugin as SourcePlugin };
}

function isIcon(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const icon = value as Record<string, unknown>;
  const parts = typeof icon['viewBox'] === 'string' ? icon['viewBox'].trim().split(/[ ,]+/) : [];
  const box = parts.map(Number);

  return box.length === 4 && parts.every((part) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(part)) && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0 &&
    typeof icon['path'] === 'string' && icon['path'].trim() !== '' &&
    (icon['color'] === undefined || isHex(icon['color']) || isThemeColor(icon['color'])) &&
    (icon['width'] === undefined || (typeof icon['width'] === 'number' && Number.isFinite(icon['width']) && icon['width'] >= 1 && icon['width'] <= 64)) &&
    (icon['fillRule'] === undefined || icon['fillRule'] === 'nonzero' || icon['fillRule'] === 'evenodd') &&
    (icon['outline'] === undefined || icon['outline'] === true) &&
    (icon['keyColor'] === undefined || isThemeColor(icon['keyColor']));
}

const isHex = (value: unknown): boolean => typeof value === 'string' && /^#(?:[a-f0-9]{3}|[a-f0-9]{4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value);
const isThemeColor = (value: unknown): boolean => typeof value === 'object' && value !== null && isHex((value as Record<string, unknown>)['dark']) && isHex((value as Record<string, unknown>)['light']);

const FIELD_TYPES = new Set(['text', 'integer', 'boolean', 'list', 'map', 'path', 'select']);

/** Whether `value` can be a field's default: text for a text field, a whole number for an integer, and so on; a map has none. */
function isDefault(type: unknown, value: unknown): boolean {
  switch (type) {
    case 'text':
    case 'path':
    case 'select':
      return typeof value === 'string';
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'list':
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
    default:
      return false;
  }
}

/** Whether `value` declares a field: of a source kind, or with `secrets`, of a plugin, which alone may take a secret. */
function isField(value: unknown, secrets = false): boolean {
  const field = value as Record<string, unknown> | null;

  return (
    typeof field === 'object' &&
    field !== null &&
    typeof field['key'] === 'string' &&
    field['key'] !== '' &&
    typeof field['label'] === 'string' &&
    (FIELD_TYPES.has(field['type'] as string) || (secrets && field['type'] === 'secret')) &&
    ['help', 'hint'].every((key) => field[key] === undefined || typeof field[key] === 'string') &&
    (field['default'] === undefined || isDefault(field['type'], field['default'])) &&
    (field['advanced'] === undefined || typeof field['advanced'] === 'boolean') &&
    (field['type'] !== 'select' || (Array.isArray(field['options']) && field['options'].every((option) => typeof option === 'string')))
  );
}

/** Whether `plugin`'s keys would start as those of one of `others` do: by its key label, else its kind. */
function keyClash(plugin: SourcePlugin, others: readonly SourcePlugin[]): boolean {
  const starts = (one: SourcePlugin): string[] => [one.kind, ...(one.keyLabel === undefined ? [] : [one.keyLabel])];
  const own = starts(plugin);

  return others.some((other) => starts(other).some((start) => own.includes(start)));
}

/** A plugin settings.json names, as its folder holds it. */
export interface LoadedPlugin {
  readonly id: string;
  /** Its folder, the home folder in place of `~`. */
  readonly folder: string;
  /** Its manifest; null where its folder holds none that reads. */
  readonly manifest: PluginManifest | null;
  /** Its server module; null without one, or where it failed to load. */
  readonly module: PluginModule | null;
  /** Its own keys, checked by its fields' types and its module's parse, which `create` gets; null where they have issues. */
  readonly settings: Record<string, unknown> | null;
  /** Why it does not run, or null. */
  readonly error: string | null;
  /** Why it loads nothing though nothing is wrong, as a sentence: it is off, or its module was not imported for a check of a draft; else null. */
  readonly waits?: string;
  /** What its manifest holds that this Volant Code does not read. */
  readonly warnings?: readonly string[];
  /** For a plugin settings.json pins to a release, what runs on this computer ({@link ReleaseState}). */
  readonly release?: ReleaseState;
  /** Included with Volant Code: it loads from the install's included folder. */
  readonly included?: true;
  /** An included plugin turned off in this environment: its manifest is read and nothing of it loads, apart from {@link waits}. */
  readonly disabled?: true;
  /** Its page module's bytes as read at load, which are served, and their hash, which the page's address for it names; none without one, or while it is off. */
  readonly page?: { readonly bytes: Buffer; readonly hash: string };
}

/** The plugins included with this install: their folder (`included/<build>`), and whether each is on in this environment. */
export interface IncludedPlugins {
  readonly folder: string | null;
  /** Whether included plugin `id` is on here, `defaultOn` being its manifest's choice for an environment that never set it. */
  enabled(id: string, defaultOn: boolean): boolean;
}

const NO_INCLUDED: IncludedPlugins = { folder: null, enabled: () => false };

/** A pinned plugin on this computer: the pin, the release installed here or null, which source runs, whether it has a development folder too, and whether its files changed since install. */
export interface ReleaseState {
  readonly pin: ReleasePin;
  readonly installed: InstallRecord['release'] | null;
  readonly source: 'release' | 'development';
  readonly development: boolean;
  readonly changed: boolean;
}

/** The plugins one settings file names, the source kinds the built-ins and they add, and each plugin's problems, at its own path. */
export interface PluginSet {
  get(kind: string): SourcePlugin | undefined;
  all(): SourcePlugin[];
  plugins: readonly LoadedPlugin[];
  errors: Issue[];
  /** Each plugin's {@link LoadedPlugin.waits}, so a source of a kind it would add is a warning that says why. */
  waits: string[];
  /** The included plugins off in this environment, as a sentence a source of an unknown kind adds; none when every one is on. */
  offNote?: string[];
}

export function pluginSet(loaded: readonly LoadedPlugin[] = [], initial: readonly SourcePlugin[] = [], issues: readonly Issue[] = []): PluginSet {
  const kinds = registry<SourcePlugin>();
  const errors: Issue[] = [...issues];
  const warn = (id: string, message: string): void => void errors.push({ path: `plugins.${id}`, message: `plugins.${id}: ${message}`, scope: 'warning' });
  for (const plugin of initial) {
    kinds.add(plugin.kind, plugin);
  }

  for (const entry of loaded) {
    if (entry.error !== null) {
      warn(entry.id, entry.error);
    }

    for (const warning of entry.warnings ?? []) {
      warn(entry.id, warning);
    }

    for (const plugin of entry.module?.sources ?? []) {
      if (kinds.get(plugin.kind) !== undefined) {
        warn(entry.id, `another plugin has kind ${plugin.kind}.`);
      } else if (keyClash(plugin, kinds.all().map(([, one]) => one))) {
        // Keys start with the kind's key label, else its name, and name workspace files, so two kinds never start keys alike.
        warn(entry.id, `another plugin's keys start with ${plugin.keyLabel ?? plugin.kind}.`);
      } else {
        kinds.add(plugin.kind, plugin);
      }
    }
  }

  // An included plugin off here explains a source of an unknown kind only by name, so it never turns every unknown kind into a warning.
  const off = loaded.filter((entry) => entry.disabled === true).map((entry) => entry.manifest?.name ?? entry.id);
  const offNote = off.length === 0 ? [] : [`Included plugins that are off in this environment: ${off.join(', ')}.`];

  return { get: (kind) => kinds.get(kind), all: () => kinds.all().map(([, plugin]) => plugin), plugins: loaded, errors, waits: loaded.flatMap((entry) => entry.waits ?? []), offNote };
}

/** Why a plugin of an ID Volant Code includes is refused: one ID, one plugin. */
export const includedRefusal = (id: string): string => `Volant Code includes a plugin with the ID ${id}.`;

/** The manifest's file in a plugin's folder. */
export const MANIFEST = 'volant-plugin.json';

/** The manifest's keys this Volant Code reads; a plugin written for a later one may hold others, which are warned of. */
const MANIFEST_KEYS: readonly string[] = ['id', 'name', 'version', 'description', 'guide', 'icon', 'server', 'page', 'fields', 'app', 'dictation', 'defaultOn'];

/** The keys earlier Volant Codes read and this one ignores, which a plugin should drop rather than wait for an update. */
const DROPPED_KEYS: readonly string[] = ['protocol', 'ui', 'routes'];

/** A warning for each key of `manifest` this Volant Code does not read. */
export function unknownManifestKeys(manifest: object): string[] {
  return Object.keys(manifest)
    .filter((key) => !MANIFEST_KEYS.includes(key))
    .map((key) => (DROPPED_KEYS.includes(key) ? `${MANIFEST} has ${key}, which Volant Code no longer reads; remove it.` : `${MANIFEST} has ${key}, which this Volant Code does not know; update Volant Code.`));
}

/** Whether `path`, relative to a plugin's folder, stays inside `folder`, also relative to it. */
const inside = (folder: string, path: string): boolean => {
  const within = relative(folder, path);

  return within !== '' && !within.startsWith('..') && !isAbsolute(within);
};

/** A plugin's manifest, or why it is refused. `folder` is the plugin's, which holds its server and page modules. */
export function parseManifest(value: unknown, folder: string): Result<PluginManifest> {
  const manifest = value as Partial<PluginManifest> | null;

  if (typeof manifest !== 'object' || manifest === null || typeof manifest.id !== 'string' || !PLUGIN_ID.test(manifest.id)) {
    return { error: `${MANIFEST} needs an id of lowercase letters, digits and hyphens.` };
  }

  if (typeof manifest.name !== 'string' || manifest.name.trim() === '' || typeof manifest.version !== 'string') {
    return { error: `${MANIFEST} needs a name and a version.` };
  }

  if (manifest.description !== undefined && typeof manifest.description !== 'string') {
    return { error: `${MANIFEST}'s description must be text.` };
  }

  if (manifest.guide !== undefined && !(typeof manifest.guide === 'string' && manifest.guide.startsWith('https://') && URL.canParse(manifest.guide))) {
    return { error: `${MANIFEST}'s guide must be an https address.` };
  }

  if (manifest.icon !== undefined && !isPluginIcon(manifest.icon)) {
    return { error: `${MANIFEST}'s icon must be a codicon's name or SVG data.` };
  }

  const at = (path: unknown): string | null => (typeof path === 'string' && path !== '' ? resolve(folder, path) : null);

  if ((manifest.server !== undefined && (at(manifest.server) === null || !inside(folder, at(manifest.server)!))) || (manifest.page !== undefined && (at(manifest.page) === null || !inside(folder, at(manifest.page)!) || !manifest.page.endsWith('.mjs')))) {
    return { error: `${MANIFEST}'s server and page must name files inside the plugin's folder, its page a .mjs file.` };
  }

  if (manifest.fields !== undefined && (!Array.isArray(manifest.fields) || !manifest.fields.every((field) => isField(field, true)) || manifest.fields.some((field) => PLUGIN_RESERVED_KEYS.includes(field.key) || field.key.includes('.')))) {
    return { error: `${MANIFEST}'s fields must list fields as a source kind's do, each keyed by one plain key other than ${PLUGIN_RESERVED_KEYS.join(', ')}.` };
  }

  if (manifest.defaultOn !== undefined && typeof manifest.defaultOn !== 'boolean') {
    return { error: `${MANIFEST}'s defaultOn must be true or false.` };
  }

  if (manifest.dictation !== undefined && (typeof manifest.dictation !== 'boolean' || (manifest.dictation && manifest.page === undefined))) {
    return { error: `${MANIFEST}'s dictation must be true or false, and needs the page module that dictates.` };
  }

  const app = manifest.app;

  if (app !== undefined && (typeof app !== 'object' || app === null || !isPluginIcon(app.icon) || manifest.page === undefined)) {
    return { error: `${MANIFEST}'s app needs an icon, a codicon's name or SVG data, and the page module that draws it.` };
  }

  return { value: manifest as PluginManifest };
}

const isPluginIcon = (icon: unknown): boolean => (typeof icon === 'object' && icon !== null && 'codicon' in icon ? typeof icon.codicon === 'string' && /^[a-z0-9-]+$/.test(icon.codicon) : isIcon(icon));

/** A server module's default export, or why it is refused. */
function parseModule(value: unknown): Result<PluginModule> {
  const module = value as Partial<PluginModule> | null;

  if (typeof module !== 'object' || module === null || (module.sources !== undefined && !Array.isArray(module.sources)) || (module.create !== undefined && typeof module.create !== 'function') || (module.parse !== undefined && typeof module.parse !== 'function')) {
    return { error: 'its server module must export default { sources?, create?, parse? }.' };
  }

  for (const source of module.sources ?? []) {
    const parsed = parsePlugin(source);

    if ('error' in parsed) {
      return { error: `a source kind it adds is refused: ${parsed.error}` };
    }
  }

  return { value: module as PluginModule };
}

/** The keys of a manifest's secrets, which settings.json never holds. */
export const secretKeys = (manifest: PluginManifest | null): string[] => (manifest?.fields ?? []).filter((field) => field.type === 'secret').map((field) => field.key);

/** What a field's type takes, in words. */
const TYPE_WORDS: Readonly<Record<string, string>> = { integer: 'a whole number in its range', boolean: 'true or false', list: 'a list of text', map: 'a map of text' };

/** Whether `value` is of a field's type, as settings.json holds it. */
function ofType(field: Field, value: unknown): boolean {
  switch (field.type) {
    case 'integer':
      return Number.isInteger(value) && (field.min === undefined || (value as number) >= field.min) && (field.max === undefined || (value as number) <= field.max);
    case 'boolean':
      return typeof value === 'boolean';
    case 'list':
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
    case 'map':
      return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === 'string');
    case 'select':
      return typeof value === 'string' && (field.options ?? []).includes(value);
    default:
      return typeof value === 'string';
  }
}

/** A plugin's own keys checked: each by its field's type, then across them by its module's parse; the value, or each issue at its key. */
function pluginSettings(entry: PluginEntry, manifest: PluginManifest, module: PluginModule | null): { value: Record<string, unknown> } | { issues: Issue[] } {
  const path = `plugins.${entry.id}`;
  const fields = manifest.fields ?? [];
  const issues: Issue[] = Object.entries(entry.options).flatMap(([key, value]): Issue[] => {
    const field = fields.find((one) => one.key === key);

    if (field === undefined) return [{ path: `${path}.${key}`, message: `${path}.${key} is not a setting of ${manifest.name}.`, scope: 'warning' }];
    if (field.type === 'secret') return [{ path: `${path}.${key}`, message: `${path}.${key} is not read from settings.json, which other computers may share. Remove it there and enter it in Settings › Plugins.`, scope: 'warning' }];

    return ofType(field, value) ? [] : [{ path: `${path}.${key}`, message: `${path}.${key} must be ${field.type === 'select' ? `one of ${(field.options ?? []).join(', ')}` : (TYPE_WORDS[field.type] ?? 'text')}.`, scope: 'warning' }];
  });

  if (issues.length > 0 || module?.parse === undefined) {
    return issues.length > 0 ? { issues } : { value: entry.options };
  }

  const parsed = parseOptions(module.parse, path, manifest.name, entry.options, 'warning');

  return 'issues' in parsed ? parsed : { value: parsed.value as Record<string, unknown> };
}

/** The manifest in `folder`, which settings name `shown`, read as data, with a warning for each key this Volant Code does not read; or why it is refused. */
export function readManifest(folder: string, shown: string): { manifest: PluginManifest; warnings: string[] } | { error: string } {
  if (!existsSync(folder)) {
    return { error: `its folder ${shown} is missing.` };
  }

  let text: string;

  try {
    text = readFileSync(join(folder, MANIFEST), 'utf8');
  } catch {
    return { error: `no ${MANIFEST} at ${shown}.` };
  }

  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch (error) {
    return { error: `${MANIFEST} is not valid JSON: ${(error as Error).message}` };
  }

  const parsed = parseManifest(value, folder);

  return 'error' in parsed ? parsed : { manifest: parsed.value, warnings: unknownManifestKeys(parsed.value) };
}

/**
 * Loads the plugins the `plugins` setting names, each from its folder: its manifest, read at each load, and its server module, imported once,
 * and again by Settings' Reload once its file changed. Node keeps each earlier import in memory. `current` is the set of the settings in force.
 */
export class PluginRegistry {
  /** Each server module imported, by its file, with the modification time it was imported at. */
  private readonly modules = new Map<string, { mtime: number; module: PluginModule }>();
  /** The included plugins' IDs and names, read once from the included folder, by name. */
  private readonly includedIds: ReadonlyArray<{ id: string; name: string }>;
  current: PluginSet;

  constructor(
    private readonly home = homedir(),
    private readonly importModule: (url: string) => Promise<unknown> = (url) => import(url),
    private readonly initial: readonly SourcePlugin[] = [],
    /** The bash that runs source commands, which the composition root finds (`findBash`); `bash` on PATH when left out. */
    private readonly bash = 'bash',
    private readonly included: IncludedPlugins = NO_INCLUDED,
  ) {
    this.current = pluginSet([], initial);
    this.includedIds = includedPlugins(included.folder);
  }

  /** Whether Volant Code includes a plugin with ID `id`, which no other plugin may then take. */
  includes(id: string): boolean {
    return this.includedIds.some((one) => one.id === id);
  }

  /** Builds a source with its registered kind, from the value its kind's parse gives, and the server's source ports; or why its keys are invalid. */
  makeSource(name: string, settings: SourceSettings, linkKinds: LinkKinds): { source: Source } | { error: string } {
    const plugin = this.current.get(settings.kind);

    if (plugin === undefined) {
      return { error: noKind(settings.kind, this.current) };
    }

    const parsed = sourceOptions(plugin, name, settings.options);

    if ('issues' in parsed) {
      return { error: parsed.issues.map((issue) => issue.message).join(' ') };
    }

    try {
      return { source: plugin.create(name, parsed.value, { bash: this.bash, findLinks: (texts) => linksIn(linkKinds, texts) }) };
    } catch (error) {
      return { error: `sources.${name}: the ${settings.kind} plugin's create failed: ${(error as Error).message}` };
    }
  }

  kindInfo(kind: string) {
    const plugin = this.current.get(kind);

    return plugin === undefined ? undefined : { label: plugin.label, ...(plugin.icon === undefined ? {} : { icon: plugin.icon }) };
  }

  /** The set `entries` names, importing each server module not imported yet, and with `rebuilt` (Settings' Reload) each one changed since. */
  resolve(entries: readonly PluginEntry[], rebuilt = false): Promise<PluginSet> {
    return this.resolveWith(entries, rebuilt ? 'rebuilt' : 'new');
  }

  /**
   * The set `entries` names, a draft's, read as data: nothing is imported, a plugin in force from the same folder keeps its module, and any
   * other plugin, new, turned on or moved, waits for the save that puts it in force.
   */
  check(entries: readonly PluginEntry[]): Promise<PluginSet> {
    return this.resolveWith(entries, 'none');
  }

  /** Resolves `entries` and puts that set in force. */
  async use(entries: readonly PluginEntry[]): Promise<PluginSet> {
    this.current = await this.resolve(entries);

    return this.current;
  }

  private async resolveWith(entries: readonly PluginEntry[], imports: 'none' | 'new' | 'rebuilt'): Promise<PluginSet> {
    const loaded: LoadedPlugin[] = [];
    const issues: Issue[] = [];
    // settings.json's plugins in its order, then the included ones by name, each with the keys settings.json holds for it.
    const ordered: Array<PluginEntry & { included?: true }> = [
      ...entries.filter((entry) => !this.includes(entry.id)),
      ...this.includedIds.map(({ id }) => ({ ...(entries.find((entry) => entry.id === id) ?? { id, options: {} }), included: true as const })),
    ];

    for (const entry of ordered) {
      const plugin = await this.load(entry, imports);

      if (plugin.manifest !== null && plugin.error === null) {
        const settings = pluginSettings(entry, plugin.manifest, plugin.module);

        if ('issues' in settings) issues.push(...settings.issues);
        loaded.push({ ...plugin, settings: 'value' in settings ? settings.value : null });
      } else {
        loaded.push(plugin);
      }
    }

    return pluginSet(loaded, this.initial, issues);
  }

  /**
   * Where plugin `entry` loads from on this computer: its development folder, or with a release pin, the source its install record chose, the
   * release's folder only once its files match the record's inventory (checked with `check`, before an import); or why it does not load.
   */
  private where(entry: PluginEntry & { included?: true }, check: boolean): { folder: string; shown: string; release?: ReleaseState } | { error: string; release?: ReleaseState } {
    if (entry.included === true) {
      return { folder: join(this.included.folder!, entry.id), shown: `the included ${entry.id}` };
    }

    const development = entry.path === undefined ? null : { folder: join(this.home, entry.path.slice(1)), shown: entry.path };

    if (entry.release === undefined) {
      return development ?? { error: 'Volant Code does not include it, and settings.json names no folder or release for it. Install it, or remove its settings.' };
    }

    const record = readInstall(this.home, entry.id);

    if (record !== null && 'error' in record) {
      return record;
    }

    const source = record?.source ?? (development === null ? 'release' : 'development');
    const changes = record !== null && source === 'release' && check ? inventoryChanges(join(installsFolder(this.home, entry.id), record.release.sha256), record.release.inventory) : null;
    const release: ReleaseState = { pin: entry.release, installed: record?.release ?? null, source, development: development !== null, changed: changes !== null };

    if (source === 'development') {
      return development === null ? { error: 'settings.json names no development folder for it; choose Use release.', release } : { ...development, release };
    }

    if (record === null) {
      return { error: `it is not installed on this computer; settings.json pins ${entry.release.tag} from ${entry.release.repository}.`, release };
    }

    const shown = shownFolder(entry.id, record.release.sha256);

    return changes !== null ? { error: `files in ${shown} changed since install: ${changes}. The plugin is off.`, release } : { folder: join(installsFolder(this.home, entry.id), record.release.sha256), shown, release };
  }

  private async load(entry: PluginEntry & { included?: true }, imports: 'none' | 'new' | 'rebuilt'): Promise<LoadedPlugin> {
    const where = this.where(entry, imports !== 'none');
    const release = where.release === undefined ? {} : { release: where.release };
    const included = entry.included === true ? { included: true as const } : {};

    if ('error' in where) {
      return { id: entry.id, folder: '', manifest: null, module: null, settings: null, error: where.error, ...release };
    }

    const { folder, shown } = where;
    const failed = (error: string, manifest: PluginManifest | null = null): LoadedPlugin => ({ id: entry.id, folder, manifest, module: null, settings: null, error, ...release, ...included });
    const read = readManifest(folder, shown);

    if ('error' in read) {
      return failed(read.error);
    }

    const { manifest } = read;
    // An included plugin runs from its own folder whatever settings.json says of a folder or release for its ID.
    const ignored = entry.included === true && (entry.path !== undefined || entry.release !== undefined) ? [`Volant Code includes ${entry.id}, so plugins.${entry.id}.path and release are not used.`] : [];
    const warnings = [...read.warnings, ...ignored];
    const base = { id: entry.id, folder, manifest, module: null, settings: null, error: null, warnings, ...release, ...included };

    if (manifest.id !== entry.id) {
      return failed(`the plugin at ${shown} has the id ${manifest.id}; name it ${manifest.id} under plugins.`, manifest);
    }

    if (entry.included === true ? !this.included.enabled(entry.id, manifest.defaultOn === true) : entry.off === true) {
      return entry.included === true ? { ...base, disabled: true } : { ...base, waits: `The ${manifest.name} plugin is off.` };
    }

    // Read only for a plugin that runs: an off one's page module is neither read nor served.
    const page = manifest.page === undefined ? undefined : pageModule(folder, manifest.page);

    if (page === null) {
      return failed(`its page module ${manifest.page} is missing.`, manifest);
    }

    const plugin: LoadedPlugin = page === undefined ? base : { ...base, page };

    if (manifest.server === undefined) {
      return plugin;
    }

    const file = resolve(folder, manifest.server);
    let mtime: number;

    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      return failed(`its server module ${manifest.server} is missing.`, manifest);
    }

    if (imports === 'none') {
      const running = this.current.plugins.find((one) => one.id === entry.id && one.folder === folder && one.module !== null);

      return running === undefined ? { ...plugin, waits: `The ${manifest.name} plugin loads when settings are saved.` } : { ...plugin, module: running.module };
    }

    const cached = this.modules.get(file);

    if (cached !== undefined && (cached.mtime === mtime || imports === 'new')) {
      return { ...plugin, module: cached.module };
    }

    const module = await this.importServer(file, mtime);

    if ('error' in module) {
      return failed(module.error, manifest);
    }

    this.modules.set(file, { mtime, module: module.value });
    return { ...plugin, module: module.value };
  }

  private async importServer(file: string, mtime: number): Promise<Result<PluginModule>> {
    try {
      // Node imports a URL once, so a new query imports the rebuilt file.
      return parseModule(((await this.importModule(`${pathToFileURL(file).href}?build=${mtime}`)) as { default?: unknown }).default);
    } catch (error) {
      // Node names the importing file, the server's own bundle, which says nothing of the plugin.
      return { error: `its server module could not be loaded: ${(error as Error).message.replace(/ imported from .*$/s, '')}` };
    }
  }
}

/** Page module `path` of the plugin in `folder`: its bytes, its real path inside the folder, and the first 16 hex of their SHA-256; null where it is missing or leaves the folder. */
function pageModule(folder: string, path: string): { bytes: Buffer; hash: string } | null {
  try {
    const file = realpathSync(resolve(folder, path));

    if (!inside(realpathSync(folder), file)) return null;

    const bytes = readFileSync(file);

    return { bytes, hash: createHash('sha256').update(bytes).digest('hex').slice(0, 16) };
  } catch {
    return null;
  }
}

/** The included plugins in `folder`, each a folder holding a manifest of its own name, sorted by name; none without a folder. */
function includedPlugins(folder: string | null): Array<{ id: string; name: string }> {
  if (folder === null) return [];

  let names: string[];

  try {
    names = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }

  return names
    .flatMap((id) => {
      const read = readManifest(join(folder, id), id);

      return 'error' in read || read.manifest.id !== id ? [] : [{ id, name: read.manifest.name }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A source's own keys as its kind's parse reads them ({@link parseOptions}). */
export function sourceOptions(plugin: SourcePlugin, name: string, options: Record<string, unknown>): { value: unknown } | { issues: Issue[] } {
  return parseOptions((value) => plugin.settings.parse(value), `sources.${name}`, `the ${plugin.kind} plugin's settings.parse`, options, 'source');
}

/**
 * Keys as a plugin's parse reads them: the value, or each issue at its settings path under `path`, with the message `<path>.<key> <text>`. A
 * plugin module is outside code, so a parse that throws, or an answer that is not a value with no issues or null with issues that each give a
 * path and a text, is an issue at `path`, naming `owner`.
 */
export function parseOptions(parse: (options: Record<string, unknown>) => unknown, path: string, owner: string, options: Record<string, unknown>, scope: Issue['scope']): { value: unknown } | { issues: Issue[] } {
  const refused = (why: string): { issues: Issue[] } => ({ issues: [{ path, message: `${path}: ${owner} ${why}`, scope }] });
  let parsed: Partial<SourceOptionsParse<unknown>> | null;

  try {
    parsed = parse(options) as Partial<SourceOptionsParse<unknown>> | null;
  } catch (error) {
    return refused(`failed: ${(error as Error).message}`);
  }

  const issues = typeof parsed === 'object' && parsed !== null && 'value' in parsed && Array.isArray(parsed.issues) ? Array.from(parsed.issues) : null;
  const valid = (issue: SourceOptionsIssue | undefined): boolean => typeof issue?.path === 'string' && typeof issue.text === 'string' && issue.text.trim() !== '';

  if (issues === null || (issues.length > 0 && parsed!.value !== null) || !issues.every(valid)) {
    return refused('must give a value and no issues, or null and issues that each give a path and a text.');
  }

  return issues.length === 0 ? { value: parsed!.value } : { issues: issues.map((issue) => ({ path: `${path}.${issue.path}`, message: `${path}.${issue.path} ${issue.text}`, scope })) };
}

/** Why a source has no plugin, with why each plugin the settings name failed to load. */
export function noKind(kind: string, plugins: PluginSet = pluginSet()): string {
  return [`Volant Code has no source kind ${kind}.`, ...plugins.errors.map((issue) => issue.message), ...plugins.waits, ...(plugins.offNote ?? [])].join(' ');
}
