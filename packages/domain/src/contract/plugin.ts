// The plugin contract: a folder with `volant-plugin.json`, its manifest, and an optional server module whose default export is a
// `PluginModule`. Settings, the strip and Settings › Plugins read the manifest as data; only the server runs the module.
import type { Field } from '@volant/shared/settings/field';
import type { PluginIcon } from '@volant/shared/routes/pluginRoutes';
import type { SourceOptionsParse, SourcePlugin } from './source.js';

/** The plugin protocol this server runs, which a manifest's `protocol` must name. */
export const PLUGIN_PROTOCOL = 1;

export type { PluginIcon };

/** `volant-plugin.json`. */
export interface PluginManifest {
  /** Lowercase letters, digits and hyphens; the key under `plugins` and in every URL. */
  id: string;
  name: string;
  version: string;
  /** The plugin protocol it was written for. */
  protocol: number;
  /** The ESM module in the folder whose default export is a `PluginModule`. */
  server?: string;
  /** The folder its frames are served from; every entry is inside it. */
  ui?: string;
  /** Its own keys under `plugins.<id>`, which Settings › Plugins › <name> draws. */
  fields?: Field[];
  /** The routes its frames call, by name, each with what it reads: the calling page's projects. */
  routes?: Record<string, { scope: 'page' }>;
  /** Its app: an icon-strip button whose view is its frame, `entry` a file under `ui`. */
  app?: { icon: PluginIcon; entry: string };
  /** For a plugin included with Volant Code: on in an environment that never turned it on or off. Other plugins are on unless `off`. */
  defaultOn?: boolean;
}

/** A plugin's view of a work item, read-only, from the read model. */
export interface PluginWorkItem {
  id: number;
  title: string;
  project: string;
  /** The list group: review, blocked, progress, unstarted, snoozed or done. */
  group: string;
  ticket: { ref: string; url: string } | null;
  playbook: string | null;
  links: { label: string; url: string }[];
  session: { harness: string; state: string } | null;
  createdAt: number;
  doneAt: number | null;
}

/** One call of a route by a page. */
export interface PluginCall {
  /** The projects the calling page shows. */
  projects: readonly string[];
  /** This computer's page, not a paired device. */
  local: boolean;
  /**
   * The calling page's projects' work items, as the list holds them, done ones back to Monday two weeks ago: those of `groups` when given, and with
   * `since` only those created or done since then.
   */
  workItems: { list(query?: { groups?: string[]; since?: number }): Promise<PluginWorkItem[]> };
}

export interface PluginInstance {
  routes?: Record<string, (input: unknown, call: PluginCall) => Promise<unknown>>;
  /** Ends what `create` started: timers, sockets. Called before a re-create and at shutdown. */
  stop?(): void | Promise<void>;
}

export interface PluginPorts {
  /** Lines in the server log under the plugin's ID. */
  log: { info(text: string): void; warn(text: string): void; error(text: string): void };
}

/** The server module's default export. */
export interface PluginModule<S = Record<string, unknown>> {
  /** Checks across its keys that field types cannot express; without it the fields' types are the check. */
  parse?(options: Record<string, unknown>): SourceOptionsParse<S>;
  /** Source kinds it adds. */
  sources?: SourcePlugin[];
  /** Runs when the plugin loads and again after its keys change, after `stop` of the instance before. */
  create?(settings: S, ports: PluginPorts): PluginInstance;
}
