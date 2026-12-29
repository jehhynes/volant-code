// The plugins' server code running in this process: each loaded plugin's instance, made by its module's `create` with its checked keys and
// its ports, made again after its keys or module change and stopped at shutdown; a page's call of one of its routes; and the pages' streams
// opening and closing, which an instance that asked hears of and sends its page events on; its messages to and from the same plugin on the paired
// environments; and its notice in the bell.
import { t } from '@volant/shared/language/serverTexts';
import type { LogLevel } from '@volant/domain/contract/log';
import type { PluginCall, PluginInstance, PluginPorts, PluginWorkItem } from '@volant/domain/contract/plugin';
import { PLUGIN_ANSWER_MAX, PLUGIN_EVENT } from '@volant/shared/routes/pluginRoutes';
import type { HelloPart, PageEvents, Send } from '../page/pageEvents.js';
import type { LoadedPlugin, PluginSet } from '../sources/plugins.js';

/** How long a route's handler may take before the call fails, inside the page's own deadline. */
export const PLUGIN_CALL_MS = 15_000;

export interface PluginHostDeps {
  log(line: string, level?: LogLevel): void;
  /** The work items of `projects`, as plugins read them. */
  workItems(projects: readonly string[]): PluginWorkItem[];
  /** The pages' streams, which instances send their page events on; none in a host without pages. */
  events?: Pick<PageEvents, 'pages' | 'notify'>;
  usage?: PluginPorts['usage'];
  /** The secret kept for plugin `id`'s field `key`; null for none. */
  secret?(id: string, key: string): string | null;
  server?: PluginPorts['server'];
  /** Sends `data` to plugin `id` on each paired environment. */
  sendToEnvironments?(id: string, data: unknown): ReturnType<PluginPorts['environments']['send']>;
  /** Resolves once this server is up; without it, a plugin's messages go at once. */
  up?: Promise<void>;
  run?: PluginPorts['run'];
  /** A plugin's notice changed, so the bell's are built again. */
  noticesChanged?(): void;
}

/** A running plugin's notice in the bell. */
export interface PluginNotice {
  id: string;
  name: string;
  text: string;
}

/** The server of a host given none, as in tests. */
const NO_SERVER: PluginPorts['server'] = { home: '', source: null, build: 'unknown', installedBuild: () => null };

interface Running {
  readonly plugin: LoadedPlugin;
  /** The keys it was made with, as JSON, so a change makes it again. */
  readonly keys: string;
  readonly instance: PluginInstance | null;
  /** Why `create` failed, or null. */
  readonly error: string | null;
  /** What `create` asked to hear of the pages' streams. */
  readonly opened: Array<(key: string, send: (data: unknown) => void) => void>;
  readonly closed: Array<(key: string) => void>;
  /** What `create` asked to hear of the same plugin's messages from the paired environments. */
  readonly received: Array<(machine: string, data: unknown) => void>;
  readonly notice: { text: string | null };
  /** Whether it may still send: not once it stopped or its create threw. */
  readonly live: { on: boolean };
}

/** What a call of a plugin's route gives: its value, or why it failed, which the frame shows. */
export type CallAnswer = { value: unknown } | { error: string };

export class PluginHost implements HelloPart {
  readonly #running = new Map<string, Running>();
  /** Each `sync` waits for the one before, so a plugin is never made twice at once. */
  #queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: PluginHostDeps) {}

  hello(): Record<string, never> {
    return {};
  }

  /** A page's stream opened: each instance that asked hears of it, with a sender of its own page event to that stream. */
  opened(key: string, send: Send): void {
    for (const [id, running] of this.#running) {
      // As `pages.send`, the sender sends nothing once the instance stopped.
      for (const handler of running.opened) this.#guarded(id, () => handler(key, (data) => void (running.live.on && send(PLUGIN_EVENT, { plugin: id, data }))));
    }
  }

  closed(key: string): void {
    for (const [id, running] of this.#running) {
      for (const handler of running.closed) this.#guarded(id, () => handler(key));
    }
  }

  /** Gives plugin `id` what the same plugin on the paired environment `machine` sent; whether it runs here and takes messages. */
  receive(id: string, machine: string, data: unknown): boolean {
    const received = this.#running.get(id)?.received ?? [];

    for (const handler of received) this.#guarded(id, () => handler(machine, data));
    return received.length > 0;
  }

