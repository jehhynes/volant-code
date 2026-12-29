import { t } from '@volant/shared/language/serverTexts';
import type { PluginEntry } from '@volant/domain/settings/settings';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENVIRONMENT_ICON } from '@volant/shared/routes/pageRoutes';
import { PROJECT_MANAGER_SET, SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE, SETTINGS_SHAPE } from '@volant/shared/routes/settingsRoutes';
import { pageRoute } from '../../test/appFixtures.js';
import { PluginRegistry, pluginSet } from '../../sources/plugins.js';
import { BUILT_IN_HARNESSES, DEFAULT_SETTINGS } from '../../test/harnesses.js';
import { pluginEntryWriter, settingsRoutes } from '../settingsRoutes.js';

const ENVIRONMENT = { id: '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f', address: 'https://pc.tail.ts.net', unserved: null, copiedFrom: null, os: 'Linux 6.8.0 · x64' };

describe('settingsRoutes remote allowlist and plugin isolation', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setup(onDisk: Record<string, unknown>, harnesses = BUILT_IN_HARNESSES, self = 'env-a', settingsError: string | null = null) {
    const configDir = mkdtempSync(join(tmpdir(), 'volant-settings-routes-'));

    dirs.push(configDir);
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify(onDisk, null, 2));

    const resolved = pluginSet();
    const check = vi.fn(async (_entries: readonly PluginEntry[]) => resolved);
    const setIcon = vi.fn();
    const activate = vi.fn(async (): Promise<string | null> => null);
    const routes = settingsRoutes({
      activate,
      configDir,
      harnesses,
      plugins: { current: resolved, check },
      config: () => ({ settings: DEFAULT_SETTINGS, settingsError, settingsWarnings: [], playbooks: new Map(), playbookErrors: [] }),
      enabled: () => new Set(),
      recorded: () => ({}),
      snapshot: () => ({ workItems: [] } as never),
      environment: async () => ENVIRONMENT,
      setIcon,
      setAutoStart: async () => null,
      rename: { store: {} as never, loadNow: () => undefined, environment: () => self },
    });

    const route = (path: string) => pageRoute(routes, path);

    return {
      configDir,
      checked: check,
      read: route(SETTINGS_READ.path),
      check: route(SETTINGS_CHECK.path),
      save: route(SETTINGS_SAVE.path),
      icon: route(ENVIRONMENT_ICON.path),
      manager: route(PROJECT_MANAGER_SET.path),
      activate,
      setIcon,
    };
  }

  it('says why the file it read is not in force, so a paired page copies nothing from it', async () => {
    const reads = async (error: string | null) => ((await setup({ sources: [] }, BUILT_IN_HARNESSES, 'env-a', error).read.answer({ shape: SETTINGS_SHAPE }, { key: 'p2', remote: true })).body as { problem?: string | null }).problem;

    expect([await reads('sources must be an object.'), await reads(null)]).toEqual(['sources must be an object.', null]);
  });

  it('gives the auto-start in force, not that of a file it refused', async () => {
    const { read } = setup({ sources: [], sessions: { autoStart: false } }, BUILT_IN_HARNESSES, 'env-a', 'sources must be an object.');

    expect((await read.answer({ shape: SETTINGS_SHAPE }, { key: 'p1', remote: false })).body).toMatchObject({ autoStartAllowed: true });
  });

  it("names a project's managing environment for a paired page", async () => {
    // As `rename.environment` gives it.
    const SELF = '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f';
    const OTHER = 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b';
    const paired = { key: 'p2', remote: true };
    const { manager, configDir, activate } = setup({ sessions: { concurrency: 3 }, projects: { acme: { name: 'ACME', color: 'teal' }, harbor: { name: 'Harbor', managedBy: { id: OTHER } } } }, BUILT_IN_HARNESSES, SELF);
    const file = () => JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8')) as { projects: Record<string, unknown> };
    const name = (project: string, id: string) => manager.answer({ project, managedBy: { id } }, paired);

    // None named, so this environment managed it already.
    expect(await name('acme', SELF)).toEqual({ status: 200, body: { done: true } });
    expect(file().projects['acme']).toEqual({ name: 'ACME', color: 'teal', managedBy: { id: SELF } });
    expect(await name('acme', OTHER)).toMatchObject({ status: 200 });
    expect(file().projects['acme']).toEqual({ name: 'ACME', color: 'teal', managedBy: { id: OTHER } });
    expect(await name('harbor', SELF)).toMatchObject({ status: 200 });
    expect(file()).toEqual({ sessions: { concurrency: 3 }, projects: { acme: { name: 'ACME', color: 'teal', managedBy: { id: OTHER } }, harbor: { name: 'Harbor', managedBy: { id: SELF } } } });

    const before = file();

    expect(await name('unknown', SELF)).toEqual({ status: 409, body: { error: 'This environment does not run the project unknown.' } });
    expect(await name('acme', 'desk')).toMatchObject({ status: 409 });
    expect(file()).toEqual(before);
    // A file written but not in force is no handover.
    activate.mockResolvedValueOnce('The source kind forum clashes.');
    expect(await name('acme', SELF)).toEqual({ status: 409, body: { error: 'The source kind forum clashes.' } });
  });

  it("keeps the icon a paired device's page chooses for this environment, and refuses one outside the set", async () => {
    const { icon, setIcon } = setup({});

    expect(await icon.answer({ icon: 'laptop' }, { key: 'p2', remote: true })).toEqual({ status: 200, body: { done: true } });
    expect(setIcon).toHaveBeenCalledWith('laptop');
    expect(await icon.answer({ icon: 'rocket' }, { key: 'p1', remote: false })).toMatchObject({ status: 400 });
    expect(setIcon).toHaveBeenCalledTimes(1);
  });

  it('never calls plugins.check on remote-supplied plugin paths and resolves only locally stored plugins', async () => {
    const { checked: resolve, read, check, save } = setup({
      plugins: { approved: { path: '~/approved' } },
      sessions: { nodePath: 'node', concurrency: 2 },
      web: { port: 47616, tailscale: false, iframeBrowser: false },
    });

    // Remote check with a remote-supplied plugin path is refused before plugins.check is called.
    expect(await check.answer({ settings: { plugins: { evil: { path: '~/evil' } } } }, { key: 'p2', remote: true })).toEqual({
      status: 403,
      body: { error: 'You can do this only from the page on the computer that runs Volant Code.', code: 'local-only' },
    });
    expect(resolve).not.toHaveBeenCalled();

    // Remote save with a remote-supplied plugin path is also refused before plugins.check is called.
    const r = await read.answer({}, { key: 'p2', remote: true });
    const version = (r.body as { settings: { version: string } }).settings.version;

    expect(await save.answer({ value: { plugins: { evil: { path: '~/evil' } } }, version }, { key: 'p2', remote: true })).toEqual({
      status: 403,
      body: { error: 'You can do this only from the page on the computer that runs Volant Code.', code: 'local-only' },
    });
    expect(resolve).not.toHaveBeenCalled();

    // Remote check on an allowlisted draft resolves only the on-disk locally stored plugins.
    await check.answer({ settings: { sessions: { concurrency: 3 } } }, { key: 'p2', remote: true });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith([{ id: 'approved', path: '~/approved', options: {} }]);

    // Remote save of `{}` preserves on-disk plugins and local-only settings, resolving only on-disk plugins.
    resolve.mockClear();
    const saved = await save.answer({ value: {}, version }, { key: 'p2', remote: true });

    expect(saved).toMatchObject({ status: 200, body: { saved: true } });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith([{ id: 'approved', path: '~/approved', options: {} }]);
  });

  it('names the harnesses that do not triage, which Triage does not offer', async () => {
    const { read } = setup({}, [...BUILT_IN_HARNESSES, ['other', { ...BUILT_IN_HARNESSES[1]![1], noTriage: () => 'Other does not triage.' }]]);

    expect(SETTINGS_READ.response.parse((await read.answer({}, { key: 'p1', remote: false })).body)).toMatchObject({ value: { noTriage: ['other'] } });
  });

  it("gives this environment and the projects to this computer's page alone, and saves a project from it", async () => {
    const project = { 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: ENVIRONMENT.id, address: ENVIRONMENT.address } } };
    const { configDir, read, save } = setup({ projects: project });

    const local = await read.answer({}, { key: 'p1', remote: false });
    const remote = await read.answer({}, { key: 'p2', remote: true });

    expect(SETTINGS_READ.response.parse(local.body)).toMatchObject({ value: { environment: ENVIRONMENT, settings: { value: { projects: project } } } });
    expect(SETTINGS_READ.response.parse(remote.body)).not.toHaveProperty('value.environment');
    expect(SETTINGS_READ.response.parse(remote.body)).not.toHaveProperty('value.settings.value.projects');

    const version = (local.body as { settings: { version: string } }).settings.version;
    const renamed = { 'acme-storefront': { ...project['acme-storefront'], name: 'Storefront' } };

    expect(await save.answer({ value: { projects: renamed }, version }, { key: 'p2', remote: true })).toMatchObject({ status: 403 });
    expect(await save.answer({ value: { projects: renamed }, version }, { key: 'p1', remote: false })).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8'))).toEqual({ projects: renamed });
  });

  it("refuses a page of an earlier build, which reads and writes settings.json's earlier shape, until it reloads, and writes nothing", async () => {
    const { configDir, read, check, save } = setup({ models: { default: { harness: 'codex' } }, sessions: { concurrency: 2 } });
    const before = readFileSync(join(configDir, 'settings.json'), 'utf8');
    const refused = { status: 409, body: { error: t('settings.olderShape.error') } };

    expect(await read.answer({ shape: undefined }, { key: 'p1', remote: false })).toEqual(refused);
    expect(await check.answer({ settings: {}, shape: 1 }, { key: 'p1', remote: false })).toEqual(refused);
    expect(await save.answer({ value: { models: { default: { harness: 'claude' } } }, version: null, shape: undefined }, { key: 'p1', remote: false })).toEqual({ status: 409, body: { errors: [t('settings.olderShape.error')] } });
    expect(readFileSync(join(configDir, 'settings.json'), 'utf8')).toBe(before);
  });

  it("keeps a harness's local-only path and Code Mode through a paired device's model edit", async () => {
    const { configDir, read, save } = setup({ models: { default: { harness: 'codex' } }, harnesses: { claude: { path: '/opt/claude', codeMode: true, model: 'opus' }, codex: { model: 'gpt-6' } } });
    const remote = (await read.answer({}, { key: 'p2', remote: true })).body as { settings: { value: unknown; version: string } };

    expect(remote.settings.value).toEqual({ models: { default: { harness: 'codex' } }, harnesses: { claude: { model: 'opus' }, codex: { model: 'gpt-6' } } });

    const saved = await save.answer({ value: { models: { default: { harness: 'claude' } }, harnesses: { claude: { model: 'sonnet' }, codex: { model: 'gpt-6' } } }, version: remote.settings.version }, { key: 'p2', remote: true });

    expect(saved).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8'))).toEqual({ models: { default: { harness: 'claude' } }, harnesses: { claude: { path: '/opt/claude', codeMode: true, model: 'sonnet' }, codex: { model: 'gpt-6' } } });
    // A paired device may not set a local-only key.
    expect(await save.answer({ value: { harnesses: { claude: { path: '/tmp/x' } } }, version: null }, { key: 'p2', remote: true })).toMatchObject({ status: 403 });
  });

  it('preserves local-only keys on remote save while filtering them from remote read', async () => {
    const { configDir, read, save } = setup({
      plugins: { approved: { path: '~/approved' } },
      sessions: { nodePath: '/opt/node', concurrency: 2 },
      web: { port: 47616, tailscale: true, allowedHosts: ['pc.tail.ts.net'], iframeBrowser: false, appearance: { scheme: 'dark' }, background: { dark: { dim: 70 } } },
    });

    const remoteRead = await read.answer({}, { key: 'p2', remote: true });
    const { value, version } = (remoteRead.body as { settings: { value: unknown; version: string } }).settings;

    expect(value).toEqual({
      sessions: { concurrency: 2 },
      web: { iframeBrowser: false, appearance: { scheme: 'dark' }, background: { dark: { dim: 70 } } },
    });

    // A paired device sets the color scheme and each scheme's background Dim and Blur as this computer does.
    const saved = await save.answer({ value: { sessions: { concurrency: 5 }, web: { iframeBrowser: true, appearance: { scheme: 'light' }, background: { light: { dim: 80 }, dark: { dim: 40, blur: 12 } } } }, version }, { key: 'p2', remote: true });

    expect(saved).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8'))).toEqual({
      plugins: { approved: { path: '~/approved' } },
      sessions: { nodePath: '/opt/node', concurrency: 5 },
      web: { port: 47616, tailscale: true, allowedHosts: ['pc.tail.ts.net'], iframeBrowser: true, appearance: { scheme: 'light' }, background: { light: { dim: 80 }, dark: { dim: 40, blur: 12 } } },
    });
  });

  it('refuses to save a repository whose folder holds no checkout, and only warns of one settings.json lists already', async () => {
    const missing = join(tmpdir(), 'volant-no-such-checkout').replaceAll('\\', '/');
    const { configDir, read, check, save } = setup({ projects: { app: { name: 'App' } }, repos: [{ name: 'gone', folder: missing, projectKey: 'app' }] });
    const app = join(configDir, 'app').replaceAll('\\', '/');
    const issues = async (settings: unknown) => ((await check.answer({ settings }, { key: 'p1', remote: false })).body as { issues: unknown[] }).issues;
    const { version } = ((await read.answer({}, { key: 'p1', remote: false })).body as { settings: { version: string } }).settings;
    const added = { projects: { app: { name: 'App' } }, repos: [{ name: 'gone', folder: missing, projectKey: 'app' }, { name: 'app', folder: app, projectKey: 'app' }] };

    expect(await issues(added)).toEqual([
      { path: 'repos[0].folder', message: `repos[0].folder: ${missing} is not the top folder of a git checkout.`, scope: 'warning' },
      { path: 'repos[1].folder', message: `repos[1].folder: ${app} is not the top folder of a git checkout.`, scope: 'file' },
    ]);
    expect(await save.answer({ value: added, version }, { key: 'p1', remote: false })).toEqual({ status: 409, body: { errors: [`repos[1].folder: ${app} is not the top folder of a git checkout.`] } });

    mkdirSync(join(app, '.git'), { recursive: true });
    expect(await save.answer({ value: added, version }, { key: 'p1', remote: false })).toMatchObject({ status: 200, body: { saved: true } });
  });

  it('keeps repos from a paired device, which reads them apart from the file and may not send them', async () => {
    const { read, save } = setup({ repos: [{ name: 'app', folder: 'D:/git/app' }, { name: 3 }], schedules: {} });
    const body = (await read.answer({}, { key: 'p2', remote: true })).body as { settings: { value: unknown; version: string }; repos: unknown };
    const { value, version } = body.settings;

    expect(value).toEqual({ schedules: {} });
    expect(body.repos).toEqual([{ name: 'app', folder: 'D:/git/app' }]);
    expect(await save.answer({ value: { repos: [] }, version }, { key: 'p2', remote: true })).toMatchObject({ status: 403 });
  });
});

