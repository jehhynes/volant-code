// The plugin contract: a folder with `volant-plugin.json`, its manifest, an optional server module whose default export is a `PluginModule`,
// and an optional page module the page imports and renders with its own Preact (packages/web/src/plugins/pluginPages.tsx). Settings, the
// strip and Settings › Plugins read the manifest as data; only the server runs the server module. Nothing here is a compatibility promise:
// a plugin rebuilds against the Volant Code it runs in.
import type { Field } from '@volant/shared/settings/field';
import type { PluginIcon } from '@volant/shared/routes/pluginRoutes';
import type { SourceOptionsParse, SourcePlugin } from './source.js';

export type { PluginIcon };

/** `volant-plugin.json`. */
export interface PluginManifest {
  /** Lowercase letters, digits and hyphens; the key under `plugins` and in every URL. */
  id: string;
  name: string;
  version: string;
  /** What it does, in a sentence, which its card in Settings › Plugins shows. */
  description?: string;
  /** The https address of its setup guide, which its card links. */
  guide?: string;
  /** Its icon in Settings › Plugins (falls back to `app.icon`, then a plug). */
  icon?: PluginIcon;
  /** The ESM module in the folder whose default export is a `PluginModule`. */
  server?: string;
  /** The bundled ESM file in the folder the page imports, whose default export starts its contributions (an app, a gauge). */
  page?: string;
  /** Its own keys under `plugins.<id>`, which Settings › Plugins › <name> draws. */
  fields?: Field[];
  /** Its app: an icon-strip button whose view its page module's `App` draws. */
  app?: { icon: PluginIcon };
  /** Its page module gives the page's mics a dictation provider, which Settings › Display lists. */
  dictation?: boolean;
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
  /**
   * The pages with a stream open on this server: `opened` and `closed` as each opens and the last of a page key closes, `pages` those open now,
   * and `send`, which sends `data` to one page as the plugin's page event, for its page module's `host.on`. Handlers go when the instance stops.
   */
  pages: {
    opened(handler: (key: string, send: (data: unknown) => void) => void): void;
    closed(handler: (key: string) => void): void;
    pages(): readonly string[];
    send(key: string, data: unknown): void;
  };
  /** Volant Code's own memory, which only the server knows: the terminal host's (null before it was read) and its live sessions'. */
  usage: { holder(): number | null; sessions(): { bytes: number; count: number } };
  /** The value the operator gave the manifest's `secret` field `key` in this environment, read at each use since it may change; null for none. */
  secret(key: string): string | null;
  /**
   * The same plugin on the paired environments: `send` sends each of them `data`, JSON of at most 15,000 characters, once this server is up, and answers why
   * each did not take it, or null; nothing is queued or sent again. `received` hears what they send, each from the machine named.
   */
  environments: {
    send(data: unknown): Promise<Array<{ machine: string; error: string | null }>>;
    received(handler: (machine: string, data: unknown) => void): void;
  };
  /** Shows `text` in the bell under the plugin's name, in place of its notice before; null, and the instance's stop, takes it away. */
  notice(text: string | null): void;
  /** Runs `work` as one of the server's operations, named by `label` where a restart or stop waits for it; rejects without running it once the server restarts. */
  run<T>(label: string, work: () => Promise<T>): Promise<T>;
  /**
   * This server: the folder whose `.volant` it is installed in, where a build from source comes from (null for one from npm), its build and that of
   * the installed server.js, which it restarts onto once quiet (null while none is installed).
   */
  server: { home: string; source: BuildSource | null; build: string; installedBuild(): string | null };
}

/** The main checkout a build from source was made in, or whose worktree it was, and its commit: null for one with uncommitted changes. */
export interface BuildSource {
  checkout: string;
  commit: string | null;
  /** When `commit` was committed, in milliseconds; means nothing without one. */
  committedAt?: number;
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
