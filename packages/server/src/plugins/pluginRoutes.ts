// The plugins' page routes: the calls their page modules make; their page modules' files; what `hello` says of them; what Settings › Plugins
// lists of each; Add plugin folder…'s look at a folder, its link, and Reload; and Install from GitHub…, Reinstall and the choice of source.
import { t } from '@volant/shared/language/serverTexts';
import { lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { PluginManifest, PluginModule, PluginWorkItem } from '@volant/domain/contract/plugin';
import { PLUGIN_ID, REPOSITORY_NAME } from '@volant/domain/settings/settings';
import { groupOf } from '@volant/domain/list/group';
import { shownTitle } from '@volant/domain/model';
import { PLUGIN_ENABLE, PLUGIN_INDEX, PLUGIN_REPOSITORIES, PLUGIN_REPOSITORY_ADD, PLUGIN_REPOSITORY_REMOVE, PLUGIN_INSPECT, PLUGIN_LINK, PLUGIN_RELEASE_INSPECT, PLUGIN_RELEASE_INSTALL, PLUGIN_RELOAD, PLUGIN_SECRET, PLUGIN_SOURCE, PLUGIN_UPDATES } from '@volant/shared/routes/settingsRoutes';
import type { PluginInfo, PluginRelease } from '@volant/shared/routes/settingsRoutes';
import { PLUGIN_CALL } from '@volant/shared/routes/pluginRoutes';
import type { PluginSlots } from '@volant/shared/routes/pluginRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { includedRefusal, readManifest, secretKeys } from '../sources/plugins.js';
import type { LoadedPlugin, PluginSet } from '../sources/plugins.js';
import type { PluginHost } from './pluginHost.js';
import type { PluginIndex } from './pluginIndex.js';
import type { PluginSecrets } from './pluginSecrets.js';
import type { PluginReleases } from './releases.js';
import { installedScanLine, scanDetails, scanLine, scanStanding } from './scans.js';

/**
 * The page module the page imports for plugin `id` (`plugin/<id>.mjs` under `/page/`): the bytes of the file its manifest names as the registry
 * read them inside its folder, which its hash names; null for a plugin that does not run here, whose `create` failed, or that has none.
 */
export function pluginPageFile(set: PluginSet, host: Pick<PluginHost, 'error'>, id: string): { mime: string; body: Buffer } | null {
  const plugin = set.plugins.find((one) => one.id === id);

  if (plugin?.page === undefined || plugin.error !== null || plugin.waits !== undefined || plugin.disabled === true || plugin.settings === null || host.error(id) !== null) {
    return null;
  }

  return { mime: 'text/javascript; charset=utf-8', body: plugin.page.bytes };
}

/** What each environment's `hello` says of its plugins: each one's ID and name, its problem, and for a plugin with a page module what the page imports. */
export function pluginSlots(set: PluginSet, host: Pick<PluginHost, 'error'>): PluginSlots[] {
  return set.plugins.flatMap((plugin) => {
    if (plugin.manifest === null) {
      return [];
    }

    const off = plugin.waits !== undefined || plugin.disabled === true;
    // Keys that do not check leave it without an instance, so its page module neither loads nor is served.
    const keys = plugin.error === null && plugin.settings === null && !off ? set.errors.filter((issue) => issue.path === `plugins.${plugin.id}` || issue.path.startsWith(`plugins.${plugin.id}.`)).map((issue) => issue.message).join(' ') || t('plugins.settings.invalid.error') : null;
    const problem = plugin.error ?? keys ?? host.error(plugin.id);
    // An off plugin names no page module; the page shows it off where it would draw.
    const native = plugin.page === undefined && !off ? {} : { native: { hash: off || plugin.page === undefined ? null : plugin.page.hash, ...(off ? { off: true as const } : {}), ...(plugin.manifest.app === undefined ? {} : { app: { icon: plugin.manifest.app.icon } }) } };

    return [{ id: plugin.id, name: plugin.manifest.name, ...native, ...(problem === null ? {} : { problem }) }];
  });
}

/** Why plugin `id` does not run once settings are in force: it failed to load, waits, its keys do not check, or its `create` failed; or null. */
export function pluginFailure(set: PluginSet, host: Pick<PluginHost, 'error'>, id: string): string | null {
  const plugin = set.plugins.find((one) => one.id === id);

  if (plugin === undefined) return t('plugins.notNamed.error');
  if (plugin.error !== null) return plugin.error;
  if (plugin.waits !== undefined) return plugin.waits;
  if (plugin.disabled === true) return t('plugins.offHere.error', { plugin: plugin.manifest?.name ?? id });
  if (plugin.settings === null) return set.errors.filter((issue) => issue.path === `plugins.${id}` || issue.path.startsWith(`plugins.${id}.`)).map((issue) => issue.message).join(' ');

  return host.error(id);
}

/** What a plugin adds, in words: its module's source kinds, or its server module while that is not imported, its page module, its app and dictation. */
function addsOf(manifest: PluginManifest | null, module: PluginModule | null): string[] {
  const kinds = module !== null ? (module.sources ?? []).map((source) => t('plugins.adds.source.label', { source: source.label })) : manifest?.server === undefined ? [] : [t('plugins.adds.server.label', { file: manifest.server })];

  return [...kinds, ...(manifest?.page === undefined ? [] : [t('plugins.adds.page.label', { file: manifest.page })]), ...(manifest?.app === undefined ? [] : [t('plugins.adds.app.label')]), ...(manifest?.dictation === true ? [t('plugins.adds.dictation.label')] : [])];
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
    scanWithdrawn: installed !== null && scanStanding({ id, source, release: installed }) === 'withdrawn',
    owner: installed?.shown?.owner ?? null,
    publishedAt: installed?.shown?.publishedAt ?? null,
    license: installed?.shown?.license ?? null,
    description: installed?.shown?.description ?? null,
  };
}