describe('settingsRoutes with a draft that adds a plugin', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A home with the Week log plugin's folder, which declares a `days` field and a key a later Volant Code reads, and the routes over a real registry. */
  function setup(fields: unknown[] = [{ key: 'days', label: 'Days', type: 'integer' }]) {
    const home = mkdtempSync(join(tmpdir(), 'volant-plugin-home-'));
    const configDir = join(home, 'config');

    dirs.push(home);
    mkdirSync(join(home, 'volant-plugins', 'week-log'), { recursive: true });
    mkdirSync(configDir);
    writeFileSync(join(home, 'volant-plugins', 'week-log', 'volant-plugin.json'), JSON.stringify({ id: 'week-log', name: 'Week log', version: '1.0.0', server: 'server.mjs', fields, hooks: {} }));
    writeFileSync(join(home, 'volant-plugins', 'week-log', 'server.mjs'), 'export default { sources: [] };\n');
    writeFileSync(join(configDir, 'settings.json'), '{}');

    const importModule = vi.fn(async () => ({ default: { sources: [] } }));
    const activate = vi.fn(async (): Promise<string | null> => null);
    const plugins = new PluginRegistry(home, importModule);
    const routes = settingsRoutes({
      setAutoStart: async () => null,
      configDir,
      harnesses: BUILT_IN_HARNESSES,
      plugins,
      config: () => ({ settings: DEFAULT_SETTINGS, settingsError: null, settingsWarnings: [], playbooks: new Map(), playbookErrors: [] }),
      enabled: () => new Set(['forum']),
      recorded: () => ({}),
      snapshot: () => ({ workItems: [] }) as never,
      environment: async () => ENVIRONMENT,
      setIcon: vi.fn(),
      rename: { store: {} as never, loadNow: () => undefined, environment: () => 'env-a' },
      activate,
    });

    return { configDir, plugins, importModule, activate, check: pageRoute(routes, SETTINGS_CHECK.path), save: pageRoute(routes, SETTINGS_SAVE.path), read: pageRoute(routes, SETTINGS_READ.path) };
  }

  const draft = { plugins: { 'week-log': { path: '~/volant-plugins/week-log', days: 'seven' } }, projects: { acme: { name: 'ACME' } }, sources: { forum: { kind: 'forum', projectKey: 'acme' } } };

  it("checks the plugin's manifest and keys as data, importing nothing, and leaves a source of a kind it may add a warning", async () => {
    const { check, importModule } = setup();
    const answer = await check.answer({ settings: draft, shape: SETTINGS_SHAPE }, { key: 'p1', remote: false });
    const issues = (answer.body as { issues: { path: string; message: string; scope: string }[] }).issues;

    expect(importModule).not.toHaveBeenCalled();
    expect(issues).toContainEqual({ path: 'plugins.week-log.days', message: 'plugins.week-log.days must be a whole number in its range.', scope: 'warning' });
    expect(issues).toContainEqual({ path: 'plugins.week-log', message: 'plugins.week-log: volant-plugin.json has hooks, which this version of Volant Code does not know. Update Volant Code.', scope: 'warning' });
    expect(issues).toContainEqual(expect.objectContaining({ path: 'sources.forum', scope: 'warning', message: expect.stringContaining('The Week log plugin will load when the settings are saved.') }));
  });

  it("keeps a plugin's secret someone wrote into settings.json from every page, and takes it out at the next save", async () => {
    const { configDir, plugins, read, check, save } = setup([{ key: 'days', label: 'Days', type: 'integer' }, { key: 'key', label: 'API key', type: 'secret' }]);
    const file = join(configDir, 'settings.json');
    const onDisk = { plugins: { 'week-log': { path: '~/volant-plugins/week-log', days: 2, key: 'SYNTHETIC-KEY' } } };

    writeFileSync(file, JSON.stringify(onDisk));
    const loaded = await plugins.use([{ id: 'week-log', path: '~/volant-plugins/week-log', options: { days: 2, key: 'SYNTHETIC-KEY' } }]);

    expect(loaded.errors.map((one) => one.message)).toContain('plugins.week-log.key is not read from settings.json, which other computers may share. Remove the secret from settings.json and enter the secret in Settings › Plugins.');

    for (const remote of [false, true]) {
      const page = { key: 'p1', remote };
      const answer = await read.answer({ shape: SETTINGS_SHAPE }, page);

      expect(answer).toMatchObject({ status: 200, body: { settings: { value: { plugins: { 'week-log': { days: 2 } } } } } });
      expect(JSON.stringify(answer)).not.toContain('SYNTHETIC-KEY');
    }

    // What a page read is saved without it, and a draft that holds it is refused by name, on a paired device as any key it may not set.
    const page = { key: 'p1', remote: false };
    const seen = ((await read.answer({ shape: SETTINGS_SHAPE }, page)).body as { settings: { version: string; value: unknown } }).settings;
    const refused = await save.answer({ value: onDisk, version: seen.version, shape: SETTINGS_SHAPE }, page);

    expect(refused).toEqual({ status: 409, body: { errors: ["plugins.week-log.key is a secret, which settings.json does not hold. Enter the secret on the plugin's page."] } });
    // Also where the draft moves the plugin to a folder with no manifest.
    expect(await save.answer({ value: { plugins: { 'week-log': { path: '~/gone', key: 'SYNTHETIC-KEY' } } }, version: seen.version, shape: SETTINGS_SHAPE }, page)).toEqual(refused);
    expect(await save.answer({ value: { plugins: { 'week-log': { key: 'SYNTHETIC-KEY' } } }, version: seen.version, shape: SETTINGS_SHAPE }, { key: 'p2', remote: true })).toMatchObject({ status: 403 });
    expect(JSON.stringify(await check.answer({ settings: onDisk, shape: SETTINGS_SHAPE }, page))).not.toContain('SYNTHETIC-KEY');
    expect(await save.answer({ value: seen.value, version: seen.version, shape: SETTINGS_SHAPE }, page)).toMatchObject({ status: 200 });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ plugins: { 'week-log': { path: '~/volant-plugins/week-log', days: 2 } } });
  });

  it("refuses a secret in a draft that adds its plugin, whose manifest is not in force yet", async () => {
    const { configDir, read, save } = setup([{ key: 'key', label: 'API key', type: 'secret' }]);
    const { version } = ((await read.answer({ shape: SETTINGS_SHAPE }, { key: 'p1', remote: false })).body as { settings: { version: string } }).settings;

    expect(await save.answer({ value: { plugins: { 'week-log': { path: '~/volant-plugins/week-log', key: 'SYNTHETIC-KEY' } } }, version, shape: SETTINGS_SHAPE }, { key: 'p1', remote: false })).toMatchObject({ status: 409 });
    expect(readFileSync(join(configDir, 'settings.json'), 'utf8')).toBe('{}');
  });

  it('imports nothing for a refused save, and puts a saved one in force before it answers', async () => {
    const { save, read, importModule, activate } = setup();
    const version = ((await read.answer({ shape: SETTINGS_SHAPE }, { key: 'p1', remote: false })).body as { settings: { version: string } }).settings.version;
    const valid = { plugins: { 'week-log': { path: '~/volant-plugins/week-log', days: 7 } } };

    expect(await save.answer({ value: valid, version: 'stale', shape: SETTINGS_SHAPE }, { key: 'p1', remote: false })).toMatchObject({ status: 409 });
    expect(importModule).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();

    expect(await save.answer({ value: valid, version, shape: SETTINGS_SHAPE }, { key: 'p1', remote: false })).toMatchObject({ status: 200 });
    expect(importModule).not.toHaveBeenCalled();
    expect(activate).toHaveBeenCalledTimes(1);

    // A file the server then refuses, as for a source kind the new module adds that clashes with another's, is saved, and says why it did not take effect.
    activate.mockResolvedValueOnce('plugins.week-log: another plugin has kind forum.');
    const next = ((await read.answer({ shape: SETTINGS_SHAPE }, { key: 'p1', remote: false })).body as { settings: { version: string } }).settings.version;

    expect(await save.answer({ value: { ...valid, plugins: { 'week-log': { ...valid.plugins['week-log'], days: 3 } } }, version: next, shape: SETTINGS_SHAPE }, { key: 'p1', remote: false })).toMatchObject({
      status: 200,
      body: { saved: true, problem: 'settings.json was saved, but it did not take effect: plugins.week-log: another plugin has kind forum.' },
    });
  });
});

describe('pluginEntryWriter', () => {
  it("writes a plugin's entry keeping the rest of the file, takes it out, and answers a failed write as text", async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'plugin-entry-'));
    const write = pluginEntryWriter({ configDir, harnesses: BUILT_IN_HARNESSES, plugins: new PluginRegistry(configDir), enabled: () => new Set(), recorded: () => ({}) });
    const file = join(configDir, 'settings.json');

    try {
      writeFileSync(file, JSON.stringify({ sessions: { concurrency: 2 }, plugins: { notes: { path: '~/notes' } } }));
      expect(await write('week-log', { path: '~/week-log', days: 3 })).toBeNull();
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ sessions: { concurrency: 2 }, plugins: { notes: { path: '~/notes' }, 'week-log': { path: '~/week-log', days: 3 } } });
      expect(await write('notes', undefined)).toBeNull();
      expect(JSON.parse(readFileSync(file, 'utf8')).plugins).toEqual({ 'week-log': { path: '~/week-log', days: 3 } });

      // The atomic write's temporary file cannot be made where a folder has its name.
      mkdirSync(`${file}.tmp`);
      expect(await write('notes', { path: '~/notes' })).toMatch(/^Could not write settings\.json: /);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});
