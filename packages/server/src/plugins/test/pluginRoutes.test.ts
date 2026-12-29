import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { PLUGIN_CALL } from '@volant/shared/routes/pluginRoutes';
import { PLUGIN_ENABLE, PLUGIN_INDEX, PLUGIN_REPOSITORIES, PLUGIN_REPOSITORY_ADD, PLUGIN_REPOSITORY_REMOVE, PLUGIN_INSPECT, PLUGIN_LINK, PLUGIN_RELEASE_INSPECT, PLUGIN_RELEASE_INSTALL, PLUGIN_RELOAD, PLUGIN_SECRET, PLUGIN_SOURCE, PLUGIN_UPDATES, SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE, SETTINGS_SHAPE } from '@volant/shared/routes/settingsRoutes';
import { closers, noCli, routeOf, start, temp, useAppHome, writeSettings } from '../../test/appFixtures.js';
import { fakeGh, indexEntry, pluginRelease } from './ghRelease.js';
import { pluginSecrets } from '../pluginSecrets.js';
import { inspectFolder, linkFolder, pluginWorkItems } from '../pluginRoutes.js';

useAppHome();

/** Week log, the fixture plugin, in the test home's `~/plugins/week-log`, with `days`. */
async function weekLog(days: number) {
  cpSync(join(import.meta.dirname, 'fixtures', 'week-log'), join(temp.home, 'plugins', 'week-log'), { recursive: true });
  writeSettings({ plugins: { 'week-log': { path: '~/plugins/week-log', days }, notes: { path: '~/plugins/notes' } } });
  const logs: string[] = [];
  const app = await start((line) => logs.push(line));
  const page = app.page!.opened();
  const frames: string[] = [];
  const stream = app.conversation!(page, (frame) => frames.push(frame))!;

  closers.push(() => {
    stream.close();
    app.windowClosed!(page);
  });

  const hello = frames.find((frame) => frame.includes('event: hello\n'))!;

  return { app, key: page, logs, frames, hello: JSON.parse(hello.slice(hello.indexOf('data: ') + 6)) as Record<string, unknown> };
}

it("loads Week log from its folder, lists it in Settings and in hello, serves its page module and runs its route", async () => {
  const { app, key, logs, hello } = await weekLog(3);

  expect(logs).toContain('plugins: week-log: lists 3 days');
  // A plugin whose folder is missing shows its problem on itself alone.
  const page = readFileSync(join(import.meta.dirname, 'fixtures', 'week-log', 'page.mjs'));
  const hash = createHash('sha256').update(page).digest('hex').slice(0, 16);

  expect(hello['plugins']).toEqual([{ id: 'week-log', name: 'Week log', native: { hash, app: { icon: { codicon: 'calendar' } } } }]);
  expect(await routeOf(app, '/v1/conversation/page-settings-read')({})).toMatchObject({ status: 200, body: { plugins: [
    { id: 'week-log', name: 'Week log', version: '1.0.0', off: false, adds: ['Page module page.mjs', 'App'], problem: null, fields: [expect.objectContaining({ key: 'days', label: 'Days to show' })] },
    { id: 'notes', name: 'notes', version: '', off: false, adds: [], problem: 'the plugin\'s folder ~/plugins/notes is missing.', fields: [] },
  ] } });

  const call = (body: unknown) => routeOf(app, PLUGIN_CALL.path)(body, { key, remote: false });

  expect(await call({ plugin: 'week-log', route: 'summary', input: {} })).toEqual({ status: 200, body: { value: { days: 3, items: [] } } });
  expect(await call({ plugin: 'week-log', route: 'other' })).toEqual({ status: 409, body: { error: 'The plugin week-log has no route other.' } });
  expect(await call({ plugin: 'notes', route: 'summary' })).toEqual({ status: 409, body: { error: 'The plugin notes is not running on this environment.' } });

  // Only the declared page module, by its plugin's ID: not the manifest or the server module beside it, nor a plugin with no page module.
  expect(app.page!.asset('plugin/week-log.mjs')).toEqual({ mime: 'text/javascript; charset=utf-8', body: page });
  for (const name of ['plugin/week-log/server.mjs', 'plugin/week-log/volant-plugin.json', 'plugin/notes.mjs', 'plugin/Week-log.mjs']) {
    expect(app.page!.asset(name)).toBeNull();
  }
  // A rebuild on disk is served only once the registry reads it again, under its new hash.
  writeFileSync(join(temp.home, 'plugins', 'week-log', 'page.mjs'), 'export default () => ({});\n');
  expect(app.page!.asset('plugin/week-log.mjs')).toEqual({ mime: 'text/javascript; charset=utf-8', body: page });
});

