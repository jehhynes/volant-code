// The plugins' page routes: their frames' files and the calls their frames relay; what `hello` says of them; and what Settings › Plugins
// lists of each.
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import type { PluginWorkItem } from '@volant/domain/contract/plugin';
import { groupOf } from '@volant/domain/list/group';
import { shownTitle } from '@volant/domain/model';
import type { PluginInfo } from '@volant/shared/routes/settingsRoutes';
import { FRAME_FILES, PLUGIN_CALL, PLUGIN_FILE } from '@volant/shared/routes/pluginRoutes';
import type { PluginSlots } from '@volant/shared/routes/pluginRoutes';
import { artifactMime } from '../files/artifactFiles.js';
import type { ArtifactFile } from '../routes/fileReplies.js';
import { handlePageArtifact, handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { Snapshot } from '../read-model/snapshot.js';
import type { PluginSet } from '../sources/plugins.js';
import { BASE_CSS, UI_JS } from './frameAssets.js';
import type { PluginHost } from './pluginHost.js';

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

  if (slash < 0 || plugin?.manifest?.ui === undefined || plugin.error !== null) {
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

    const { app, ui } = plugin.manifest;
    // The manifest was checked to hold the entry inside the ui folder; the page addresses it from there, with forward slashes.
    const entry = app === undefined || ui === undefined ? null : relative(resolve(plugin.folder, ui), resolve(plugin.folder, app.entry)).replaceAll('\\', '/');

    return [{ id: plugin.id, name: plugin.manifest.name, ...(app === undefined || entry === null ? {} : { app: { icon: app.icon, entry } }), ...(problem === null ? {} : { problem }) }];
  });
}

/** What Settings › Plugins lists of each plugin settings.json names. */
export function pluginInfos(set: PluginSet, host: Pick<PluginHost, 'error'>): PluginInfo[] {
  return set.plugins.map((plugin) => {
    const manifest = plugin.manifest;
    const kinds = (plugin.module?.sources ?? []).map((source) => `Source kind ${source.label}`);
    const routes = Object.keys(manifest?.routes ?? {});
    const issues = set.errors.filter((issue) => issue.path === `plugins.${plugin.id}`).map((issue) => issue.message.replace(`plugins.${plugin.id}: `, ''));

    return {
      id: plugin.id,
      name: manifest?.name ?? plugin.id,
      version: manifest?.version ?? '',
      adds: [...kinds, ...(manifest?.app === undefined ? [] : ['App']), ...(routes.length === 0 ? [] : [`Routes: ${routes.join(', ')}`])],
      problem: [...issues, ...[host.error(plugin.id) ?? []].flat()].join(' ') || null,
      fields: manifest?.fields ?? [],
    };
  });
}

export interface PluginRoutesDeps {
  /** The plugins in force. */
  plugins(): PluginSet;
  host: Pick<PluginHost, 'call'>;
  /** The projects the page that holds `key` shows (`PageScopes.projectsOf`). */
  projectsOf(key: string): readonly string[];
}

export function pluginRoutes({ plugins, host, projectsOf }: PluginRoutesDeps): RouteHandler[] {
  return [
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
