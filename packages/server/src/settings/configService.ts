import { stat } from 'node:fs';
import type { LogLevel } from '@volant/domain/contract/log';
import type { HarnessDeclarations } from '@volant/domain/contract/harness';
import type { PluginRegistry, PluginSet } from '../sources/plugins.js';
import { configOf, filePluginEntries, readSettingsText, repoFolderIssues, settingsPath } from './config.js';
import type { Config, SettingsText } from './config.js';

const POLL_MS = 250;
const RELOAD_DEBOUNCE_MS = 300;

export interface ConfigServiceDeps {
  /** The folder holding settings.json. */
  configDir: string;
  harnesses: HarnessDeclarations;
  /** The source plugins: the set in force, and the sets a file names. */
  plugins: Pick<PluginRegistry, 'current' | 'resolve'>;
  /** The default repository each source's tickets record, which the file may not change. */
  recorded(): Readonly<Record<string, string>>;
  log(line: string, level?: LogLevel): void;
}

/**
 * The settings and playbooks in force, read from settings.json, which is read again when it changes, with the source plugins it names;
 * each reload is told to the listeners in the order they were added.
 */
export class ConfigService {
  private config: Config;
  private readonly listeners: ((config: Config, before: Config) => void)[] = [];
  private poll: NodeJS.Timeout | undefined;
  private pending: NodeJS.Timeout | undefined;
  /** Counts changes, so a reload whose plugins import while a later change waits for its own applies nothing. */
  private reloads = 0;
  /** Set once the server stops, so a reload still importing plugins applies nothing. */
  private stopped = false;
  /** The text of settings.json that `open` loaded, or null when it could not be read. */
  private loadedText: string | null = null;

  /** Reads settings.json and puts the plugins it names in force. */
  static async open(deps: ConfigServiceDeps & { plugins: PluginRegistry }): Promise<ConfigService> {
    let read = readSettingsText(deps.configDir, deps.harnesses);

    // Read until the file is the same after its plugins import, so the plugins and settings agree; the watcher starts later, so it would not
    // tell of a change made meanwhile.
    for (;;) {
      await deps.plugins.use(filePluginEntries(read, deps.harnesses) ?? []);

      const again = readSettingsText(deps.configDir, deps.harnesses);

      if (!('text' in read && 'text' in again && again.text !== read.text)) {
        break;
      }

      read = again;
    }

    const service = new ConfigService(deps, load(deps, read, undefined, deps.plugins.current));

    service.loadedText = 'text' in read ? read.text : null;
    return service;
  }

  constructor(
    private readonly deps: ConfigServiceDeps,
    config: Config,
  ) {
    this.config = config;
    this.logWarnings();
  }

  current(): Config {
    return this.config;
  }

  /** Calls `listener` with the new config and the one before at each reload. */
  onReload(listener: (config: Config, before: Config) => void): void {
    this.listeners.push(listener);
  }

  /** Puts `next` in force and tells the listeners. */
  apply(next: Config): void {
    const before = this.config;

    this.config = next;
    this.logWarnings();

    for (const listener of this.listeners) {
      listener(next, before);
    }
  }

  /**
   * Reads settings.json now and puts it in force with the plugins in force, for a write that must take effect before its command answers, such
   * as Rename key; the watcher's reload of the same write then changes nothing.
   */
  loadNow(): void {
    const read = readSettingsText(this.deps.configDir, this.deps.harnesses);

    this.loadedText = 'text' in read ? read.text : this.loadedText;
    this.apply(load(this.deps, read, this.config, this.deps.plugins.current));
  }

  /** Watches settings.json, reloading it a moment after each change. */
  start(): void {
    // Poll this one file so an exhausted OS watcher limit cannot prevent startup.
    const path = settingsPath(this.deps.configDir);
    const poll = (before?: string) => {
      stat(path, (error, file) => {
        if (this.stopped) return;
        const stamp = error ? error.message : `${file.ino}:${file.mtimeMs}:${file.ctimeMs}:${file.size}`;

        if (before === undefined) {
          // An edit before the first stat is part of its baseline.
          const now = readSettingsText(this.deps.configDir, this.deps.harnesses);

          if ('text' in now && now.text !== this.loadedText) this.reload();
        } else if (stamp !== before) {
          this.reload();
        }
        this.poll = setTimeout(() => poll(stamp), POLL_MS).unref();
      });
    };

    poll();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.pending);
    clearTimeout(this.poll);
  }

  /** Each explicit reload waits for the one before, so two never supersede each other. */
  private explicit: Promise<unknown> = Promise.resolve();

  /**
   * Reads settings.json now, imports the plugins it names that are new, and with `rebuilt` (Settings' Reload) each whose module changed, and puts
   * both in force; answers once a read applied, with why the file was refused, or null.
   */
  reloadNow(rebuilt = false): Promise<string | null> {
    const next = this.explicit.then(async () => {
      // A change the watcher tells of meanwhile supersedes this read, so the file is read again until a read applies.
      for (;;) {
        clearTimeout(this.pending);
        const generation = ++this.reloads;

        await this.reloadFile(generation, rebuilt);

        if (generation === this.reloads || this.stopped) return this.config.settingsError;
      }
    });

    this.explicit = next.catch(() => undefined);
    return next;
  }

  private reload(): void {
    clearTimeout(this.pending);
    const generation = ++this.reloads;
    this.pending = setTimeout(() => void this.reloadFile(generation, false), RELOAD_DEBOUNCE_MS);
  }

  private async reloadFile(generation: number, rebuilt: boolean): Promise<void> {
    // One read, so the plugins resolved and the settings and playbooks loaded are of the same file, and apply together.
    const read = readSettingsText(this.deps.configDir, this.deps.harnesses);
    const paths = filePluginEntries(read, this.deps.harnesses);
    const resolved = paths === null ? this.deps.plugins.current : await this.deps.plugins.resolve(paths, rebuilt);

    // The file changed while the plugins were imported; the change's own reload applies the newer file.
    if (generation !== this.reloads || this.stopped) {
      return;
    }

    // The watcher can tell of a change only after the import ends, or not at all, so the file is read again, and a newer text is reloaded
    // here; a read that fails is no evidence of a change.
    const again = readSettingsText(this.deps.configDir, this.deps.harnesses);

    if ('text' in read && 'text' in again && again.text !== read.text) {
      this.reload();
      return;
    }

    const next = load(this.deps, read, this.config, resolved);

    // A rejected file keeps the settings in force, and with them their plugins.
    if (next.settingsError === null) {
      this.deps.plugins.current = resolved;
    }

    this.apply(next);
  }

  private logWarnings(): void {
    for (const warning of this.config.settingsWarnings) {
      this.deps.log(`settings: settings.json: ${warning}`, 'warn');
    }
  }
}

/** The settings of `read` ({@link configOf}), with a warning for each listed folder that holds no checkout. */
function load(deps: ConfigServiceDeps, read: SettingsText, previous: Config | undefined, plugins: PluginSet): Config {
  const config = configOf(read, deps.harnesses, previous, deps.recorded(), plugins);
  // A listed folder without a checkout only warns, so the file still loads: that repository's starts fail, and other work goes on.
  const folders = config.settingsError === null ? repoFolderIssues(config.settings.repos, config.settings.repos) : [];

  return folders.length === 0 ? config : { ...config, settingsWarnings: [...config.settingsWarnings, ...folders.map((issue) => issue.message)] };
}