it("gives a plugin the work items of the page's projects, each with its group, its current session and its web links", () => {
  const ticket = (project: string, url: string, snoozed = false) => ({ project, ref: '#7', url, snoozed, title: 'Ticket title' });
  const session = (harness: string, state: string) => ({ harness, state });
  const item = (id: number, project: string, extra: Record<string, unknown>) => ({ id, name: null, status: 'running', playbook: 'dev:fix', createdAt: 10, doneAt: null, sessions: [], links: [], ticket: ticket(project, 'https://example.test/7'), ...extra });
  const snapshot = {
    workItems: [
      item(1, 'acme', { status: 'done', doneAt: 50, name: 'Renamed', sessions: [session('claude', 'idle'), session('codex', 'ended')], links: [{ label: 'PR 9', target: 'https://example.test/pr/9' }, { label: 'notes', target: 'D:/notes.md' }] }),
      item(2, 'acme', { status: 'unstarted', ticket: ticket('acme', '', true), playbook: null }),
      item(3, 'other', {}),
    ],
  } as never;

  expect(pluginWorkItems(snapshot, ['acme'])).toEqual([
    { id: 1, title: 'Renamed', project: 'acme', group: 'done', ticket: { ref: '#7', url: 'https://example.test/7' }, playbook: 'dev:fix', links: [{ label: 'PR 9', url: 'https://example.test/pr/9' }], session: { harness: 'codex', state: 'ended' }, createdAt: 10, doneAt: 50 },
    { id: 2, title: 'Ticket title', project: 'acme', group: 'snoozed', ticket: null, playbook: null, links: [], session: null, createdAt: 10, doneAt: null },
  ]);
});

it("Reload imports Week log's rebuilt server module, without a restart, and its route answers from the new build", async () => {
  const { app, key, logs } = await weekLog(3);
  const file = join(temp.home, 'plugins', 'week-log', 'server.mjs');
  const call = () => routeOf(app, PLUGIN_CALL.path)({ plugin: 'week-log', route: 'summary', input: {} }, { key, remote: false });

  writeFileSync(file, readFileSync(file, 'utf8').replace('return { days, items', 'return { rebuilt: true, days, items'));
  utimesSync(file, new Date(), new Date(Date.now() + 60_000));

  expect(await call()).toEqual({ status: 200, body: { value: { days: 3, items: [] } } });
  expect(await routeOf(app, PLUGIN_RELOAD.path)({}, { key, remote: false })).toMatchObject({ status: 200, body: { plugins: [expect.objectContaining({ id: 'week-log', problem: null }), expect.objectContaining({ id: 'notes' })] } });
  expect(await call()).toEqual({ status: 200, body: { value: { rebuilt: true, days: 3, items: [] } } });
  // The old instance stopped and the new build's made, once each.
  expect(logs.filter((line) => line === 'plugins: week-log: lists 3 days')).toHaveLength(2);
});

