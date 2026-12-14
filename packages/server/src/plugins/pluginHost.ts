// The plugins' server code running in this process: each loaded plugin's instance, made by its module's `create` with its checked keys,
// made again after its keys or module change and stopped at shutdown; and a page's call of a route it declares.
import type { LogLevel } from '@volant/domain/contract/log';
import type { PluginCall, PluginInstance, PluginWorkItem } from '@volant/domain/contract/plugin';
import { PLUGIN_ANSWER_MAX } from '@volant/shared/routes/pluginRoutes';
import type { LoadedPlugin, PluginSet } from '../sources/plugins.js';

/** How long a route's handler may take before the call fails, inside the page's own deadline. */
export const PLUGIN_CALL_MS = 15_000;

export interface PluginHostDeps {
  log(line: string, level?: LogLevel): void;
  /** The work items of `projects`, as plugins read them. */
  workItems(projects: readonly string[]): PluginWorkItem[];
}

interface Running {
  readonly plugin: LoadedPlugin;
  /** The keys it was made with, as JSON, so a change makes it again. */
  readonly keys: string;
  readonly instance: PluginInstance | null;
  /** Why `create` failed, or null. */
  readonly error: string | null;
}

/** What a call of a plugin's route gives: its value, or why it failed, which the frame shows. */
export type CallAnswer = { value: unknown } | { error: string };

export class PluginHost {
  readonly #running = new Map<string, Running>();
  /** Each `sync` waits for the one before, so a plugin is never made twice at once. */
  #queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: PluginHostDeps) {}

  /** Makes the plugins of `set`, stopping each it no longer names or whose module or keys changed; settles once they are made. */
  sync(set: PluginSet): Promise<void> {
    this.#queue = this.#queue.then(() => this.#sync(set));
    return this.#queue;
  }

  /** Stops every plugin, as the server stops. */
  stop(): Promise<void> {
    this.#queue = this.#queue.then(async () => {
      for (const id of [...this.#running.keys()]) await this.#stop(id);
    });
    return this.#queue;
  }

  /** Why the plugin's `create` failed, or null. */
  error(id: string): string | null {
    return this.#running.get(id)?.error ?? null;
  }

  /**
   * Runs route `route` of plugin `id` for a page that shows `projects`: refused unless the plugin runs, its manifest declares the route and its
   * instance has a handler for it; its answer, or why it failed, timed out or was too large, each with one log line.
   */
  async call(id: string, route: string, input: unknown, page: { projects: readonly string[]; local: boolean }): Promise<CallAnswer> {
    const running = this.#running.get(id);
    const routes = running?.plugin.manifest?.routes ?? {};
    const handler = running?.instance?.routes !== undefined && Object.hasOwn(running.instance.routes, route) ? running.instance.routes[route] : undefined;

    if (running === undefined || running.instance === null) {
      return { error: `The plugin ${id} is not running here.` };
    }

    if (!Object.hasOwn(routes, route) || typeof handler !== 'function') {
      return { error: `The plugin ${id} has no route ${route}.` };
    }

    const call: PluginCall = {
      projects: page.projects,
      local: page.local,
      workItems: {
        list: async (query = {}) => {
          const groups = Array.isArray(query.groups) ? new Set(query.groups) : null;
          const since = typeof query.since === 'number' ? query.since : null;

          return this.deps.workItems(page.projects).filter((item) => (groups === null || groups.has(item.group)) && (since === null || (item.doneAt ?? item.createdAt) >= since));
        },
      },
    };
    const failed = (why: string): CallAnswer => {
      this.deps.log(`plugins: ${id}: route ${route}: ${why}`, 'warn');
      return { error: why };
    };
    let timer: NodeJS.Timeout | undefined;

    try {
      const value = await Promise.race([
        Promise.resolve().then(() => handler(input, call)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`gave no answer in ${PLUGIN_CALL_MS / 1000} s.`)), PLUGIN_CALL_MS);
        }),
      ]);
      const text = JSON.stringify(value ?? null);

      return text.length > PLUGIN_ANSWER_MAX ? failed(`its answer is larger than ${PLUGIN_ANSWER_MAX} characters.`) : { value: JSON.parse(text) as unknown };
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }

  async #sync(set: PluginSet): Promise<void> {
    // Each plugin's instance, made again only where its module or keys changed.
    const wanted = new Map(set.plugins.filter((plugin) => plugin.error === null && plugin.settings !== null && plugin.module?.create !== undefined).map((plugin) => [plugin.id, plugin]));

    for (const [id, running] of this.#running) {
      const next = wanted.get(id);

      if (next === undefined || next.module !== running.plugin.module || JSON.stringify(next.settings) !== running.keys) {
        await this.#stop(id);
      } else {
        // Its manifest is read at each load, so its declared routes follow an edit while its instance stays.
        this.#running.set(id, { ...running, plugin: next });
      }
    }

    for (const [id, plugin] of wanted) {
      if (!this.#running.has(id)) this.#start(plugin);
    }
  }

  #start(plugin: LoadedPlugin): void {
    const { id } = plugin;
    const log = (level: LogLevel) => (text: string) => this.deps.log(`plugins: ${id}: ${text}`, level);
    let instance: PluginInstance | null = null;
    let error: string | null = null;

    try {
      const made = plugin.module!.create!(plugin.settings!, { log: { info: log('info'), warn: log('warn'), error: log('error') } }) as PluginInstance | null;

      instance = typeof made === 'object' && made !== null ? made : {};
    } catch (thrown) {
      error = `its create failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`;
      this.deps.log(`plugins: ${id}: ${error}`, 'error');
    }

    this.#running.set(id, { plugin, keys: JSON.stringify(plugin.settings), instance, error });
  }

  async #stop(id: string): Promise<void> {
    const running = this.#running.get(id);

    this.#running.delete(id);

    try {
      await running?.instance?.stop?.();
    } catch (error) {
      this.deps.log(`plugins: ${id}: its stop failed: ${error instanceof Error ? error.message : String(error)}`, 'warn');
    }
  }
}
