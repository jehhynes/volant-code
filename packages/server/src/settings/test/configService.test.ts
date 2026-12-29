import { mkdirSync, renameSync, stat, statSync, type Stats, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '../configService.js';
import { PluginRegistry } from '../../sources/plugins.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { BUILT_IN_PLUGINS } from '../../test/sourcePlugins.js';
import { tempHome } from '../../test/helpers.js';

let temp: ReturnType<typeof tempHome>;
let dir: string;
let logs: string[];
const services: ConfigService[] = [];

beforeEach(() => {
  temp = tempHome();
  dir = join(temp.home, '.volant');
  mkdirSync(dir, { recursive: true });
  logs = [];
});

afterEach(() => {
  for (const service of services.splice(0)) {
    service.stop();
  }
  temp.remove();
});

async function open(plugins = new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS)): Promise<ConfigService> {
  const service = await ConfigService.open({ configDir: dir, harnesses: BUILT_IN_HARNESSES, plugins, recorded: () => ({}), log: (line) => logs.push(line) });

  services.push(service);
  return service;
}

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();

  return {
    ...fs,
    stat: vi.fn(fs.stat),
    watch() {
      throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
    },
  };
});

it('catches an edit before a delayed first stat and cancels polling on stop', async () => {
  const file = join(dir, 'settings.json');
  writeFileSync(file, '{}');
  const service = await open();
  const check: (path: string, done: (error: NodeJS.ErrnoException | null, stats: Stats) => void) => void = stat;
  let finish!: () => void;

  vi.useFakeTimers();
  try {
    vi.mocked(check).mockImplementationOnce((_path, done) => {
      finish = () => done(null, statSync(file));
    }).mockImplementationOnce((_path, done) => done(null, statSync(file)));
    service.start();
    vi.advanceTimersByTime(1000);
    writeFileSync(file, JSON.stringify({ sessions: { concurrency: 7 } }));
    finish();
    await vi.advanceTimersByTimeAsync(350);
    expect(service.current().settings.sessions.concurrency).toBe(7);
    expect(vi.getTimerCount()).toBe(1);
    service.stop();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('reloads edits made before startup and atomic replacements without native watchers', async () => {
  const file = join(dir, 'settings.json');
  writeFileSync(file, '{}');
  const service = await open();

  writeFileSync(file, JSON.stringify({ sessions: { concurrency: 7 } }));
  service.start();
  await vi.waitFor(() => expect(service.current().settings.sessions.concurrency).toBe(7));

  const replacement = join(dir, 'new.json');
  writeFileSync(replacement, JSON.stringify({ sessions: { concurrency: 10 } }));
  renameSync(replacement, file);
  await vi.waitFor(() => expect(service.current().settings.sessions.concurrency).toBe(10));
});

describe('ConfigService.open', () => {
  it('imports the plugins the file names, then loads its settings with them, warning of a listed folder without a checkout', async () => {
    mkdirSync(join(temp.home, 'plugins', 'board'), { recursive: true });
    writeFileSync(join(temp.home, 'plugins', 'board', 'volant-plugin.json'), JSON.stringify({ id: 'board', name: 'Board', version: '1.0.0', server: 'server.mjs' }));
    writeFileSync(
      join(temp.home, 'plugins', 'board', 'server.mjs'),
      `export default { sources: [{ kind: 'board', label: 'Board', settings: { fields: [], parse: (options) => ({ value: options, issues: [] }) }, ` +
        `describe: () => ({ defaultRepository: null, labels: [], claims: [] }), create: (name) => ({ name, context: async () => ({ context: '' }), poll: async () => ({ tickets: [] }) }) }] };`,
    );
    const app = join(temp.home, 'no-checkout').replaceAll('\\', '/');

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ plugins: { board: { path: '~/plugins/board' } }, projects: { app: { name: 'App' } }, sources: { board: { projectKey: 'app' } }, repos: [{ name: 'app', folder: app, projectKey: 'app' }] }));
    const config = (await open()).current();

    expect(config).toMatchObject({ settingsError: null, settings: { sources: { board: { kind: 'board' } } } });
    expect(config.settingsWarnings).toContain(`repos[0].folder: ${app} is not the top folder of a git checkout.`);
    expect(logs).toContain(`settings: settings.json: repos[0].folder: ${app} is not the top folder of a git checkout.`);
  });

  it('loads the rest of the file at startup when a plugin folder is missing, warning of it', async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ plugins: { board: { path: '~/missing' } }, sessions: { concurrency: 3 }, projects: { app: { name: 'App' } }, sources: { board: { projectKey: 'app' } } }));
    const config = (await open()).current();

    expect(config).toMatchObject({ settingsError: null, settings: { sessions: { concurrency: 3 }, sources: { board: { kind: 'board' } } } });
    expect(config.settingsWarnings).toEqual(['plugins.board: the plugin\'s folder ~/missing is missing.']);
    expect(logs).toContain(`settings: settings.json: ${config.settingsWarnings[0]}`);
  });

  it('loads the text the file holds once its plugins are imported', async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sessions: { concurrency: 2 } }));
    const plugins = new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS);
    const use = plugins.use.bind(plugins);
    let edits = 0;

    // The file changes while the first import runs.
    plugins.use = async (paths) => {
      if (edits++ === 0) {
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sessions: { concurrency: 3 } }));
      }

      return use(paths);
    };

    const service = await open(plugins);

    expect(edits).toBe(2);
    expect(service.current().settings.sessions.concurrency).toBe(3);
  });
});

describe('ConfigService.reloadNow', () => {
  it('puts the file in force, with the plugins it names imported, before it settles', async () => {
    writeFileSync(join(dir, 'settings.json'), '{}');
    const service = await open();
    const told: number[] = [];

    service.onReload((next) => told.push(next.settings.plugins.length));
    mkdirSync(join(temp.home, 'plugins', 'board'), { recursive: true });
    writeFileSync(join(temp.home, 'plugins', 'board', 'volant-plugin.json'), JSON.stringify({ id: 'board', name: 'Board', version: '1.0.0' }));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ plugins: { board: { path: '~/plugins/board' } } }));
    await service.reloadNow();

    expect(service.current().settings.plugins.map((one) => one.id)).toEqual(['board']);
    expect(told).toEqual([1]);
  });

  it('settles two reloads at once, each with the file in force, and answers why a file was refused', async () => {
    writeFileSync(join(dir, 'settings.json'), '{}');
    const service = await open();

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sessions: { concurrency: 3 } }));
    expect(await Promise.all([service.reloadNow(), service.reloadNow(true)])).toEqual([null, null]);
    expect(service.current().settings.sessions.concurrency).toBe(3);

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sessions: { concurrency: 'many' } }));
    expect(await service.reloadNow()).toMatch(/sessions\.concurrency/);
    expect(service.current().settings.sessions.concurrency).toBe(3);
  });
});