it("serves no page module for a plugin whose keys do not check, and names why in hello", async () => {
  const { app, key, frames } = await weekLog(3);

  writeSettings({ plugins: { 'week-log': { path: '~/plugins/week-log', days: 'many' } } });
  await routeOf(app, PLUGIN_RELOAD.path)({}, { key, remote: false });

  const told = frames.filter((frame) => frame.includes('event: plugins\n')).at(-1)!;
  const slots = (JSON.parse(told.slice(told.indexOf('data: ') + 6)) as { plugins: unknown[] }).plugins;

  expect(slots).toEqual([{ id: 'week-log', name: 'Week log', native: expect.objectContaining({ hash: expect.any(String) }), problem: expect.stringContaining('days') }]);
  expect(app.page!.asset('plugin/week-log.mjs')).toBeNull();
});

it("turns Week log off: its app, its page module and its routes are gone, and Settings lists it off", async () => {
  const { app, key, frames } = await weekLog(3);

  writeSettings({ plugins: { 'week-log': { path: '~/plugins/week-log', days: 3, off: true } } });
  expect(await routeOf(app, PLUGIN_RELOAD.path)({}, { key, remote: false })).toMatchObject({ status: 200, body: { plugins: [expect.objectContaining({ id: 'week-log', off: true, problem: null })], problem: null } });

  const told = frames.filter((frame) => frame.includes('event: plugins\n')).at(-1)!;
  expect(told).toContain('"plugins":[{"id":"week-log","name":"Week log","native":{"hash":null,"off":true,"app":{"icon":{"codicon":"calendar"}}}}]');
  expect(app.page!.asset('plugin/week-log.mjs')).toBeNull();
  expect(await routeOf(app, PLUGIN_CALL.path)({ plugin: 'week-log', route: 'summary', input: {} }, { key, remote: false })).toEqual({ status: 409, body: { error: 'The plugin week-log is not running on this environment.' } });
});

/** A home with a plugin folder inside it and one outside it, each holding Week log's manifest. */
function folders() {
  const root = mkdtempSync(join(tmpdir(), 'plugin-folders-'));
  const home = join(root, 'home');
  const inside = join(home, 'code', 'week-log');
  const outside = join(root, 'elsewhere', 'week-log');

  for (const folder of [inside, outside]) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'volant-plugin.json'), JSON.stringify({ id: 'week-log', name: 'Week log', version: '1.0.0', server: 'server.mjs', fields: [{ key: 'days', label: 'Days', type: 'integer' }] }));
  }

  closers.push(() => rmSync(root, { recursive: true, force: true }));
  return { home, inside, outside };
}

it('inspects a folder as data: the plugin as Settings lists it and the path settings.json names it by, linking one outside the home folder', () => {
  const { home, inside, outside } = folders();
  const plugin = { id: 'week-log', name: 'Week log', version: '1.0.0', off: false, adds: ['Server module server.mjs'], problem: null, fields: [{ key: 'days', label: 'Days', type: 'integer' }] };

  expect(inspectFolder(home, inside)).toEqual({ plugin, path: '~/code/week-log', link: false });
  expect(inspectFolder(home, '~/code/week-log')).toEqual({ plugin, path: '~/code/week-log', link: false });
  expect(inspectFolder(home, outside)).toEqual({ plugin, path: '~/volant-plugins/week-log', link: true });
  expect(inspectFolder(home, 'code/week-log')).toEqual({ error: "Type the full path of the plugin's folder, or a path that starts with ~." });
  expect(inspectFolder(home, join(home, 'none'))).toEqual({ error: `The plugin's folder ${join(home, 'none')} is missing.` });
});

it('links ~/volant-plugins/<id> to a folder outside the home folder, keeps a link that leads there, and refuses a name another folder takes', () => {
  const { home, inside, outside } = folders();

  expect(linkFolder(home, outside, 'week-log')).toEqual({ path: '~/volant-plugins/week-log' });
  expect(realpathSync(join(home, 'volant-plugins', 'week-log'))).toBe(realpathSync(outside));
  expect(linkFolder(home, outside, 'week-log')).toEqual({ path: '~/volant-plugins/week-log' });
  expect(linkFolder(home, inside, 'week-log')).toEqual({ error: '~/volant-plugins/week-log is another folder. Move or rename that folder, or add the plugin from that folder.' });
  expect(inspectFolder(home, inside)).toMatchObject({ link: false });
  expect(linkFolder(home, outside, '../evil')).toEqual({ error: 'Name the plugin folder by its full path, and the plugin by its ID.' });

  // Once the name is taken by another folder, inspecting a folder outside the home folder says so before Add.
  rmSync(join(home, 'volant-plugins', 'week-log'), { recursive: true, force: true });
  mkdirSync(join(home, 'volant-plugins', 'week-log'));
  expect(inspectFolder(home, outside)).toEqual({ error: '~/volant-plugins/week-log is another folder. Move or rename that folder, or add the plugin from that folder.' });
});

