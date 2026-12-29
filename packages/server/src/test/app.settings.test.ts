import { zohoPlugin } from '@volant/plugin-zoho';
import { BUILT_IN_HARNESSES } from './harnesses.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS, writeSourcePlugin } from './sourcePlugins.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Exec } from '@volant/claude';
import { IFRAME, SNOOZED } from '@volant/shared/routes/extensionRoutes';
import { SET_UP_TAILSCALE } from '@volant/shared/routes/tailscaleRoutes';
import { SETTINGS_CHECK, SETTINGS_PROJECT_AUTO_START, PROJECT_MANAGER_SET, SETTINGS_READ, SETTINGS_SAVE, SETTINGS_SHAPE } from '@volant/shared/routes/settingsRoutes';
import { Store } from '../db/store.js';
import type { ExtensionRoute } from '@volant/shared/routes/extensionRoutes';
import type { SessionRunner } from '@volant/domain/contract/harness';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import { windowOf, windowsDir } from '../access/workspaces.js';
import { loadConfig } from '../settings/config.js';
import { postToServer } from '../lifecycle/client.js';
import { call } from '../lifecycle/http.js';
import { listenHttp } from '../routes/http.js';
import { declared } from '../routes/test/declared.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { gitBashRoot, reportBody } from '../sessions/report.js';
import { openStream, tempHome, until } from './helpers.js';
import type { ServerApp } from '../lifecycle/serve.js';
import type { Reply } from '../routes/routeHandler.js';
import type { ServiceParts } from '../root.js';
import { useAppHome, routeOf, pageRoute, toggleSource, temp, closers, noCli, writeSettings, start, inProject, TEST_PROJECT, CHOSEN } from './appFixtures.js';
import { SEND } from '@volant/shared/routes/conversationRoutes';
import { AUTO_START_SET } from '@volant/shared/routes/listHeaderRoutes';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

// A Mac's host name ends in `.local`.
vi.mock('node:os', async (original) => ({ ...(await original<typeof import('node:os')>()), hostname: () => 'desk.local' }));

useAppHome();


/** The app's answer to an extension route, from the extension port unless `loopback` is false, held to the route's declaration. */
function extension(app: ServerApp, route: ExtensionRoute<unknown, unknown>, body: unknown = {}, loopback = true): Promise<Reply> {
  const handler = app.extensionRoutes?.find((one) => one.route === route);

  if (handler === undefined) {
    throw new Error(`The app does not serve ${route.path}.`);
  }

  return handler.answer(body, { loopback }).then((reply) => declared(route, reply));
}