/** A manifest's description, guide and icon (its own, else its app's), which a plugin's card shows, and whether it dictates. */
const cardOf = (manifest: PluginManifest | null): Pick<PluginInfo, 'description' | 'guide' | 'icon' | 'dictation'> => {
  const icon = manifest?.icon ?? manifest?.app?.icon;

  return { ...(manifest?.description === undefined ? {} : { description: manifest.description }), ...(manifest?.guide === undefined ? {} : { guide: manifest.guide }), ...(icon === undefined ? {} : { icon }), ...(manifest?.dictation === true ? { dictation: true } : {}) };
};

/** A plugin as Settings › Plugins would list it from its manifest read as data, nothing imported, with `warnings` as its problem. */
const manifestInfo = (manifest: PluginManifest, warnings: readonly string[]): PluginInfo => ({
  id: manifest.id,
  name: manifest.name,
  version: manifest.version,
  off: false,
  adds: addsOf(manifest, null),
  problem: warnings.map(sentence).join(' ') || null,
  fields: manifest.fields ?? [],
  ...cardOf(manifest),
});

/** What Settings › Plugins lists of each plugin settings.json names. */
export function pluginInfos(set: PluginSet, host: Pick<PluginHost, 'error'>, secrets: Pick<PluginSecrets, 'get'>): PluginInfo[] {
  return set.plugins.map((plugin) => {
    const manifest = plugin.manifest;
    const asked = secretKeys(manifest);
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
      ...(asked.length === 0 ? {} : { secrets: asked.filter((key) => secrets.get(plugin.id, key) !== null) }),
      ...cardOf(manifest),
    };
  });
}

/** `typed`, a folder Add plugin folder… names, as a full path: the home folder in place of a leading `~`; null for a relative path. */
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
 * Add plugin folder…'s look at the folder `typed`, its manifest read as data and nothing imported: the plugin as Settings › Plugins lists it, the
 * `~` path settings.json names it by, and whether Add makes `~/volant-plugins/<id>` lead to a folder outside the home folder; or why not.
 */