/** Week log's fixture files as its release zip holds them, with `server` in place of its server module. */
function weekLogFiles(server?: string): Record<string, string> {
  const fixture = join(import.meta.dirname, 'fixtures', 'week-log');
  const read = (path: string): string => readFileSync(join(fixture, path), 'utf8');

  return { 'volant-plugin.json': read('volant-plugin.json'), 'server.mjs': server ?? read('server.mjs'), 'page.mjs': read('page.mjs') };
}

it('installs Week log from a GitHub release and turns it on, restores it where an update fails to start, and deletes it once a save drops its pin', async () => {
  const repo = { full: 'octo/volant-week-log', id: 812345678, description: 'Shows done work.', license: 'MIT', releases: [pluginRelease('week-log', 'v1.0.0', weekLogFiles())] };

  writeSettings({});

  const app = await start(undefined, fakeGh([repo], noCli));
  const key = app.page!.opened();
  const post = (path: string, body: unknown) => routeOf(app, path)(body, { key, remote: false });
  const install = async (): Promise<unknown> => {
    const inspected = (await post(PLUGIN_RELEASE_INSPECT.path, { repository: 'https://github.com/octo/volant-week-log' })) as { body: { token: string } };

    return post(PLUGIN_RELEASE_INSTALL.path, { token: inspected.body.token });
  };
  const summary = () => post(PLUGIN_CALL.path, { plugin: 'week-log', route: 'summary', input: {} });

  expect(await post(PLUGIN_RELEASE_INSPECT.path, { repository: 'octo/volant-week-log' })).toMatchObject({
    status: 200,
    body: { plugin: { id: 'week-log', name: 'Week log', version: '1.0.0', adds: ['Server module server.mjs', 'Page module page.mjs', 'App'] }, owner: 'octo', description: 'Shows done work.', publishedAt: '2026-12-01T00:00:00Z', license: 'MIT', tag: 'v1.0.0', installed: null, listed: false, scan: null, reports: null },
  });
  expect(await install()).toEqual({ status: 200, body: { done: true, message: 'v1.0.0 is on.', others: [] } });
  expect(await post(SETTINGS_READ.path, {})).toMatchObject({ body: { plugins: [{ id: 'week-log', problem: null, release: { tag: 'v1.0.0', installed: true, source: 'release', development: false, changed: false, pinTag: 'v1.0.0', current: true, repoId: 812345678, listed: false, scan: null, owner: 'octo', publishedAt: '2026-12-01T00:00:00Z', license: 'MIT', description: 'Shows done work.' } }] } });
  expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8')).plugins['week-log'].release).toMatchObject({ repository: 'https://github.com/octo/volant-week-log', repoId: 812345678, tag: 'v1.0.0' });
  expect(await summary()).toEqual({ status: 200, body: { value: { days: 7, items: [] } } });

  repo.releases.push(pluginRelease('week-log', 'v1.1.0', weekLogFiles("export default { create() { throw new Error('boom'); } };")));
  expect(await install()).toMatchObject({ status: 200, body: { done: false, message: 'Could not start v1.1.0: The plugin\'s create function failed: boom. v1.0.0 was restored and is running.' } });
  expect(await summary()).toEqual({ status: 200, body: { value: { days: 7, items: [] } } });
  // Without a development folder there is no other source to use.
  expect(await post(PLUGIN_SOURCE.path, { id: 'week-log', source: 'development' })).toMatchObject({ status: 200, body: { problem: 'settings.json has no development folder for the plugin.' } });
  expect(await post(PLUGIN_SOURCE.path, { id: 'week-log', source: 'release' })).toMatchObject({ status: 200, body: { problem: null } });
  // The update check reads the latest release against the one installed here.
  expect(await post(PLUGIN_UPDATES.path, { id: 'week-log' })).toEqual({ status: 200, body: { updates: [{ id: 'week-log', latest: 'v1.1.0', note: null }] } });

  // An entry the parser leaves out for a malformed pin is not a removal, so its install stays.
  const pinned = JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'));

  writeFileSync(join(temp.home, '.volant', 'settings.json'), JSON.stringify({ ...pinned, plugins: { 'week-log': { release: { ...pinned.plugins['week-log'].release, sha256: 'typo' } } } }));
  await post(PLUGIN_RELOAD.path, {});
  expect(existsSync(join(temp.home, '.volant', 'plugins', 'week-log', 'install.json'))).toBe(true);
  // settings.json pinning another release, as another environment's update leaves it, shows what runs here against the pin.
  writeFileSync(join(temp.home, '.volant', 'settings.json'), JSON.stringify({ ...pinned, plugins: { 'week-log': { release: { ...pinned.plugins['week-log'].release, tag: 'v1.1.0', sha256: 'c'.repeat(64) } } } }));
  await post(PLUGIN_RELOAD.path, {});
  expect(await post(SETTINGS_READ.path, {})).toMatchObject({ body: { plugins: [{ id: 'week-log', release: { tag: 'v1.0.0', installed: true, pinTag: 'v1.1.0', current: false } }] } });
  writeFileSync(join(temp.home, '.volant', 'settings.json'), JSON.stringify(pinned));
  await post(PLUGIN_RELOAD.path, {});

  const read = (await post(SETTINGS_READ.path, {})) as { body: { settings: { value: Record<string, unknown>; version: string }; configDir: string } };
  const { plugins: _plugins, ...rest } = read.body.settings.value;

  expect(await post(SETTINGS_SAVE.path, { value: rest, version: read.body.settings.version, configDir: read.body.configDir })).toMatchObject({ status: 200 });
  expect(existsSync(join(temp.home, '.volant', 'plugins', 'week-log'))).toBe(false);
});