describe('createServerApp', () => {
  describe('plugin reloads', () => {
    /** Import progress of the plugin modules writePlugin writes, which run in this process. */
    const progress = globalThis as unknown as { pluginGates?: Record<string, Promise<void>>; pluginStages?: Record<string, 'importing' | 'imported'> };

    /** Holds the import of the plugin named `name` at a top-level await until the function it returns is called. */
    function gate(name: string): () => void {
      let open = (): void => undefined;

      (progress.pluginGates ??= {})[name] = new Promise<void>((done) => (open = done));
      return () => open();
    }

    const stage = (name: string) => progress.pluginStages?.[name] ?? null;

    afterEach(() => {
      delete progress.pluginGates;
      delete progress.pluginStages;
    });

    /** A plugin module of `kind`, whose import waits at a gate() of its name and records its stage. */
    function writePlugin(name: string, kind: string): Record<string, { path: string }> {
      const stages = `(globalThis.pluginStages ??= {})[${JSON.stringify(name)}]`;
      writeSourcePlugin(
        join(temp.home, 'plugins', name),
        `${stages} = 'importing';\nawait globalThis.pluginGates?.[${JSON.stringify(name)}];\n${stages} = 'imported';\n` +
          `export default { kind: '${kind}', label: '${kind}', settings: { fields: [], parse: (options) => (typeof options.userId === 'string' ? { value: options, issues: [] } : { value: null, issues: [{ path: 'userId', text: 'must be set.' }] }) }, ` +
          `create: (name) => ({ name, keyOfBranch: () => null, context: async () => ({ context: '' }), poll: async () => ({ tickets: [] }) }) };`,
      );

      return { [name]: { path: `~/plugins/${name}` } };
    }

    const kinds = async (app: Awaited<ReturnType<typeof createServerApp>>) => ((await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { sourceKinds: string[] }).sourceKinds;
    const settingsError = (app: Awaited<ReturnType<typeof createServerApp>>) => (app.services.snapshot() as { errors: { settings: string | null } }).errors.settings;

    it('loads settings while a plugin is missing at startup, and puts it in force once it has been built', async () => {
      const value = inProject({ plugins: { later: { path: '~/plugins/later' } }, sources: { later: { userId: '1' } } });
      writeSettings(value);
      const app = await start();

      expect(settingsError(app)).toBeNull();
      expect(await kinds(app)).toEqual(['github', 'zoho']);
      writePlugin('later', 'later');
      // Vitest caches missing dynamic imports; Node retries them.
      vi.resetModules();
      expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: value })).toEqual({ status: 200, body: { issues: [] } });
      const read = (await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { settings: { version: string }; configDir: string };
      expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value, version: read.settings.version, configDir: read.configDir })).toMatchObject({ status: 200, body: { saved: true } });
      await until(async () => (await kinds(app)).includes('later') ? true : null);
      expect(settingsError(app)).toBeNull();
    });

    it('keeps the plugins in force when the reloaded file is rejected', async () => {
      const forum = writePlugin('forum', 'forum');
      writeSettings({ plugins: forum, sources: { forum: { userId: '1' } } });
      const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
      closers.push(() => app.close());

      writeSettings({ plugins: {}, sources: { forum: { userId: '1' }, zoho: { kind: 'github' } } });
      await until(() => settingsError(app));

      expect(settingsError(app)).toContain('sources.zoho: zoho is a source kind');
      expect(await kinds(app)).toEqual(['github', 'zoho', 'forum']);
    });

    it('applies the newest file when a later change arrives while an earlier plugin is still importing', async () => {
      const slow = writePlugin('slow', 'slow');
      const fast = writePlugin('fast', 'fast');
      const release = gate('slow');
      writeSettings({});
      const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
      closers.push(() => app.close());

      writeSettings({ plugins: slow, sources: { slow: { userId: '1' } } });
      await until(() => (stage('slow') === 'importing' ? true : null));
      writeSettings({ plugins: fast, sources: { fast: { userId: '1' } } });
      await until(async () => ((await kinds(app)).includes('fast') ? true : null));
      release();
      await until(() => (stage('slow') === 'imported' ? true : null));
      // The earlier reload resumes once its import ends; a window of a few turns of the event loop shows it applies nothing.
      await new Promise((done) => setTimeout(done, 50));

      expect(await kinds(app)).toEqual(['github', 'zoho', 'fast']);
      expect((app.services.snapshot() as { sourceStates: { name: string }[] }).sourceStates.map((source) => source.name)).toEqual(['fast']);
    });

    it("applies only the newer file, and logs none of the older one's warnings, when the file changes as an earlier plugin import ends", async () => {
      const slow = writePlugin('slow', 'slow');
      const release = gate('slow');
      const logs: string[] = [];
      const triage = { description: 'Triage', kind: 'triage', template: 'Classify.' };
      writeSettings({ harnesses: CHOSEN });
      const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => logs.push(line), deps: { exec: noCli } });
      closers.push(() => app.close());
      const frames: string[] = [];
      const sources = () => (app.services.snapshot() as { sourceStates: { name: string }[] }).sourceStates.map((source) => source.name);

      app.conversation!(app.page!.opened(), (frame) => frames.push(frame));
      writeSettings({ harnesses: CHOSEN, plugins: slow, sources: { slow: { userId: '1' } }, playbooks: { 'dev:triage': { ...triage, autoStart: true } } });
      await until(() => (stage('slow') === 'importing' ? true : null));
      // The next file names no plugin; its own reload waits for the watcher's quiet time, so the first one's import ends before it.
      writeSettings({ harnesses: CHOSEN, playbooks: { 'dev:triage': triage } });
      release();
      await until(() => (stage('slow') === 'imported' ? true : null));
      await until(() => (frames.some((frame) => frame.includes('\nevent: settings-reloaded\n')) ? true : null));
      // A window of a few turns of the event loop shows that no other reload applies.
      await new Promise((done) => setTimeout(done, 400));

      expect(frames.filter((frame) => frame.includes('\nevent: settings-reloaded\n'))).toHaveLength(1);
      expect(await kinds(app)).toEqual(['github', 'zoho']);
      expect(sources()).toEqual([]);
      expect(logs.filter((line) => line.startsWith('settings: '))).toEqual([]);
    });

    it("saves a draft that adds a plugin without importing it, and answers once the save put the plugin in force", async () => {
      const slow = writePlugin('slow', 'slow');
      const release = gate('slow');
      writeSettings({ harnesses: CHOSEN });
      const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
      closers.push(() => app.close());
      const version = ((await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { settings: { version: string } }).settings.version;
      let answered = false;

      expect(stage('slow')).toBeNull();
      const saving = routeOf(app, '/v1/conversation/page-settings-save')({ value: inProject({ harnesses: CHOSEN, plugins: slow }), version }).then((reply) => ((answered = true), reply));
      // The check imported nothing; the save's activation imports it, and the answer waits for it.
      await until(() => (stage('slow') === 'importing' ? true : null));
      expect(answered).toBe(false);
      release();

      expect(await saving).toMatchObject({ status: 200, body: { saved: true } });
      expect(await kinds(app)).toEqual(['github', 'zoho', 'slow']);
    });
  });

  it('reads, reloads and writes settings and playbooks in a configDir outside the Volant Code folder', async () => {
    const configDir = join(temp.home, 'repo', 'volant');
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify(inProject({ sources: { zoho: { orgId: '1' } } })));
    writeSettings({});
    const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, configDir, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());

    expect((app.services.snapshot() as { sourceStates: unknown }).sourceStates).toEqual([{ name: 'zoho', project: 'p', kind: 'zoho', label: 'Zoho Desk', icon: zohoPlugin.icon, enabled: false }]);
    expect((app.services.snapshot() as { configDir: string }).configDir).toBe(configDir);

    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify(inProject({ sources: { zoho: { orgId: '1' } }, playbooks: { 'dev:develop': { description: 'Build it', template: 'Build.' } } })),
    );
    await until(() => ((app.services.snapshot() as { playbooks: unknown[] }).playbooks.length === 1 ? true : null));

    expect(await toggleSource(app, { name: 'zoho', kind: 'zoho', enabled: true })).toEqual({ status: 200, body: { done: true } });
    expect((app.services.snapshot() as { sourceStates: unknown }).sourceStates).toEqual([{ name: 'zoho', project: 'p', kind: 'zoho', label: 'Zoho Desk', icon: zohoPlugin.icon, enabled: true }]);
    expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'))).toEqual({});
  });

  it("keeps a project's auto-start in the database for the list header's switch and Settings', leaving settings.json as it is", async () => {
    writeSettings({ harnesses: CHOSEN, projects: { [TEST_PROJECT.key]: { name: TEST_PROJECT.name } } });
    const app = await start();
    const shown = () => (app.services.snapshot() as Snapshot).autoStart;
    const text = () => readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8');
    const before = text();
    const kept = async () => ((await routeOf(app, SETTINGS_READ.path)({ shape: SETTINGS_SHAPE })).body as { autoStart: unknown }).autoStart;

    expect([shown(), await kept()]).toEqual([true, { [TEST_PROJECT.key]: true }]);
    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 200, body: { done: true } });
    expect(await kept()).toEqual({ [TEST_PROJECT.key]: false });
    await until(() => (shown() === false ? true : null));

    expect(await routeOf(app, SETTINGS_PROJECT_AUTO_START.path)({ project: TEST_PROJECT.key, enabled: true })).toEqual({ status: 200, body: { done: true } });
    expect(await kept()).toEqual({ [TEST_PROJECT.key]: true });
    await until(() => (shown() ? true : null));
    expect(await routeOf(app, SETTINGS_PROJECT_AUTO_START.path)({ project: 'gone', enabled: true })).toEqual({ status: 409, body: { error: 'This environment does not run the project gone.' } });
    expect(text()).toBe(before);
  });

  it("copies the auto-start an earlier version kept in settings.json from the first file it accepts, and then never again", async () => {
    const file = { harnesses: CHOSEN, projects: { [TEST_PROJECT.key]: { name: TEST_PROJECT.name, autoStart: false } } };

    // A file refused at the start is repaired while the server runs.
    writeSettings({ ...file, sessions: { concurrency: 99 } });
    const app = await start();
    const atReload: boolean[] = [];

    app.services.config.onReload(() => atReload.push(app.store.pageState.autoStart(TEST_PROJECT.key)));
    writeSettings(file);
    await until(() => (atReload.length > 0 ? true : null));
    expect(atReload[0]).toBe(false);

    app.store.pageState.setAutoStart(TEST_PROJECT.key, true);
    app.services.config.loadNow();
    expect(app.store.pageState.autoStart(TEST_PROJECT.key)).toBe(true);
  });

  it("turns a project's auto-start off once this environment takes the managing role from another, by its command or a file another environment wrote", async () => {
    const OTHER = 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b';
    const managed = (id: string) => ({ harnesses: CHOSEN, projects: { [TEST_PROJECT.key]: { name: TEST_PROJECT.name, managedBy: { id } } } });

    writeSettings(managed(OTHER));
    const app = await start();
    const self = app.store.environment.get()!.id;
    const kept = () => app.store.pageState.autoStart(TEST_PROJECT.key);
    const atReload: boolean[] = [];

    app.services.config.onReload(() => atReload.push(kept()));
    expect(await routeOf(app, PROJECT_MANAGER_SET.path)({ project: TEST_PROJECT.key, managedBy: { id: self } })).toMatchObject({ status: 200 });
    expect(atReload[0]).toBe(false);

    // It manages the project already, so the operator's choice stays.
    app.store.pageState.setAutoStart(TEST_PROJECT.key, true);
    app.services.config.loadNow();
    expect(kept()).toBe(true);

    writeSettings(managed(OTHER));
    app.services.config.loadNow();
    expect(kept()).toBe(true);
    writeSettings(managed(self));
    app.services.config.loadNow();
    expect(kept()).toBe(false);
  });

  it('copies the auto-start an earlier version kept in settings.json when the server starts', async () => {
    writeSettings({ harnesses: CHOSEN, projects: { [TEST_PROJECT.key]: { name: TEST_PROJECT.name, autoStart: false } } });
    expect((await start()).store.pageState.autoStart(TEST_PROJECT.key)).toBe(false);
  });

  it('writes the auto-start switch to sessions.autoStart while settings.json names no project', async () => {
    writeSettings({ harnesses: CHOSEN });
    const app = await start();
    const file = () => JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'));

    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 200, body: { done: true } });
    expect(file()).toEqual({ harnesses: CHOSEN, sessions: { autoStart: false } });
    await until(() => ((app.services.snapshot() as Snapshot).autoStart === false ? true : null));
  });

  it('refuses the auto-start switch while settings.json cannot be saved, and leaves the file as it was', async () => {
    writeSettings({});
    const app = await start();
    const text = '{ "sessions": { "concurrency": 99 } }';

    writeSettings(text);
    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 409, body: { error: 'sessions.concurrency must be a whole number from 1 to 10.' } });
    writeSettings('{ "sessions": ');
    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 409, body: { error: expect.stringMatching(/^settings\.json is not valid JSON: /) } });
    writeSettings('[]');
    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 409, body: { error: 'settings.json must contain a JSON object.' } });
    expect(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8')).toBe('[]');
    writeSettings({ sessions: 'off' });
    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 409, body: { error: 'sessions must be an object in settings.json.' } });
    expect(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8')).toBe('{"sessions":"off"}');
  });

  it('lists the URLs of tickets snoozed now, leaving out woken, unsnoozed and URL-less tickets', async () => {
    writeSettings({});
    const store = Store.open(join(temp.home, '.volant', 'volant.db'));
    const ticket = (sourceKey: string, url: string, snoozed: boolean, snoozedUntil: number | null) =>
      store.work.insertTicket({ project: 'p', source: 'github', sourceKey, ref: `#${sourceKey}`, repo: '', sourceId: null, title: 't', url, assigned: true, pool: false, snoozed, snoozedUntil, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

    ticket('1', 'https://github.com/o/r/issues/1', true, null);
    ticket('2', 'https://github.com/o/r/issues/2', true, 2000);
    ticket('3', 'https://github.com/o/r/issues/3', true, 1000);
    ticket('4', 'https://github.com/o/r/issues/4', false, null);
    ticket('5', '', true, null);
    store.close();

    const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, now: () => 1000 } });
    closers.push(() => app.close());

    expect(await extension(app, SNOOZED)).toEqual({ status: 200, body: { urls: ['https://github.com/o/r/issues/1', 'https://github.com/o/r/issues/2'] } });
  });

  it("answers the iframe check with web.iframeBrowser, naming the page's origins only on the extension port", async () => {
    writeSettings({ web: { iframeBrowser: true, port: 4321 } });
    const app = await start();

    expect(await extension(app, IFRAME)).toEqual({ status: 200, body: { enabled: true, origins: ['http://127.0.0.1:4321', 'http://localhost:4321'] } });
    expect(await extension(app, IFRAME, {}, false)).toEqual({ status: 200, body: { enabled: true } });
    app.attachPageUrl!(async () => 'http://127.0.0.1:5555/page/');
    expect(await extension(app, IFRAME)).toEqual({ status: 200, body: { enabled: true, origins: ['http://127.0.0.1:5555', 'http://localhost:5555'] } });
    app.attachPageUrl!(() => Promise.reject(new Error('not served')));
    expect(await extension(app, IFRAME)).toEqual({ status: 503, body: { error: "Could not read the address of the web page: Error: not served", enabled: false, origins: [] } });
  });

  it("names this computer's page at its tailnet name once Tailscale names it, and lets that page reach the installed extension", async () => {
    const tailscale: Exec = async (file, args, options) =>
      file.endsWith('tailscale') && args.join(' ') === 'status --json'
        ? { code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.', UserID: 1, TailscaleIPs: ['100.64.0.1'] }, User: { '1': { LoginName: 'alex@example.com' } } }), stderr: '', missing: false, timedOut: false }
        : noCli(file, args, options);
    const manifest = join(temp.home, '.volant', 'web', 'chrome', 'manifest.json');
    const logs: string[] = [];

    mkdirSync(join(manifest, '..'), { recursive: true });
    writeFileSync(manifest, JSON.stringify({ name: 'Volant Code', externally_connectable: { matches: ['http://127.0.0.1/*', 'http://localhost/*', 'https://old-name.example.ts.net/*'] } }));
    writeSettings({ web: { iframeBrowser: true, port: 4321, tailscale: true } });

    const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => logs.push(line), deps: { exec: tailscale } });

    closers.push(() => app.close());
    await vi.waitFor(async () => expect(await extension(app, IFRAME)).toEqual({ status: 200, body: { enabled: true, origins: ['http://127.0.0.1:4321', 'http://localhost:4321', 'https://desk.example.ts.net'] } }));
    // The earlier name gives way; the loopback entries stay.
    expect(JSON.parse(readFileSync(manifest, 'utf8'))).toEqual({ name: 'Volant Code', externally_connectable: { matches: ['http://127.0.0.1/*', 'http://localhost/*', 'https://desk.example.ts.net/*'] } });
    expect(logs).toContain('browser extension: lets https://desk.example.ts.net reach the extension; reload the extension in chrome://extensions');
  });

  it('serves the page to the tailnet, keeps the other settings and lets the devices in at once, from this computer only', async () => {
    const answer = (stdout: string) => ({ code: 0, stdout, stderr: '', missing: false, timedOut: false });
    const ran: string[] = [];
    let served = '{}';
    const tailscale: Exec = async (file, args, options) => {
      if (!file.endsWith('tailscale')) return noCli(file, args, options);
      if (args[0] === 'status') return answer(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.', UserID: 1 }, User: { '1': { LoginName: 'alex@example.com' } } }));
      if (args[1] === 'status') return answer(served);
      ran.push(args.join(' '));
      served = JSON.stringify({ Web: { 'desk.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4321' } } } } });
      return answer('');
    };

    writeSettings({ web: { port: 4321, focusMode: true } });

    const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: tailscale } });

    closers.push(() => app.close());
    app.attachPageUrl!(async () => 'http://127.0.0.1:4321/page/');

    const setUp = pageRoute(app.routes, SET_UP_TAILSCALE.path);

    expect(setUp.route.access).toMatchObject({ localOnly: true });
    expect(await setUp.answer({}, { key: 'page-1', remote: false })).toEqual({ status: 200, body: { address: 'https://desk.example.ts.net' } });
    expect(ran).toEqual(['serve --bg 4321']);
    expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8')).web).toEqual({ port: 4321, focusMode: true, tailscale: true });
    expect(app.page!.remote!()).toMatchObject({ hosts: ['desk.example.ts.net'], logins: ['alex@example.com'] });
    expect(await app.page!.unserved!()).toBeNull();
  });

  it("tells every page's Settings to read again when settings.json changes", async () => {
    writeSettings({});
    const app = await start();
    const pageFrames: string[] = [];

    app.conversation!(app.page!.opened(), (frame) => pageFrames.push(frame));
    writeSettings({ sessions: { concurrency: 3 } });
    await until(() => (pageFrames.some((frame) => frame.includes('\nevent: settings-reloaded\n')) ? true : null));
    // The page's view reads the settings again too.
    writeSettings({ sessions: { concurrency: 3 }, web: { focusMode: true } });
    await until(() => (pageFrames.some((frame) => frame.includes('\nevent: settings\n') && frame.includes('"focusMode":true')) ? true : null));
  });

  it("names this computer in a page's hello by its short host name", async () => {
    const app = await start();
    const frames: string[] = [];

    app.conversation!(app.page!.opened(), (frame) => frames.push(frame));
    expect(JSON.parse(/^data: (.*)$/m.exec(frames[0]!)![1]!)).toMatchObject({ type: 'hello', host: 'desk', build: 'Built from source · commit unknown (build unknown)' });
  });

  it("sends a page's views the web settings in its hello, and again as settings to an open stream when they change", async () => {
    writeSettings({ web: { focusMode: true } });
    const app = await start();
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    app.conversation!(app.page!.opened(), (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
    expect(frames[0]).toMatchObject({ type: 'hello', settings: { focusMode: true } });
    writeSettings({ web: { focusMode: false } });
    await until(() => (frames.some((frame) => frame.type === 'settings') ? true : null));
    expect(frames.find((frame) => frame.type === 'settings')).toMatchObject({ settings: { focusMode: false } });
  });

  it('reads, checks and saves settings.json with its playbooks for the Settings window, refusing a stale version', async () => {
    writeSettings({ harnesses: CHOSEN });
    const app = await start();
    const playbook = { description: 'Build it', reports: ['done'], template: 'Build {{ticket.title}}.' };
    const read = async () => (await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { settings: { version: string | null; value: unknown }; sourceKinds: string[]; inUse: Record<string, number> };
    const file = () => JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'));

    const first = await read();

    expect(first.settings.value).toEqual({ harnesses: CHOSEN });
    expect('playbooks' in first).toBe(false);
    expect(first.sourceKinds).toEqual(['github', 'zoho']);
    expect((first as unknown as { sourceLabels: unknown }).sourceLabels).toEqual({ github: 'GitHub', zoho: 'Zoho Desk' });
    expect(first.inUse).toEqual({});
    expect((first as unknown as { configDir: string }).configDir).toBe(join(temp.home, '.volant'));

    expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: { sessions: { concurrency: 11 } } })).toEqual({ status: 200, body: { issues: [{ path: 'sessions.concurrency', message: 'sessions.concurrency must be a whole number from 1 to 10.', scope: 'file' }] } });
    expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: inProject({ playbooks: { 'dev:develop': { ...playbook, template: '{{nope}}' } } }) })).toEqual({
      status: 200,
      body: { issues: [{ path: 'playbooks.dev:develop.template', message: 'playbooks.dev:develop: Unknown template variable: nope.', scope: 'playbook' }] },
    });
    expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: inProject({ playbooks: { 'dev:develop': playbook } }) })).toEqual({ status: 200, body: { issues: [] } });
    expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: inProject({ playbooks: { 'dev:develop': { ...playbook, returnOf: ['dev:develop'] } } }) })).toEqual({
      status: 200,
      body: { issues: [{ path: 'playbooks.dev:develop.returnOf', message: 'playbooks.dev:develop: returnOf must list other playbook names, not dev:develop.', scope: 'playbook' }] },
    });
    expect(await routeOf(app, '/v1/conversation/page-settings-check')({})).toEqual({ status: 400, body: { error: 'Expected {settings, shape?}.', code: 'invalid-input' } });

    const value = inProject({ sessions: { concurrency: 3 }, playbooks: { 'dev:develop': playbook } });

    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value, version: 'stale' })).toEqual({ status: 409, body: { errors: ['settings.json changed on disk after Settings read it. Discard your changes to load the changed file.'] } });
    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value: { ...value, playbooks: { 'dev:develop': { ...playbook, projectKey: TEST_PROJECT.key, reports: ['nope'] } } }, version: first.settings.version })).toMatchObject({ status: 409 });
    expect(file()).toEqual({ harnesses: CHOSEN });
    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value, version: first.settings.version })).toEqual({ status: 200, body: { saved: true, version: (await read()).settings.version ?? 'unread' } });
    expect(file()).toEqual(value);
    await until(() => ((app.services.snapshot() as { playbooks: { name: string }[] }).playbooks.some((entry) => entry.name === 'dev:develop') ? true : null));

    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ version: null })).toEqual({ status: 400, body: { error: 'Expected {value, version, shape?}.', code: 'invalid-input' } });
    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value: {}, version: null, configDir: 'D:/old' })).toEqual({
      status: 409,
      body: { errors: [`The config folder is now ${join(temp.home, '.volant')}, not D:/old. Settings will read the new folder. Make your change after Settings has read the folder.`] },
    });
    expect(app.routes.find((one) => one.route.path === '/config/delete')).toBeUndefined();
    // The Settings routes are page commands only.
    for (const path of ['/config/read', '/config/check', '/config/save']) {
      expect(app.routes.find((one) => one.route.path === path)).toBeUndefined();
    }
    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ pageKey: 'page-1', opId: 'o', value: {}, version: 'stale' })).toMatchObject({ status: 409 });
  });

  it("names this environment's ID, its icon and its project in the page stream's hello, and the icon in the ping", async () => {
    writeSettings({ projects: { 'acme-storefront': { name: 'ACME Storefront' } } });
    const app = await start();
    let hello: { environment?: string; icon?: string; header?: { project?: unknown } } | null = null;
    const http = await listenHttp({
      identity: { server: 'volant', protocol: 1, version: 't', pid: 1 },
      onShutdown: () => {},
      routes: app.routes,
      page: app.page!,
      conversation: (one, write) => app.conversation!(one, write),
      windowClosed: (one) => app.windowClosed!(one),
    });

    closers.push(() => http.close());
    expect(JSON.parse(await (await fetch(`http://127.0.0.1:${http.port}/page/ping`)).text())).toMatchObject({ icon: ({ win32: 'windows', darwin: 'apple', linux: 'linux' } as Record<string, string>)[process.platform] ?? 'monitor' });
    app.store.environment.setIcon('server');

    const link = new URL(JSON.parse((await call(http.port, 'POST', '/page/link', http.token))!.body as string).url);
    const signIn = await fetch(`http://127.0.0.1:${http.port}${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = String(signIn.headers.get('set-cookie')).split(';')[0]!;
    const stream = await openStream(http.port, '/v1/conversation/events?page=1', { Cookie: cookie }, (event, data) => {
      if (event === 'hello') hello = JSON.parse(data) as typeof hello;
    });

    closers.push(() => stream?.close());
    await until(() => hello);
    expect(hello!.environment).toBe(app.store.environment.get()?.id);
    expect(hello!.environment).toMatch(/^[0-9a-f-]{36}$/);
    expect(hello!.icon).toBe('server');
    expect(JSON.parse(await (await fetch(`http://127.0.0.1:${http.port}/page/ping`)).text())).toMatchObject({ icon: 'server' });
    expect(hello!.header?.project).toEqual({ key: 'acme-storefront', name: 'ACME Storefront', managedBy: null });
  });

  it("answers the page's Settings routes over HTTP with the server's own handlers, for the page that owns its key", async () => {
    writeSettings({});
    const app = await start();
    let key = '';
    const http = await listenHttp({
      identity: { server: 'volant', protocol: 1, version: 't', pid: 1 },
      onShutdown: () => {},
      routes: app.routes,
      page: { ...app.page!, opened: (...args) => (key = app.page!.opened(...args)) },
      conversation: (one, write) => app.conversation!(one, write),
      windowClosed: (one) => app.windowClosed!(one),
    });

    closers.push(() => http.close());

    const link = new URL(JSON.parse((await call(http.port, 'POST', '/page/link', http.token))!.body as string).url);
    const signIn = await fetch(`http://127.0.0.1:${http.port}${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = String(signIn.headers.get('set-cookie')).split(';')[0]!;
    const stream = await openStream(http.port, '/v1/conversation/events?page=1', { Cookie: cookie });

    closers.push(() => stream?.close());
    await until(() => (key !== '' ? true : null));

    const post = async (path: string, body: Record<string, unknown>) => {
      const answer = await fetch(`http://127.0.0.1:${http.port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${http.port}`, Cookie: cookie }, body: JSON.stringify({ pageKey: key, opId: 'o1', shape: SETTINGS_SHAPE, ...body }) });

      return declared(app.routes!.find((one) => one.route.path === path)!.route, { status: answer.status, body: (await answer.json()) as Record<string, unknown> });
    };
    const read = await post(SETTINGS_READ.path, {});
    const config = SETTINGS_READ.response.parse(read.body);

    expect(read.status).toBe(200);
    expect(config).toMatchObject({ value: { settings: { value: {} }, configDir: join(temp.home, '.volant') } });

    const version = 'value' in config ? config.value.settings.version : null;

    expect(await post(SETTINGS_CHECK.path, { settings: { sessions: { concurrency: 11 } } })).toMatchObject({ status: 200, body: { issues: [{ path: 'sessions.concurrency', scope: 'file' }] } });
    expect(await post(SETTINGS_SAVE.path, { value: { sessions: { concurrency: 3 } }, version })).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'))).toEqual({ sessions: { concurrency: 3 } });
    expect(await post(SETTINGS_SAVE.path, { value: {}, version: 'stale' })).toMatchObject({ status: 409, body: { errors: [expect.stringContaining('changed on disk')] } });
  });

  it('does not serve removed voice and display commands', async () => {
    writeSettings({});
    const app = await start();

    for (const route of ['/v1/conversation/brief-replies', '/v1/conversation/personas', '/v1/conversation/persona', '/v1/conversation/speak-replies', '/v1/conversation/stop-speaking', '/v1/conversation/replay', '/v1/conversation/mic', '/v1/conversation/mic-timing', '/v1/conversation/composer', '/v1/conversation/page-voice-enroll', '/v1/conversation/page-voice-computer']) {
      expect(app.routes.find((one) => one.route.path === route)).toBeUndefined();
    }

    expect(app.routes?.some((one) => one.route.path === SEND.path)).toBe(true);
  });

  it('filters remote SETTINGS_READ, refuses disallowed keys on remote check/save, never resolves remote plugins, and preserves local-only keys when saving {}', async () => {
    // Include valid local-only keys plus extra/unknown keys on disk to prove read filters them out and check/save never leak or erase them.
    writeSettings({
      sessions: { nodePath: 'node', concurrency: 2 },
      web: { port: 47616, tailscale: false, iframeBrowser: false, bind: '127.0.0.1' },
      hooks: { preStart: 'echo hi' },
      remote: { secret: 'local-only' },
      extra: 'keep-local',
    });
    const app = await start();
    const readRoute = pageRoute(app.routes, SETTINGS_READ.path);
    const checkRoute = pageRoute(app.routes, SETTINGS_CHECK.path);
    const saveRoute = pageRoute(app.routes, SETTINGS_SAVE.path);

    // 1. Remote SETTINGS_READ omits hooks, remote, plugins, web.bind, web.port, web.tailscale, sessions.nodePath, and unknown keys.
    const remoteRead = await readRoute.answer({}, { key: 'page-2', remote: true });

    expect(remoteRead.status).toBe(200);
    expect((remoteRead.body as { settings: { value: unknown } }).settings.value).toEqual({
      sessions: { concurrency: 2 },
      web: { iframeBrowser: false },
    });

    // Local SETTINGS_READ still returns the full file.
    const localRead = await readRoute.answer({}, { key: 'page-1', remote: false });

    expect((localRead.body as { settings: { value: Record<string, unknown> } }).settings.value).toMatchObject({
      hooks: { preStart: 'echo hi' },
      remote: { secret: 'local-only' },
      extra: 'keep-local',
    });

    // 2. Remote SETTINGS_CHECK refuses any non-allowlisted key (including plugins, hooks, remote, web.bind, web.port, web.tailscale, sessions.nodePath, unknown keys, or non-object scoped sections) with 403 local-only.
    const disallowedDrafts: unknown[] = [
      { plugins: { evil: { path: '~/evil' } } },
      { hooks: { preStart: 'pwn' } },
      { remote: { secret: 'x' } },
      { unknownKey: true },
      { web: { port: 1234 } },
      { web: { bind: '0.0.0.0' } },
      { web: { tailscale: true } },
      { web: 'not-an-object' },
      { sessions: { other: true } },
      { sessions: { nodePath: '/custom/node' } },
      { sessions: 'not-an-object' },
    ];

    for (const settings of disallowedDrafts) {
      expect(await checkRoute.answer({ settings }, { key: 'page-2', remote: true })).toEqual({
        status: 403,
        body: { error: 'You can do this only from the page on the computer that runs Volant Code.', code: 'local-only' },
      });
    }

    // 3. Remote SETTINGS_SAVE preserves all local-only keys on disk even when saving `{}` or editing allowed keys.
    // Use a valid settings file with local-only keys (port, tailscale, nodePath) so saveSettings writes it cleanly.
    writeSettings({
      sessions: { nodePath: 'node', concurrency: 2 },
      web: { port: 47616, tailscale: false, iframeBrowser: false },
    });
    const readClean = await readRoute.answer({}, { key: 'page-2', remote: true });
    const version1 = (readClean.body as { settings: { version: string } }).settings.version;

    // Allowed remote check succeeds on an allowlisted draft.
    expect(await checkRoute.answer({ settings: { sessions: { concurrency: 4 }, web: { iframeBrowser: true } } }, { key: 'page-2', remote: true })).toEqual({
      status: 200,
      body: { issues: [] },
    });

    // Allowed remote save updates only allowlisted keys while preserving local-only keys on disk.
    const saved1 = await saveRoute.answer(
      { value: { sessions: { concurrency: 4 }, web: { iframeBrowser: true } }, version: version1 },
      { key: 'page-2', remote: true },
    );

    expect(saved1).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'))).toEqual({
      sessions: { nodePath: 'node', concurrency: 4 },
      web: { port: 47616, tailscale: false, iframeBrowser: true },
    });

    // Saving `{}` from a paired device preserves every local-only key (never erases web.port, web.tailscale, sessions.nodePath).
    const version2 = (saved1.body as { version: string }).version;
    const savedEmpty = await saveRoute.answer({ value: {}, version: version2 }, { key: 'page-2', remote: true });

    expect(savedEmpty).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'))).toEqual({
      sessions: { nodePath: 'node' },
      web: { port: 47616, tailscale: false },
    });

    // Remote save with any disallowed key is refused with 403 local-only.
    const version3 = (savedEmpty.body as { version: string }).version;

    for (const value of disallowedDrafts) {
      expect(await saveRoute.answer({ value, version: version3 }, { key: 'page-2', remote: true })).toEqual({
        status: 403,
        body: { error: 'You can do this only from the page on the computer that runs Volant Code.', code: 'local-only' },
      });
    }
  });
});