export function inspectFolder(home: string, typed: string, includes: (id: string) => boolean = () => false): { plugin: PluginInfo; path: string; link: boolean } | { error: string } {
  const folder = folderOf(home, typed.trim());

  if (folder === null) {
    return { error: t('plugins.folder.typePath.error') };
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
    return { error: t('plugins.folder.taken.error', { plugin: manifest.id }) };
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
    return { error: t('plugins.folder.nameBoth.error') };
  }

  if (includes(id)) {
    return { error: includedRefusal(id) };
  }

  if (taken(linked)) {
    return leadsTo(linked, folder) ? { path: `~/volant-plugins/${id}` } : { error: t('plugins.folder.taken.error', { plugin: id }) };
  }

  try {
    mkdirSync(dirname(linked), { recursive: true });
    symlinkSync(folder, linked, 'junction');
  } catch (error) {
    return { error: t('plugins.folder.linkFailed.error', { plugin: id, why: (error as Error).message }) };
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
  releases: Pick<PluginReleases, 'inspect' | 'install' | 'use' | 'updates' | 'added'>;
  index: Pick<PluginIndex, 'read'>;
  /** The machine names of the paired environments, which "Also update my other environments" installs on. */
  environments(): string[];
  /** Whether Volant Code includes a plugin of ID `id` (`PluginRegistry.includes`). */
  includes(id: string): boolean;
  /** Whether included plugin `id` is on in this environment, and turning it on or off (the store's per-environment choice). */
  enabled: { get(id: string): boolean | null; set(id: string, on: boolean | null): void };
  secrets: PluginSecrets;
  /** settings.json's `pluginRepositories` as the file holds them, and changing them from the list the file holds as it is written. */
  repositories: { get(): readonly string[]; set(change: (names: string[]) => string[] | string): Promise<string | null> };
}

export function pluginRoutes({ plugins, host, projectsOf, home, reload, activate, releases, index, environments, includes, enabled, secrets, repositories }: PluginRoutesDeps): RouteHandler[] {
  const added = async (names: readonly string[]) => ({ plugins: await Promise.all(names.map((name) => releases.added(name))) });

  return [
    handleRoute(PLUGIN_REPOSITORIES, async () => ({ status: 200, body: await added(repositories.get()) })),
    handleRoute(PLUGIN_REPOSITORY_ADD, async ({ repository }) => {
      const name = repository.trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$|\/$/g, '');

      if (!REPOSITORY_NAME.test(name)) return { status: 409, body: { error: t('plugins.repository.type.error') } };

      const has = (names: readonly string[]): boolean => names.some((one) => one.toLowerCase() === name.toLowerCase());
      const already = t('plugins.repository.listed.error', { repository: name });
      const listing = await index.read();

      if (has(repositories.get())) return { status: 409, body: { error: already } };
      // A plugin the index lists is installed from its card, as listed, with its scan.
      if ('value' in listing && listing.value.entries.some((entry) => entry.repository.toLowerCase() === `https://github.com/${name}`.toLowerCase())) {
        return { status: 409, body: { error: t('plugins.repository.inIndex.error', { repository: name }) } };
      }

      const read = await releases.added(name);

      if (read.available !== true) return { status: 409, body: { error: read.available } };

      let next: string[] = [];
      // Added to the list the file holds as it is written, so a change made meanwhile stays.
      const failed = await repositories.set((names) => (has(names) ? already : (next = [...names, name])));

      return failed === null ? { status: 200, body: await added(next) } : { status: 409, body: { error: failed } };
    }),
    handleRoute(PLUGIN_REPOSITORY_REMOVE, async ({ repository }) => {
      let next: string[] = [];
      const failed = await repositories.set((names) => (next = names.filter((one) => one.toLowerCase() !== repository.toLowerCase())));

      return failed === null ? { status: 200, body: await added(next) } : { status: 409, body: { error: failed } };
    }),
    handleRoute(PLUGIN_SECRET, async ({ id, key, value }) => {
      const plugin = plugins().plugins.find((one) => one.id === id);

      if (!secretKeys(plugin?.manifest ?? null).includes(key)) return { status: 409, body: { error: t('plugins.noSecret.error', { plugin: id, key }) } };

      secrets.set(id, key, value);
      return { status: 200, body: { plugins: pluginInfos(plugins(), host, secrets) } };
    }),
    handleRoute(PLUGIN_ENABLE, async ({ id, on }) => {
      if (!includes(id)) return { status: 409, body: { error: t('plugins.noIncluded.error', { plugin: id }) } };

      // The choice is written, then the settings are put in force again; where they are refused the choice before is written back, so the
      // stored choice and what runs never differ.
      const before = enabled.get(id);

      enabled.set(id, on);
      const refused = await activate();

      if (refused !== null) enabled.set(id, before);
      return { status: 200, body: { plugins: pluginInfos(plugins(), host, secrets), problem: refused === null ? null : t('settings.notInForce.error', { why: refused }) } };
    }),
    handleRoute(PLUGIN_RELEASE_INSPECT, async ({ repository, tag }) => {
      const staged = await releases.inspect(repository, tag);

      if ('error' in staged) return { status: 409, body: { error: staged.error } };

      const { token, manifest, warnings, owner, description, pin, installed, changed, listed, scan, reports } = staged.value;
      const plugin = manifestInfo(manifest, warnings);
      const shown = scan === null ? null : { line: scanLine(scan), details: scanDetails(scan), runUrl: scan.runUrl };

      return {
        status: 200,
        body: { token, plugin, owner, description, publishedAt: staged.value.publishedAt, license: staged.value.license, repository: pin.repository, tag: pin.tag, commit: pin.commit, sha256: pin.sha256, installed, changed, environments: environments(), listed, scan: shown, reports },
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
        owner: status?.[entry.id]?.owner ?? null,
        license: status?.[entry.id]?.license ?? null,
        latest: status?.[entry.id]?.latest ?? null,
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

      return { status: 200, body: { plugins: pluginInfos(plugins(), host, secrets), problem } };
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

      return { status: 200, body: { plugins: pluginInfos(plugins(), host, secrets), problem: refused === null ? null : t('settings.notInForce.error', { why: refused }) } };
    }),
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