it("lists the plugin index for Browse with availability and reports, and refuses a listed release without a valid scan record", async () => {
  const repo = { full: 'octo/volant-week-log', id: 812345678, description: 'Shows done work.', releases: [pluginRelease('week-log', 'v1.0.0', weekLogFiles())] };
  const own = { full: 'quietfern/volant-notes', id: 9, description: null, releases: [] };
  const reports = { 'week-log': { open: 2, url: 'https://github.com/jehhynes/volant-plugin-index/issues?q=week-log' } };
  const index = {
    'plugins.json': [indexEntry(repo), indexEntry(own, 'notes')],
    'status.json': { 'week-log': { available: true, owner: 'octo', license: 'MIT', latest: { tag: 'v1.0.0', publishedAt: '2026-12-01T00:00:00Z' } }, notes: { available: 'The repository is archived.', owner: 'quietfern', license: null, latest: null } },
    'reports.json': reports,
  };

  writeSettings({});

  const app = await start(undefined, fakeGh([repo], noCli, { index }));
  const key = app.page!.opened();
  const post = (path: string, body: unknown) => routeOf(app, path)(body, { key, remote: false });

  expect(await post(PLUGIN_INDEX.path, {})).toEqual({
    status: 200,
    body: {
      plugins: [
        { ...indexEntry(repo), available: true, reports: reports['week-log'], owner: 'octo', license: 'MIT', latest: { tag: 'v1.0.0', publishedAt: '2026-12-01T00:00:00Z' } },
        { ...indexEntry(own, 'notes'), available: 'The repository is archived.', reports: null, owner: 'quietfern', license: null, latest: null },
      ],
    },
  });
  expect(await post(PLUGIN_RELEASE_INSPECT.path, { repository: 'octo/volant-week-log' })).toEqual({ status: 409, body: { error: expect.stringMatching(/^Could not verify a scan record for this zip\. The GitHub CLI answered: /) } });
  expect(existsSync(join(temp.home, '.volant', 'plugins', 'week-log'))).toBe(false);
});