  /** The running plugins' notices. */
  notices(): PluginNotice[] {
    return [...this.#running].flatMap(([id, { plugin, notice }]) => (notice.text === null ? [] : [{ id, name: plugin.manifest?.name ?? id, text: notice.text }]));
  }

  /** Runs a plugin's handler, logging what it throws, so one plugin never stops the pages' streams. */
  #guarded(id: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.deps.log(`plugins: ${id}: ${error instanceof Error ? error.message : String(error)}`, 'warn');
    }
  }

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
   * Runs route `route` of plugin `id` for a page that shows `projects`: refused unless the plugin runs and its instance has a handler for it;
   * its answer, or why it failed, timed out or was too large, each with one log line.
   */
  async call(id: string, route: string, input: unknown, page: { projects: readonly string[]; local: boolean }): Promise<CallAnswer> {
    const running = this.#running.get(id);
    const handler = running?.instance?.routes !== undefined && Object.hasOwn(running.instance.routes, route) ? running.instance.routes[route] : undefined;

    if (running === undefined || running.instance === null) {
      return { error: t('plugins.call.notRunning.error', { plugin: id }) };
    }

    if (typeof handler !== 'function') {
      return { error: t('plugins.call.noRoute.error', { plugin: id, route }) };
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
          timer = setTimeout(() => reject(new Error(t('plugins.call.noAnswer.error', { seconds: PLUGIN_CALL_MS / 1000 }))), PLUGIN_CALL_MS);
        }),
      ]);
      const text = JSON.stringify(value ?? null);

      return text.length > PLUGIN_ANSWER_MAX ? failed(t('plugins.call.tooLarge.error', { max: PLUGIN_ANSWER_MAX })) : { value: JSON.parse(text) as unknown };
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
        // Its manifest is read at each load, so its page module and app follow an edit while its instance stays.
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
    const opened: Running['opened'] = [];
    const live = { on: true };
    const closed: Running['closed'] = [];
    const received: Running['received'] = [];
    const notice: Running['notice'] = { text: null };
    const events = this.deps.events;
    const pages: PluginPorts['pages'] = {
      opened: (handler) => void opened.push(handler),
      closed: (handler) => void closed.push(handler),
      pages: () => events?.pages() ?? [],
      // Only while this instance runs: a stopped or failed one sends nothing.
      send: (key, data) => {
        if (live.on) events?.notify(key, PLUGIN_EVENT, { plugin: id, data });
      },
    };
    const environments: PluginPorts['environments'] = {
      send: async (data) => {
        await this.deps.up;
        return live.on ? ((await this.deps.sendToEnvironments?.(id, data)) ?? []) : [];
      },
      received: (handler) => void received.push(handler),
    };
    const show = (text: string | null): void => {
      if (!live.on || text === notice.text) return;
      notice.text = text;
      this.deps.noticesChanged?.();
    };
    const run: PluginPorts['run'] = (label, work) => this.deps.run?.(label, work) ?? work();
    const usage = this.deps.usage ?? { holder: () => null, sessions: () => ({ bytes: 0, count: 0 }) };

    try {
      const made = plugin.module!.create!(plugin.settings!, { log: { info: log('info'), warn: log('warn'), error: log('error') }, pages, usage, secret: (key) => this.deps.secret?.(id, key) ?? null, server: this.deps.server ?? NO_SERVER, environments, notice: show, run }) as PluginInstance | null;

      instance = typeof made === 'object' && made !== null ? made : {};
    } catch (thrown) {
      error = t('plugins.create.failed.error', { why: thrown instanceof Error ? thrown.message : String(thrown) });
      this.deps.log(`plugins: ${id}: ${error}`, 'error');
      // What it registered or sent before it threw never runs.
      opened.length = 0;
      closed.length = 0;
      received.length = 0;
      notice.text = null;
      live.on = false;
    }

    this.#running.set(id, { plugin, keys: JSON.stringify(plugin.settings), instance, error, opened, closed, received, notice, live });
  }

  async #stop(id: string): Promise<void> {
    const running = this.#running.get(id);

    this.#running.delete(id);
    if (running !== undefined) running.live.on = false;
    if (running !== undefined && running.notice.text !== null) this.deps.noticesChanged?.();

    try {
      await running?.instance?.stop?.();
    } catch (error) {
      this.deps.log(`plugins: ${id}: its stop failed: ${error instanceof Error ? error.message : String(error)}`, 'warn');
    }
  }
}
