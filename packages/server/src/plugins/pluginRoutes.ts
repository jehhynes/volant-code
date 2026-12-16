// The plugins' page routes: their frames' files and the calls their frames relay; what `hello` says of them; what Settings › Plugins
// lists of each; Add plugin…'s look at a folder, its link, and Reload; and Install from GitHub…, Reinstall and the choice of source.
import { lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { PluginManifest, PluginModule, PluginWorkItem } from '@volant/domain/contract/plugin';
import { PLUGIN_ID } from '@volant/domain/settings/settings';
import { groupOf } from '@volant/domain/list/group';
import { shownTitle } from '@volant/domain/model';
import { PLUGIN_ENABLE, PLUGIN_INDEX, PLUGIN_INSPECT, PLUGIN_LINK, PLUGIN_RELEASE_INSPECT, PLUGIN_RELEASE_INSTALL, PLUGIN_RELOAD, PLUGIN_SOURCE, PLUGIN_UPDATES } from '@volant/shared/routes/settingsRoutes';
import type { PluginInfo, PluginRelease } from '@volant/shared/routes/settingsRoutes';
import { FRAME_FILES, PLUGIN_CALL, PLUGIN_FILE } from '@volant/shared/routes/pluginRoutes';
import type { PluginSlots } from '@volant/shared/routes/pluginRoutes';
import { artifactMime } from '../files/artifactFiles.js';
import type { ArtifactFile } from '../routes/fileReplies.js';
import { handlePageArtifact, handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { includedRefusal, readManifest } from '../sources/plugins.js';
import type { LoadedPlugin, PluginSet } from '../sources/plugins.js';
import { BASE_CSS, UI_JS } from './frameAssets.js';
import type { PluginHost } from './pluginHost.js';
import type { PluginIndex } from './pluginIndex.js';
import type { PluginReleases } from './releases.js';
import { installedScanLine, scanDetails, scanLine } from './scans.js';

/** The largest file a frame loads from a plugin's `ui` folder. */
const FRAME_FILE_MAX = 20 * 1024 * 1024;

const FRAME_ASSETS: Readonly<Record<string, { mime: string; bytes: Buffer }>> = {
  'ui.js': { mime: 'text/javascript; charset=utf-8', bytes: Buffer.from(UI_JS) },
  'base.css': { mime: 'text/css; charset=utf-8', bytes: Buffer.from(BASE_CSS) },
};

/**
 * A frame's file by its name `<plugin ID>/<file>`: `_volant/ui.js` and `_volant/base.css`, or a file whose real path is inside the plugin's
 * real `ui` folder; null for any other name, or a plugin that does not load. Every file goes out under the plugin CSP.
 */
export function pluginFile(set: PluginSet, name: string): ArtifactFile | null {
  const slash = name.indexOf('/');
  const plugin = set.plugins.find((one) => one.id === name.slice(0, slash));
  const file = name.slice(slash + 1);

  if (slash < 0 || plugin?.manifest?.ui === undefined || plugin.error !== null || plugin.waits !== undefined || plugin.disabled === true) {
    return null;
  }

  if (file.startsWith(FRAME_FILES)) {
    const asset = Object.hasOwn(FRAME_ASSETS, file.slice(FRAME_FILES.length)) ? FRAME_ASSETS[file.slice(FRAME_FILES.length)]! : null;

    return asset === null ? null : { path: name, mime: asset.mime, sandboxed: true, bytes: asset.bytes };
  }

  try {
    const ui = realpathSync(resolve(plugin.folder, plugin.manifest.ui));
    const real = realpathSync(resolve(ui, file));
    const within = relative(ui, real);

    if (within === '' || within.startsWith('..') || isAbsolute(within)) {
      return null;
    }

    const bytes = readFileSync(real);

    return bytes.length > FRAME_FILE_MAX ? null : { path: real, mime: artifactMime(real).mime, sandboxed: true, bytes };
  } catch {
    return null;
  }
}

/** What each environment's `hello` says of its plugins: each one's ID and name, its app's icon, and its problem. */
export function pluginSlots(set: PluginSet, host: Pick<PluginHost, 'error'>): PluginSlots[] {
  return set.plugins.flatMap((plugin) => {
    if (plugin.manifest === null) {
      return [];
    }

    const problem = plugin.error ?? host.error(plugin.id);

    // An off plugin shows no app.
    const { app, ui } = plugin.waits === undefined && plugin.disabled !== true ? plugin.manifest : { app: undefined, ui: undefined };
    // The manifest was checked to hold the entry inside the ui folder; the page addresses it from there, with forward slashes.
    const entry = app === undefined || ui === undefined ? null : relative(resolve(plugin.folder, ui), resolve(plugin.folder, app.entry)).replaceAll('\\', '/');

    return [{ id: plugin.id, name: plugin.manifest.name, ...(app === undefined || entry === null ? {} : { app: { icon: app.icon, entry } }), ...(problem === null ? {} : { problem }) }];
  });
}

/** Why plugin `id` does not run once settings are in force: it failed to load, waits, its keys do not check, or its `create` failed; or null. */
export function pluginFailure(set: PluginSet, host: Pick<PluginHost, 'error'>, id: string): string | null {
  const plugin = set.plugins.find((one) => one.id === id);

  if (plugin === undefined) return 'settings.json does not name it.';
  if (plugin.error !== null) return plugin.error;
  if (plugin.waits !== undefined) return plugin.waits;
  if (plugin.disabled === true) return `The ${plugin.manifest?.name ?? id} plugin is off in this environment.`;
  if (plugin.settings === null) return set.errors.filter((issue) => issue.path === `plugins.${id}` || issue.path.startsWith(`plugins.${id}.`)).map((issue) => issue.message).join(' ');

  return host.error(id);
}

/** What a plugin adds, in words: its module's source kinds, or its server module while that is not imported, its app and its routes. */
function addsOf(manifest: PluginManifest | null, module: PluginModule | null): string[] {
  const kinds = module !== null ? (module.sources ?? []).map((source) => `Source kind ${source.label}`) : manifest?.server === undefined ? [] : [`Server module ${manifest.server}`];
  const routes = Object.keys(manifest?.routes ?? {});

  return [...kinds, ...(manifest?.app === undefined ? [] : ['App']), ...(routes.length === 0 ? [] : [`Routes: ${routes.join(', ')}`])];
}

/** What Settings › Plugins shows of a pinned plugin's release: the one installed here, else the pin. */
function releaseInfo({ pin, installed, source, development, changed }: NonNullable<LoadedPlugin['release']>, id: string): PluginRelease {
  const { repository, tag, commit, sha256, repoId } = installed ?? pin;

  return {
    repository,
    tag,
    commit,
    sha256,
    installed: installed !== null,
    source,
    development,
    changed,
    pinTag: pin.tag,
    current: installed === null || (installed.sha256 === pin.sha256 && installed.commit === pin.commit),
    repoId,
    listed: installed?.listed === true,
    scan: installed === null ? null : installedScanLine({ id, source, release: installed }),
  };
}

/** A plugin as Settings › Plugins would list it from its manifest read as data, nothing imported, with `warnings` as its problem. */
const manifestInfo = (manifest: PluginManifest, warnings: readonly string[]): PluginInfo => ({
  id: manifest.id,
  name: manifest.name,
  version: manifest.version,
  off: false,
  adds: addsOf(manifest, null),
  problem: warnings.map(sentence).join(' ') || null,
  fields: manifest.fields ?? [],
});

/** What Settings › Plugins lists of each plugin settings.json names. */
export function pluginInfos(set: PluginSet, host: Pick<PluginHost, 'error'>): PluginInfo[] {
  return set.plugins.map((plugin) => {
    const manifest = plugin.manifest;
    const issues = set.errors.filter((issue) => issue.path === `plugins.${plugin.id}`).map((issue) => issue.message.replace(`plugins.${plugin.id}: `, ''));

    return {
      ...(plugin.release === undefined ? {} : { release: releaseInfo(plugin.release, plugin.id) }),
      ...(plugin.included === true ? { included: true } : {}),
      id: plugin.id,
      name: manifest?.name ?? plugin.id,
      version: manifest?.version ?? '',
      off: plugin.waits !== undefined || plugin.disabled === true,
      adds: addsOf(manifest, plugin.module),
      problem: [...issues, ...[host.error(plugin.id) ?? []].flat()].join(' ') || null,
      fields: manifest?.fields ?? [],
    };
  });
}

/** `typed`, a folder Add plugin… names, as a full path: the home folder in place of a leading `~`; null for a relative path. */
function folderOf(home: string, typed: string): string | null {
  const folder = /^~([\\/]|$)/.test(typed) ? join(home, typed.slice(1)) : typed;

  return isAbsolute(folder) ? resolve(folder) : null;
}

/** Whether a file system entry is at `path`, a link that leads nowhere included. */
const taken = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** Whether `path` leads to `folder`, through any links. */
const leadsTo = (path: string, folder: string): boolean => {
  try {
    return realpathSync(path) === realpathSync(folder);
  } catch {
    return false;
  }
};

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Add plugin…'s look at the folder `typed`, its manifest read as data and nothing imported: the plugin as Settings › Plugins lists it, the
 * `~` path settings.json names it by, and whether Add makes `~/volant-plugins/<id>` lead to a folder outside the home folder; or why not.
 */
export function inspectFolder(home: string, typed: string, includes: (id: string) => boolean = () => false): { plugin: PluginInfo; path: string; link: boolean } | { error: string } {
  const folder = folderOf(home, typed.trim());

  if (folder === null) {
    return { error: "Type the plugin folder's full path, or one that starts with ~." };
  }

  const read = readManifest(folder, typed.trim());

  if ('error' in read) {
    return { error: sentence(read.error) };
  }

  const { manifest, warnings } = read;

  if (includes(manifest.id)) {
    return { error: includedRefusal(manifest.id) };
  }

  const within = relative(home, folder);
  const link = within === '' || within.startsWith('..') || isAbsolute(within);
  const linked = join(home, 'volant-plugins', manifest.id);

  if (link && taken(linked) && !leadsTo(linked, folder)) {
    return { error: `~/volant-plugins/${manifest.id} is another folder. Move or rename it, or add the plugin from there.` };
  }

  return {
    plugin: manifestInfo(manifest, warnings),
    path: link ? `~/volant-plugins/${manifest.id}` : `~/${within.replaceAll('\\', '/')}`,
    link,
  };
}

/** Makes `~/volant-plugins/<id>` a junction (a symbolic link outside Windows) to `typed`'s folder, or keeps one that leads there; its `~` path, or why not. */
export function linkFolder(home: string, typed: string, id: string, includes: (id: string) => boolean = () => false): { path: string } | { error: string } {
  const folder = folderOf(home, typed.trim());
  const linked = join(home, 'volant-plugins', id);

  if (folder === null || !PLUGIN_ID.test(id)) {
    return { error: 'Name the plugin folder by its full path, and the plugin by its ID.' };
  }

  if (includes(id)) {
    return { error: includedRefusal(id) };
  }

  if (taken(linked)) {
    return leadsTo(linked, folder) ? { path: `~/volant-plugins/${id}` } : { error: `~/volant-plugins/${id} is another folder. Move or rename it, or add the plugin from there.` };
  }

  try {
    mkdirSync(dirname(linked), { recursive: true });
    symlinkSync(folder, linked, 'junction');
  } catch (error) {
    return { error: `~/volant-plugins/${id} was not made: ${(error as Error).message}` };
  }

  return { path: `~/volant-plugins/${id}` };
}

export interface PluginRoutesDeps {
  /** The plugins in force. */
  plugins(): PluginSet;
  host: Pick<PluginHost, 'call' | 'error'>;
  /** The projects the page that holds `key` shows (`PageScopes.projectsOf`). */
  projectsOf(key: string): readonly string[];
  /** The home folder, which a plugin's `~` path starts at. */
  home: string;
  /** Puts settings.json in force now, each changed server module imported anew, and answers once the plugins run, with why the file was refused, or null. */
  reload(): Promise<string | null>;
  /** Puts settings.json in force now as a save does, without importing changed modules; answers as `reload`. */
  activate(): Promise<string | null>;
  releases: Pick<PluginReleases, 'inspect' | 'install' | 'use' | 'updates'>;
  index: Pick<PluginIndex, 'read'>;
  /** The machine names of the paired environments, which "Also update my other environments" installs on. */
  environments(): string[];
  /** Whether Volant Code includes a plugin of ID `id` (`PluginRegistry.includes`). */
  includes(id: string): boolean;
  /** Whether included plugin `id` is on in this environment, and turning it on or off (the store's per-environment choice). */
  enabled: { get(id: string): boolean | null; set(id: string, on: boolean | null): void };
}

export function pluginRoutes({ plugins, host, projectsOf, home, reload, activate, releases, index, environments, includes, enabled }: PluginRoutesDeps): RouteHandler[] {
  return [
    handleRoute(PLUGIN_ENABLE, async ({ id, on }) => {
      if (!includes(id)) return { status: 409, body: { error: `Volant Code includes no plugin ${id}.` } };

      // The choice is written, then the settings are put in force again; where they are refused the choice before is written back, so the
      // stored choice and what runs never differ.
      const before = enabled.get(id);

      enabled.set(id, on);
      const refused = await activate();

      if (refused !== null) enabled.set(id, before);
      return { status: 200, body: { plugins: pluginInfos(plugins(), host), problem: refused === null ? null : `settings.json did not take effect: ${refused}` } };
    }),
    handleRoute(PLUGIN_RELEASE_INSPECT, async ({ repository, tag }) => {
      const staged = await releases.inspect(repository, tag);

      if ('error' in staged) return { status: 409, body: { error: staged.error } };

      const { token, manifest, warnings, owner, description, pin, installed, changed, listed, scan, reports } = staged.value;
      const plugin = manifestInfo(manifest, warnings);
      const shown = scan === null ? null : { line: scanLine(scan), details: scanDetails(scan), runUrl: scan.runUrl };

      return {
        status: 200,
        body: { token, plugin, protocol: manifest.protocol, owner, description, repository: pin.repository, tag: pin.tag, commit: pin.commit, sha256: pin.sha256, installed, changed, environments: environments(), listed, scan: shown, reports },
      };
    }),
    handleRoute(PLUGIN_INDEX, async () => {
      const read = await index.read();

      if ('error' in read) return { status: 409, body: { error: read.error } };

      const { entries, status, reports } = read.value;
      const listed = entries.map((entry) => ({
        ...entry,
        available: status === null ? null : (status[entry.id]?.available ?? null),
        reports: reports === null ? null : (reports[entry.id] ?? null),
      }));

      return { status: 200, body: { plugins: listed } };
    }),
    handleRoute(PLUGIN_RELEASE_INSTALL, async ({ token, pinOnly, everywhere }) => {
      const installed = await releases.install(token, { pinOnly: pinOnly === true, everywhere: everywhere === true });

      return 'refused' in installed ? { status: 409, body: { error: installed.refused } } : { status: 200, body: installed };
    }),
    handleRoute(PLUGIN_UPDATES, async ({ id }) => {
      // Each pinned plugin checked by the release installed here, else its pin.
      const pinned = plugins().plugins.flatMap((one) => (one.release === undefined ? [] : [{ id: one.id, release: one.release.installed ?? one.release.pin }]));

      return { status: 200, body: { updates: await releases.updates(pinned, id) } };
    }),
    handleRoute(PLUGIN_SOURCE, async ({ id, source }) => {
      const problem = await releases.use(id, source);

      return { status: 200, body: { plugins: pluginInfos(plugins(), host), problem } };
    }),
    handleRoute(PLUGIN_INSPECT, async ({ folder }) => {
      const found = inspectFolder(home, folder, includes);

      return 'error' in found ? { status: 409, body: { error: found.error } } : { status: 200, body: found };
    }),
    handleRoute(PLUGIN_LINK, async ({ folder, id }) => {
      const linked = linkFolder(home, folder, id, includes);

      return 'error' in linked ? { status: 409, body: { error: linked.error } } : { status: 200, body: linked };
    }),
    handleRoute(PLUGIN_RELOAD, async () => {
      const refused = await reload();

      return { status: 200, body: { plugins: pluginInfos(plugins(), host), problem: refused === null ? null : `settings.json did not take effect: ${refused}` } };
    }),
    handlePageArtifact(PLUGIN_FILE, (name) => pluginFile(plugins(), name)),
    handleRoute(PLUGIN_CALL, async ({ plugin, route, input }, { key, remote }) => {
      const answer = await host.call(plugin, route, input, { projects: projectsOf(key), local: !remote });

      return 'value' in answer ? { status: 200, body: { value: answer.value } } : { status: 409, body: { error: answer.error } };
    }),
  ];
}

/** The work items of `projects` as plugins read them, from the read model's snapshot. */
export function pluginWorkItems(snapshot: Pick<Snapshot, 'workItems'>, projects: readonly string[]): PluginWorkItem[] {
  return snapshot.workItems
    .filter((item) => projects.includes(item.ticket.project))
    .map((item) => {
      const session = item.sessions.at(-1);
      const adhoc = item.ticket.url === '';

      return {
        id: item.id,
        title: shownTitle(item, item.ticket),
        project: item.ticket.project,
        group: item.ticket.snoozed ? 'snoozed' : groupOf(item),
        ticket: adhoc ? null : { ref: item.ticket.ref, url: item.ticket.url },
        playbook: item.playbook,
        links: item.links.filter((link) => /^https?:/.test(link.target)).map((link) => ({ label: link.label, url: link.target })),
        session: session === undefined ? null : { harness: session.harness, state: session.state },
        createdAt: item.createdAt,
        doneAt: item.doneAt,
      };
    });
}