it("adds a repository to Browse once this environment's gh reads a plugin release there, lists it with what gh reads, and removes it without uninstalling", async () => {
  const notes = { full: 'quietfern/volant-notes', id: 9, description: 'Notes beside each work item.', license: 'Apache-2.0', releases: [{ ...pluginRelease('notes', 'v0.3.0', weekLogFiles()), publishedAt: '2026-12-09T08:00:00Z' }] };
  const bare = { full: 'quietfern/bare', id: 10, description: null, releases: [{ tag: 'v1.0.0', assets: { 'readme.txt': 'x' } }] };
  const archived = { full: 'quietfern/old', id: 11, description: 'Old.', archived: true, releases: [] };

  writeSettings({ pluginRepositories: ['quietfern/old'] });

  const app = await start(undefined, fakeGh([notes, bare, archived], noCli));
  const key = app.page!.opened();
  const post = (path: string, body: unknown) => routeOf(app, path)(body, { key, remote: false });
  const shown = { repository: 'quietfern/volant-notes', url: 'https://github.com/quietfern/volant-notes', id: 'notes', description: 'Notes beside each work item.', owner: 'quietfern', license: 'Apache-2.0', latest: { tag: 'v0.3.0', publishedAt: '2026-12-09T08:00:00Z' }, available: true };
  const old = { repository: 'quietfern/old', url: 'https://github.com/quietfern/old', id: null, description: 'Old.', owner: 'quietfern', license: null, latest: null, available: 'The repository is archived.' };

  expect(await post(PLUGIN_REPOSITORIES.path, {})).toEqual({ status: 200, body: { plugins: [old] } });
  expect(await post(PLUGIN_REPOSITORY_ADD.path, { repository: 'not a repository' })).toEqual({ status: 409, body: { error: 'Type the repository as owner/name, such as octo/volant-notes.' } });
  expect(await post(PLUGIN_REPOSITORY_ADD.path, { repository: 'quietfern/missing' })).toEqual({ status: 409, body: { error: expect.stringMatching(/cannot find this repository/) } });
  expect(await post(PLUGIN_REPOSITORY_ADD.path, { repository: 'quietfern/bare' })).toEqual({ status: 409, body: { error: 'The latest release, v1.0.0, is not a plugin release: a plugin release has a v<x.y.z> tag, one <plugin ID>-<x.y.z>.zip and a checksums.txt.' } });
  expect(await post(PLUGIN_REPOSITORY_ADD.path, { repository: 'https://github.com/quietfern/volant-notes' })).toEqual({ status: 200, body: { plugins: [old, shown] } });
  expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8')).pluginRepositories).toEqual(['quietfern/old', 'quietfern/volant-notes']);
  expect(await post(PLUGIN_REPOSITORY_ADD.path, { repository: 'quietfern/volant-notes' })).toEqual({ status: 409, body: { error: '"Browse" already lists quietfern/volant-notes.' } });
  expect(await post(PLUGIN_REPOSITORY_REMOVE.path, { repository: 'quietfern/old' })).toEqual({ status: 200, body: { plugins: [shown] } });
  expect(await post(PLUGIN_REPOSITORY_REMOVE.path, { repository: 'quietfern/volant-notes' })).toEqual({ status: 200, body: { plugins: [] } });
  expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'))).not.toHaveProperty('pluginRepositories');
});

it('refuses to add a repository the plugin index lists, and reads only the repositories the settings parser keeps', async () => {
  const notes = { full: 'quietfern/volant-notes', id: 9, description: 'Notes.', releases: [pluginRelease('notes', 'v0.3.0', weekLogFiles())] };

  writeSettings({ pluginRepositories: ['quietfern/volant-notes', 'QuietFern/Volant-Notes', 'not a name'] });

  const gh = fakeGh([notes], noCli, { index: { 'plugins.json': [indexEntry(notes, 'notes')], 'status.json': {}, 'reports.json': {} } });
  const app = await start(undefined, gh);
  const post = (path: string, body: unknown) => routeOf(app, path)(body, { key: app.page!.opened(), remote: false });

  expect(await post(PLUGIN_REPOSITORIES.path, {})).toMatchObject({ status: 200, body: { plugins: [{ repository: 'quietfern/volant-notes' }] } });
  writeSettings({});
  expect(await post(PLUGIN_REPOSITORY_ADD.path, { repository: 'quietfern/volant-notes' })).toEqual({ status: 409, body: { error: 'The plugin index lists quietfern/volant-notes. Install the plugin from "Browse".' } });
});

it('says the plugin index could not be read', async () => {
  writeSettings({});

  const app = await start(undefined, fakeGh([], noCli, { index: null }));

  expect(await routeOf(app, PLUGIN_INDEX.path)({}, { key: app.page!.opened(), remote: false })).toEqual({ status: 409, body: { error: 'Could not read the plugin index. GitHub answered: error connecting to api.github.com' } });
});

it("runs an included plugin only once this environment turns it on, with settings.json's keys, refuses its ID to every other plugin, and checks a paired device's keys for it", async () => {
  const included = join(import.meta.dirname, 'fixtures', 'included');

  writeSettings({ plugins: { meter: { scale: 3 }, gone: { days: 2 } } });

  const app = await start(undefined, noCli, included);
  const key = app.page!.opened();
  const post = (path: string, body: unknown, remote = false) => routeOf(app, path)(body, { key, remote });
  const reading = () => post(PLUGIN_CALL.path, { plugin: 'meter', route: 'reading', input: {} });

  // Off by default: listed, nothing of it runs, and an entry of keys alone for a plugin no one includes says what to do.
  expect(await post(SETTINGS_READ.path, {})).toMatchObject({
    body: {
      plugins: [
        { id: 'gone', problem: 'Volant Code does not include the plugin, and settings.json has no folder or release for the plugin. Install the plugin, or remove its settings.' },
        { id: 'meter', name: 'Meter', included: true, off: true, problem: null },
      ],
    },
  });
  expect(await reading()).toEqual({ status: 409, body: { error: 'The plugin meter is not running on this environment.' } });

  expect(await post(PLUGIN_ENABLE.path, { id: 'meter', on: true })).toMatchObject({ status: 200, body: { problem: null, plugins: [{ id: 'gone' }, { id: 'meter', included: true, off: false }] } });
  expect(await reading()).toEqual({ status: 200, body: { value: { scale: 3 } } });
  expect(await post(PLUGIN_ENABLE.path, { id: 'meter', on: false })).toMatchObject({ status: 200, body: { plugins: [{ id: 'gone' }, { id: 'meter', off: true }] } });
  expect(await reading()).toEqual({ status: 409, body: { error: 'The plugin meter is not running on this environment.' } });
  expect(await post(PLUGIN_ENABLE.path, { id: 'gone', on: true })).toEqual({ status: 409, body: { error: 'Volant Code includes no plugin gone.' } });

  // One ID, one plugin: Add plugin folder… refuses a folder of an included ID in both its steps.
  const folder = join(temp.home, 'plugins', 'meter');

  cpSync(join(included, 'meter'), folder, { recursive: true });
  expect(await post(PLUGIN_INSPECT.path, { folder })).toEqual({ status: 409, body: { error: 'Volant Code already includes a plugin with the ID meter.' } });
  expect(await post(PLUGIN_LINK.path, { folder, id: 'meter' })).toEqual({ status: 409, body: { error: 'Volant Code already includes a plugin with the ID meter.' } });

  // A paired device's draft is checked with its own keys for the plugin, not the file's.
  const read = (await post(SETTINGS_READ.path, {}, true)) as { body: { settings: { value: Record<string, unknown> } } };
  const checked = (await post(SETTINGS_CHECK.path, { settings: { ...read.body.settings.value, plugins: { meter: { scale: 99 } } }, shape: SETTINGS_SHAPE }, true)) as { body: { issues: Array<{ path: string }> } };

  expect(checked.body.issues.map((issue) => issue.path)).toContain('plugins.meter.scale');
});

it("keeps a plugin's secret typed on any page for the plugin alone, says only that it is set, and removes it", async () => {
  const folder = join(temp.home, 'plugins', 'vault');

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'volant-plugin.json'), JSON.stringify({ id: 'vault', name: 'Vault', version: '1.0.0', server: 'server.mjs', fields: [{ key: 'key', label: 'API key', type: 'secret' }, { key: 'size', label: 'Size', type: 'integer' }] }));
  writeFileSync(join(folder, 'server.mjs'), "export default { create: (settings, { secret }) => ({ routes: { length: async () => ({ settings, length: secret('key')?.length ?? null }) } }) };\n");
  writeSettings({ plugins: { vault: { path: '~/plugins/vault' } } });

  const logs: string[] = [];
  const app = await start((line) => logs.push(line));
  const key = app.page!.opened();
  const post = (path: string, body: unknown, remote = false) => routeOf(app, path)(body, { key, remote });
  const length = () => post(PLUGIN_CALL.path, { plugin: 'vault', route: 'length', input: {} });

  expect(await length()).toEqual({ status: 200, body: { value: { settings: {}, length: null } } });

  const answers = [await post(PLUGIN_SECRET.path, { id: 'vault', key: 'key', value: ' SYNTHETIC-KEY ' }, true), await post(SETTINGS_READ.path, { shape: SETTINGS_SHAPE }), await post(SETTINGS_READ.path, { shape: SETTINGS_SHAPE }, true)];

  for (const answer of answers) expect(answer).toMatchObject({ status: 200, body: { plugins: [{ id: 'vault', secrets: ['key'] }] } });
  // In use at once, without its spaces, and in nothing a page reads, the log or settings.json.
  expect(await length()).toEqual({ status: 200, body: { value: { settings: {}, length: 13 } } });
  expect([JSON.stringify(answers), logs.join('\n'), readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8')].filter((text) => text.includes('SYNTHETIC-KEY'))).toEqual([]);

  expect(await post(PLUGIN_SECRET.path, { id: 'vault', key: 'size', value: 'SYNTHETIC-KEY' })).toEqual({ status: 409, body: { error: 'The plugin vault has no secret setting size.' } });
  expect(await post(PLUGIN_SECRET.path, { id: 'gone', key: 'key', value: 'SYNTHETIC-KEY' })).toEqual({ status: 409, body: { error: 'The plugin gone has no secret setting key.' } });
  expect(await post(PLUGIN_SECRET.path, { id: 'vault', key: 'key', value: '  ' })).toMatchObject({ status: 400 });

  expect(await post(PLUGIN_SECRET.path, { id: 'vault', key: 'key', value: null })).toMatchObject({ status: 200, body: { plugins: [{ id: 'vault', secrets: [] }] } });
  expect(await length()).toEqual({ status: 200, body: { value: { settings: {}, length: null } } });
});

it('holds no secret in an environment copied from another', () => {
  const rows = new Map<string, string>();
  const store = { pagePref: (name: string) => rows.get(name) ?? null, setPagePref: (name: string, value: string) => void rows.set(name, value), dropPagePref: (name: string) => void rows.delete(name) };

  pluginSecrets(store, 'env-a').set('vault', 'key', 'kept');
  expect([pluginSecrets(store, 'env-a').get('vault', 'key'), pluginSecrets(store, 'env-b').get('vault', 'key')]).toEqual(['kept', null]);
});
