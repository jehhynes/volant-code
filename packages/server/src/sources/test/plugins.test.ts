import { BUILT_IN_PLUGINS } from '../../test/sourcePlugins.js';
import { createHash } from 'node:crypto';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'node:url';
import type { PluginEntry } from '@volant/domain/settings/settings';
import { MANIFEST, parseManifest, PluginRegistry, sourcePlugin } from '../plugins.js';
import { tempHome } from '../../test/helpers.js';
import { installsFolder, inventoryOf, writeInstall } from '../../plugins/installs.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

let temp: ReturnType<typeof tempHome>;

beforeEach(() => {
  temp = tempHome();
});

afterEach(() => {
  temp.remove();
});

/** Writes plugin `id`'s folder under `~/plugins`: its manifest, with `extra`, and with `server` its server module; returns its entry. */
function writePlugin(id: string, server: string | null, extra: Record<string, unknown> = {}, options: Record<string, unknown> = {}): PluginEntry {
  const dir = join(temp.home, 'plugins', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, MANIFEST), JSON.stringify({ id, name: `Plugin ${id}`, version: '1.0.0', ...(server === null ? {} : { server: 'server.mjs' }), ...extra }));
  if (server !== null) writeFileSync(join(dir, 'server.mjs'), server);

  return { id, path: `~/plugins/${id}`, options };
}

const source = (kind: string, extra = '') =>
  `{ kind: '${kind}', label: 'Forum', ${extra} settings: { fields: [], parse: (options) => ({ value: options, issues: [] }) }, create: (name) => ({ name, poll: async () => ({ tickets: [] }), context: async () => ({ context: '' }), keyOfBranch: () => null }) }`;
const sources = (...kinds: string[]) => `export default { sources: [${kinds.join(', ')}] };`;
const SOURCE = { project: 'p', pollIntervalSeconds: 300, repository: '', triagePlaybook: '', setupPrompt: '', namespace: '', options: {} };
/** The messages of a set's problems, each at its plugin's path. */
const problems = (set: { errors: Array<{ path: string; message: string }> }) => set.errors.map((issue) => [issue.path, issue.message]);

describe('PluginRegistry', () => {
  it('has the built-in plugins with no plugins setting', async () => {
    const registry = new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS);

    expect((await registry.use([])).all().map((entry) => entry.kind)).toEqual(['github', 'zoho']);
    expect(registry.current.errors).toEqual([]);
    expect(BUILT_IN_PLUGINS.map((entry) => [entry.kind, entry.label])).toEqual([
      ['github', 'GitHub'],
      ['zoho', 'Zoho Desk'],
    ]);
  });

  it("loads each plugin's folder under ~, the source kinds its module adds, and builds a source with one", async () => {
    const registry = new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS);
    const notes = writePlugin('notes', null, { page: 'page.mjs' });

    writeFileSync(join(temp.home, 'plugins', 'notes', 'page.mjs'), 'export default () => ({});\n');
    const set = await registry.use([writePlugin('forum', sources(source('forum'), source('desk'))), notes]);

    expect(set.errors).toEqual([]);
    expect(set.all().map((entry) => entry.kind)).toEqual(['github', 'zoho', 'forum', 'desk']);
    expect(set.plugins.map((one) => [one.id, one.manifest?.name, one.error])).toEqual([['forum', 'Plugin forum', null], ['notes', 'Plugin notes', null]]);
    // Its page module's hash names its bytes, so a rebuild gives the page a new address.
    expect(set.plugins[1]!.page).toEqual({ bytes: Buffer.from('export default () => ({});\n'), hash: createHash('sha256').update('export default () => ({});\n').digest('hex').slice(0, 16) });
    expect(registry.makeSource('support', { ...SOURCE, kind: 'forum' }, LINK_KINDS)).toMatchObject({ source: { name: 'support' } });
  });

  it('gives each source the bash it was made with, and bash on PATH without one', async () => {
    const ports: unknown[] = [];
    const importModule = async () => ({ default: { sources: [{ kind: 'forum', label: 'Forum', settings: { fields: [], parse: (options: unknown) => ({ value: options, issues: [] }) }, create: (name: string, _options: unknown, given: { bash: string }) => (ports.push(given.bash), { name }) }] } });
    const found = new PluginRegistry(temp.home, importModule, [], 'C:\\Git\\bin\\bash.exe');
    const plain = new PluginRegistry(temp.home, importModule, []);
    const entry = writePlugin('forum', '');

    await found.use([entry]);
    await plain.use([entry]);
    found.makeSource('support', { ...SOURCE, kind: 'forum' }, LINK_KINDS);
    plain.makeSource('support', { ...SOURCE, kind: 'forum' }, LINK_KINDS);

    expect(ports).toEqual(['C:\\Git\\bin\\bash.exe', 'bash']);
  });

  it("gives why a source cannot be built: its keys' issues, a parse answer with no value, or a create that throws", async () => {
    const answers: Record<string, unknown> = {
      issues: { value: null, issues: [{ path: 'board', text: 'must be set.' }, { path: 'limit', text: 'must be a number.' }] },
      novalue: { issues: [] },
      throws: { value: {}, issues: [] },
    };
    const registry = new PluginRegistry(temp.home, async () => ({
      default: { sources: Object.keys(answers).map((kind) => ({ kind, label: kind, settings: { fields: [], parse: () => answers[kind] }, create: () => { throw new Error('no connection'); } })) },
    }), BUILT_IN_PLUGINS);
    await registry.use([writePlugin('kinds', '')]);
    const make = (kind: string) => registry.makeSource('help', { ...SOURCE, kind }, LINK_KINDS);

    expect(make('issues')).toEqual({ error: 'sources.help.board must be set. sources.help.limit must be a number.' });
    expect(make('novalue')).toEqual({ error: "sources.help: the novalue plugin's settings.parse must give a value and no issues, or null and issues that each give a path and a text." });
    expect(make('throws')).toEqual({ error: "sources.help: the throws plugin's create failed: no connection" });
  });

  it('gives each plugin its own problem at its own path, and leaves only its kinds out', async () => {
    const dir = join(temp.home, 'plugins');
    const entries = [
      { id: 'missing', path: '~/plugins/missing', options: {} },
      writePlugin('broken', 'export default {', {}),
      writePlugin('odd', 'export default 7;'),
      writePlugin('badkind', sources('{ kind: "Bad Kind", label: "x", settings: { fields: [], parse() {} }, create() {} }')),
      writePlugin('renamed', null, { id: 'other' }),
      writePlugin('nopage', null, { page: 'page.mjs' }),
      // Off, its missing page module is not read, so it is off and not failed.
      { ...writePlugin('offpage', null, { page: 'page.mjs' }), off: true as const },
      writePlugin('github', sources(source('github'))),
      writePlugin('forum', sources(source('forum'))),
      writePlugin('forum2', sources(source('forum'))),
    ];

    mkdirSync(join(dir, 'json'), { recursive: true });
    writeFileSync(join(dir, 'json', MANIFEST), '{ nope');
    entries.push({ id: 'json', path: '~/plugins/json', options: {} });

    const set = await new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS).use(entries);

    expect(problems(set)).toEqual([
      ['plugins.missing', 'plugins.missing: the plugin\'s folder ~/plugins/missing is missing.'],
      ['plugins.broken', expect.stringMatching(/^plugins\.broken: could not load the plugin's server module: /)],
      ['plugins.odd', 'plugins.odd: the plugin\'s server module must export default { sources?, create?, parse? }.'],
      ['plugins.badkind', 'plugins.badkind: a source kind in the plugin is refused: a source kind\'s kind must be lowercase letters, digits and hyphens.'],
      ['plugins.renamed', 'plugins.renamed: the plugin in ~/plugins/renamed has the ID other. Name the plugin other under plugins.'],
      ['plugins.nopage', 'plugins.nopage: the plugin\'s page module page.mjs is missing.'],
      ['plugins.github', 'plugins.github: another plugin has kind github.'],
      ['plugins.forum2', 'plugins.forum2: another plugin has kind forum.'],
      ['plugins.json', expect.stringMatching(/^plugins\.json: volant-plugin\.json is not valid JSON: /)],
    ]);
    expect(set.all().map((entry) => entry.kind)).toEqual(['github', 'zoho', 'forum']);
    expect(set.get('github')!.label).toBe('GitHub');
    expect(set.plugins.find((one) => one.id === 'offpage')).toMatchObject({ error: null, waits: 'The Plugin offpage plugin is off.' });
    // A plugin whose module failed still has its manifest, so Settings lists it by name.
    expect(set.plugins.find((one) => one.id === 'odd')?.manifest?.name).toBe('Plugin odd');
  });

  it("refuses a kind whose keys would start as another kind's do: by its key label or its name", async () => {
    const set = await new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS).use([
      writePlugin('label', sources(source('forum', "keyLabel: 'gh',"))),
      writePlugin('named', sources(source('gh'))),
      writePlugin('tracker', sources(source('tracker', "keyLabel: 'tk',"))),
      writePlugin('again', sources(source('board', "keyLabel: 'tk',"))),
      writePlugin('kind', sources(source('tk'))),
    ]);

    expect(problems(set).map(([, message]) => message)).toEqual([
      "plugins.label: another plugin's keys start with gh.",
      "plugins.named: another plugin's keys start with gh.",
      "plugins.again: another plugin's keys start with tk.",
      "plugins.kind: another plugin's keys start with tk.",
    ]);
    expect(set.all().map((entry) => entry.kind)).toEqual(['github', 'zoho', 'tracker']);
  });

  it('checks a plugin\'s own keys by its fields, then its module\'s parse, each issue at its key', async () => {
    const fields = [{ key: 'days', label: 'Days', type: 'integer', min: 1, max: 30 }, { key: 'mode', label: 'Mode', type: 'select', options: ['short', 'long'] }];
    const parse = "parse: (options) => options.days === 13 ? { value: null, issues: [{ path: 'days', text: 'must not be 13.' }] } : { value: { ...options, parsed: true }, issues: [] },";
    const registry = new PluginRegistry(temp.home, undefined, []);
    const write = (id: string, options: Record<string, unknown>) => writePlugin(id, `export default { ${parse} create: () => ({}) };`, { fields }, options);
    const set = await registry.use([write('good', { days: 7, mode: 'long' }), write('typed', { days: 0, mode: 'other', color: 'red' }), write('parsed', { days: 13 })]);

    expect(set.plugins.map((one) => [one.id, one.settings])).toEqual([['good', { days: 7, mode: 'long', parsed: true }], ['typed', null], ['parsed', null]]);
    expect(problems(set)).toEqual([
      ['plugins.typed.days', 'plugins.typed.days must be a whole number in its range.'],
      ['plugins.typed.mode', 'plugins.typed.mode must be one of short, long.'],
      ['plugins.typed.color', 'plugins.typed.color is not a setting of Plugin typed.'],
      ['plugins.parsed.days', 'plugins.parsed.days must not be 13.'],
    ]);
  });

  it('imports a server module once while its file is unchanged, and resolving a draft leaves the set in force alone', async () => {
    const imported: string[] = [];
    const registry = new PluginRegistry(temp.home, async (url) => {
      imported.push(url);
      return { default: { sources: [{ kind: 'forum', label: 'Forum', settings: { fields: [], parse: () => ({ value: null, issues: [] }) }, create: () => null }] } };
    }, BUILT_IN_PLUGINS);
    const entry = writePlugin('forum', '');

    await registry.use([]);
    const draft = await registry.resolve([entry]);

    expect(draft.get('forum')?.label).toBe('Forum');
    expect(registry.current.get('forum')).toBeUndefined();
    await registry.use([entry]);
    expect(registry.current.get('forum')?.label).toBe('Forum');
    expect(imported.map((url) => url.split('?')[0])).toEqual([pathToFileURL(join(temp.home, 'plugins', 'forum', 'server.mjs')).href]);
  });

  it('imports a rebuilt server module again at the next load, and checks a draft without importing', async () => {
    const imported: string[] = [];
    const registry = new PluginRegistry(temp.home, async (url) => {
      imported.push(url);
      return { default: { sources: [{ kind: 'forum', label: `Forum ${imported.length}`, settings: { fields: [], parse: () => ({ value: null, issues: [] }) }, create: () => null }] } };
    });
    const entry = writePlugin('forum', '');
    const file = join(temp.home, 'plugins', 'forum', 'server.mjs');

    // A draft's check imports nothing; the plugin waits for the save, and a source of its kind says so.
    const draft = await registry.check([entry]);

    expect(imported).toEqual([]);
    expect(draft.waits).toEqual(['The Plugin forum plugin will load when the settings are saved.']);
    expect(draft.get('forum')).toBeUndefined();

    await registry.use([entry]);
    await registry.use([entry]);
    expect(imported).toHaveLength(1);

    utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    // A load keeps the module imported; only Reload's imports the rebuilt one, and a check serves the module in force until then.
    expect((await registry.use([entry])).get('forum')?.label).toBe('Forum 1');
    expect((await registry.check([entry])).get('forum')?.label).toBe('Forum 1');
    registry.current = await registry.resolve([entry], true);
    expect(registry.current.get('forum')?.label).toBe('Forum 2');
    expect(imported).toHaveLength(2);
    expect(imported[1]).not.toBe(imported[0]);

    // A plugin off, or not in force, waits for the save, though its module was imported before, so a draft runs none of its code.
    await registry.use([{ ...entry, off: true }]);
    expect((await registry.check([entry])).waits).toEqual(['The Plugin forum plugin will load when the settings are saved.']);
    await registry.use([]);
    expect((await registry.check([entry])).get('forum')).toBeUndefined();
  });

  it("reads an off plugin's manifest, imports nothing of it, and warns of manifest keys it does not know", async () => {
    const imported: string[] = [];
    const registry = new PluginRegistry(temp.home, async (url) => (imported.push(url), { default: {} }));
    const set = await registry.use([{ ...writePlugin('forum', '', { hooks: {} }), off: true }]);

    expect(imported).toEqual([]);
    expect(set.plugins[0]).toMatchObject({ manifest: { name: 'Plugin forum' }, module: null, error: null });
    expect(set.waits).toEqual(['The Plugin forum plugin is off.']);
    expect(problems(set)).toEqual([['plugins.forum', 'plugins.forum: volant-plugin.json has hooks, which this version of Volant Code does not know. Update Volant Code.']]);
  });

  it('asks a plugin to remove a manifest key earlier Volant Codes read, rather than to update Volant Code', async () => {
    const registry = new PluginRegistry(temp.home, async () => ({ default: {} }));
    const set = await registry.use([{ ...writePlugin('forum', '', { protocol: 1 }), off: true }]);

    expect(problems(set)).toEqual([['plugins.forum', 'plugins.forum: volant-plugin.json has protocol, which Volant Code no longer reads. Remove the key.']]);
  });

  it('refuses a plugin whose server module file is missing', async () => {
    const entry = writePlugin('forum', null, { server: 'dist/index.mjs' });
    const set = await new PluginRegistry(temp.home).use([entry]);

    expect(problems(set)).toEqual([['plugins.forum', 'plugins.forum: the plugin\'s server module dist/index.mjs is missing.']]);
  });
});

describe('PluginRegistry with a release pin', () => {
  const SHA = 'a'.repeat(64);
  const pin = { repository: 'https://github.com/octo/volant-forum', repoId: 7, tag: 'v1.0.0', commit: 'c'.repeat(40), sha256: SHA };

  /** Installs plugin `forum`'s release as Install and turn on leaves it, with this computer's source `chosen`; returns its folder. */
  function installRelease(chosen: 'release' | 'development'): string {
    const folder = join(installsFolder(temp.home, 'forum'), SHA);

    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, MANIFEST), JSON.stringify({ id: 'forum', name: 'Forum release', version: '1.0.0', server: 'server.mjs' }));
    writeFileSync(join(folder, 'server.mjs'), sources(source('forum')));
    writeInstall(temp.home, 'forum', { id: 'forum', source: chosen, release: { ...pin, folder: `~/.volant/plugins/forum/${SHA}`, inventory: inventoryOf(folder), listed: false, installedAt: 0 } });
    return folder;
  }

  it('loads the release this computer installed from its digest folder, and checks its files before each import', async () => {
    const folder = installRelease('release');
    const registry = new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS);
    const set = await registry.use([{ id: 'forum', release: pin, options: {} }]);

    expect(set.plugins[0]).toMatchObject({ folder, manifest: { name: 'Forum release' }, error: null, release: { source: 'release', installed: { tag: 'v1.0.0' }, development: false, changed: false } });
    expect(set.all().map((one) => one.kind)).toContain('forum');

    writeFileSync(join(folder, 'extra.js'), '');
    expect(problems(await registry.resolve([{ id: 'forum', release: pin, options: {} }]))).toEqual([['plugins.forum', `plugins.forum: files in ~/.volant/plugins/forum/${SHA} changed since the plugin was installed: extra.js added. The plugin is off.`]]);
    // A draft's check imports nothing, so it reads no files.
    expect((await registry.check([{ id: 'forum', release: pin, options: {} }])).errors).toEqual([]);
  });

  it("runs the source this computer chose, never the other, and says where a pinned plugin is not installed here", async () => {
    const registry = new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS);
    const both = { ...writePlugin('forum', sources(source('forum'))), release: pin };

    // With no install record, the development folder runs.
    expect((await registry.use([both])).plugins[0]).toMatchObject({ folder: join(temp.home, 'plugins', 'forum'), release: { source: 'development', installed: null, development: true } });
    expect(problems(await registry.use([{ id: 'forum', release: pin, options: {} }]))).toEqual([['plugins.forum', 'plugins.forum: the plugin is not installed on this computer. settings.json pins v1.0.0 from https://github.com/octo/volant-forum.']]);

    installRelease('development');
    expect((await registry.use([both])).plugins[0]).toMatchObject({ folder: join(temp.home, 'plugins', 'forum'), release: { source: 'development', installed: { tag: 'v1.0.0' } } });
    expect(problems(await registry.use([{ id: 'forum', release: pin, options: {} }]))).toEqual([['plugins.forum', 'plugins.forum: settings.json has no development folder for the plugin. To run the release, press "Use release" on the plugin\'s card, or select "Use release" in the card\'s menu.']]);
  });
});

describe('parseManifest', () => {
  const folder = process.platform === 'win32' ? 'D:\\plugins\\week-log' : '/plugins/week-log';
  const manifest = { id: 'week-log', name: 'Week log', version: '1.0.0', page: 'dist/page.mjs', app: { icon: { codicon: 'calendar' } } };
  const error = (change: Record<string, unknown>) => {
    const parsed = parseManifest({ ...manifest, ...change }, folder);

    return 'error' in parsed ? parsed.error : null;
  };

  it('takes an app drawn by a .mjs page module inside the folder, and refuses one without a page or a module outside the folder', () => {
    expect(error({})).toBeNull();
    expect(error({ app: { icon: { viewBox: '0 0 16 16', path: 'M0 0H16V16H0Z' } } })).toBeNull();
    for (const change of [{ page: undefined }, { app: { icon: { codicon: 'Bad icon' } } }]) {
      expect(error(change)).toMatch(/app needs an icon/);
    }
    for (const change of [{ server: '../server.js' }, { page: '../page.mjs' }, { page: 'dist/page.js' }]) {
      expect(error(change)).toMatch(/must name a file inside the plugin's folder, and the page must be a \.mjs file/);
    }
  });

  it('takes a plugin that dictates with its page module, and refuses one without a page', () => {
    expect(error({ dictation: true })).toBeNull();
    expect(error({ dictation: false, page: undefined, app: undefined })).toBeNull();
    for (const change of [{ dictation: 'yes' }, { dictation: true, page: undefined, app: undefined }]) expect(error(change)).toMatch(/dictation must be true or false, and needs a page module/);
  });

  it('takes an https setup guide, and no other address', () => {
    expect(error({ guide: 'https://example.com/setup' })).toBeNull();
    for (const guide of ['http://example.com', 'javascript:alert(1)', 'https://', 5]) expect(error({ guide })).toMatch(/guide must be an https address/);
  });

  it('refuses a malformed id, a missing name and a field keyed path', () => {
    expect(error({ id: 'Week Log' })).toMatch(/needs an id/);
    expect(error({ name: ' ' })).toMatch(/needs a name and a version/);
    for (const key of ['path', 'off', 'release', 'api.token']) {
      expect(error({ fields: [{ key, label: 'Key', type: 'text' }] })).toMatch(/cannot contain a dot or be one of path, off, release/);
    }
  });
});

const SETTINGS = { fields: [], parse: () => ({ value: null, issues: [] }) };

/** Why `value` is not a source plugin, or null. */
function pluginError(value: unknown): string | null {
  const parsed = sourcePlugin.parse(value);

  return 'error' in parsed ? parsed.error : null;
}

describe('sourcePlugin', () => {
  it('accepts filled path icons and rejects malformed icon metadata', () => {
    const check = (icon: unknown) => pluginError({ kind: 'forum', label: 'Forum', icon, settings: SETTINGS, create: () => null });
    const icon = { viewBox: '0 0 24 24', path: 'M0 0H24V24H0Z' };

    expect(check(icon)).toBeNull();
    expect(check({ ...icon, color: '#357a', width: 24, fillRule: 'evenodd' })).toBeNull();
    for (const value of [null, {}, { ...icon, viewBox: '0 0 0 24' }, { ...icon, viewBox: '0 0 0x10 24' }, { ...icon, viewBox: '0 0 Infinity 24' }, { ...icon, path: '' }, { ...icon, color: 'url(https://example.test/icon)' }, { ...icon, width: 0 }, { ...icon, width: 65 }, { ...icon, width: NaN }, { ...icon, fillRule: 'other' }, { ...icon, color: { dark: '#fff' } }, { ...icon, color: { dark: '#fff', light: 'red' } }, { ...icon, outline: false }, { ...icon, keyColor: '#fff' }, { ...icon, keyColor: { dark: '#fff', light: '#zzz' } }]) {
      expect(check(value)).toMatch(/^the source kind's icon needs/);
    }
  });

  it('accepts an outline icon with theme colors and a key label, and rejects a key label with spaces', () => {
    const plugin = { kind: 'forum', label: 'Forum', settings: SETTINGS, create: () => null };
    const icon = { viewBox: '0 0 24 24', path: 'M0 0H24V24H0Z', color: { dark: '#ffffff', light: '#000' }, outline: true, keyColor: { dark: '#0a0', light: '#070' } };

    expect(pluginError({ ...plugin, icon, keyLabel: 'fo' })).toBeNull();
    for (const keyLabel of ['', 'f o', 7]) {
      expect(pluginError({ ...plugin, keyLabel })).toBe('the source kind\'s keyLabel must be text without spaces.');
    }
  });

  it('names what a default export lacks', () => {
    expect(pluginError(undefined)).toBe('the plugin is not a source plugin.');
    for (const lacking of [{ label: '' }, { create: undefined }, { settings: undefined }, { settings: { fields: [] } }, { settings: { fields: [], parse: {} } }]) {
      expect(pluginError({ kind: 'forum', label: 'Forum', settings: SETTINGS, create: () => null, ...lacking })).toBe('the source kind needs a label, settings with a parse, and create.');
    }
    expect(pluginError({ kind: 'forum', label: 'Forum', settings: SETTINGS, create: () => null })).toBeNull();
    expect(pluginError({ kind: 'forum', label: 'Forum', settings: SETTINGS, describe: {}, create: () => null })).toBe('the source kind\'s describe must be a function.');
    const withFields = (fields: unknown) => pluginError({ kind: 'forum', label: 'Forum', settings: { ...SETTINGS, fields }, create: () => null });
    expect(withFields([{ key: 'userId', label: 'User ID', type: 'text', help: 'h', hint: '1', advanced: true }])).toBeNull();
    // The declaration GitHub and Zoho use: a default of the field's type, a hint, and a map only settings.json sets.
    expect(withFields([{ key: 'host', label: 'Host', type: 'text', default: 'example.com', hint: 'e.g. example.com' }, { key: 'pages', label: 'Pages', type: 'integer', default: 5 }, { key: 'closed', label: 'Closed', type: 'boolean', default: false }, { key: 'teams', label: 'Teams', type: 'list', default: ['Ada'] }, { key: 'labels', label: 'Labels', type: 'map' }])).toBeNull();
    // A harness's kinds too: a path, and a select with its options.
    expect(withFields([{ key: 'bin', label: 'Program', type: 'path', default: 'forum' }, { key: 'mode', label: 'Mode', type: 'select', default: 'quiet', options: ['quiet', 'loud'] }])).toBeNull();
    const mistyped = [{ type: 'path', default: false }, { type: 'select', default: 'quiet' }, { type: 'select', options: ['quiet', 2] }, { type: 'select', default: 1, options: ['quiet'] }, { type: 'text', default: 5 }, { type: 'integer', default: '5' }, { type: 'integer', default: 1.5 }, { type: 'boolean', default: 'true' }, { type: 'list', default: [1] }, { type: 'map', default: {} }, { type: 'text', hint: 3 }];
    for (const fields of [undefined, {}, [{ key: 7, label: 'User', type: 'text' }], [{ key: 'a', label: 'A', type: 'date' }], [{ key: 'a', label: 'A', type: 'secret' }], [{ key: 'a', label: 'A', type: 'text', advanced: 'yes' }], [null], ...mistyped.map((field) => [{ key: 'a', label: 'A', ...field }])]) {
      expect(withFields(fields)).toMatch(/^the source kind's settings.fields must be a list of fields\. Each field needs a key that is not empty/);
    }
    // A key every source has, such as repository, is read before the plugin sees its keys.
    expect(withFields([{ key: 'repository', label: 'Repository', type: 'text' }])).toBe('the source kind\'s settings.fields declares repository, which every source has.');
    expect(withFields([{ key: 'namespace.default', label: 'Namespace', type: 'text' }])).toBe('the source kind\'s settings.fields declares namespace.default, which every source has.');
  });
});

describe('PluginRegistry with included plugins', () => {
  /** Writes included plugin `id` into the install's included folder, with `extra` in its manifest and with `server` its server module. */
  function writeIncluded(id: string, name: string, server: string | null, extra: Record<string, unknown> = {}): string {
    const dir = join(temp.home, 'included', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, MANIFEST), JSON.stringify({ id, name, version: '1.0.0', ...(server === null ? {} : { server: 'server.mjs' }), ...extra }));
    if (server !== null) writeFileSync(join(dir, 'server.mjs'), server);
    return join(temp.home, 'included');
  }

  it("lists settings.json's plugins first, then the included by name wherever their keys are, each on as this environment chose or by its default", async () => {
    writeIncluded('zed', 'Alpha meter', sources(source('alpha')), { defaultOn: true });
    const folder = writeIncluded('beta', 'Beta meter', sources(source('beta')));
    const chosen = new Map<string, boolean>();
    const registry = new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS, 'bash', { folder, enabled: (id, defaultOn) => chosen.get(id) ?? defaultOn });

    expect(registry.includes('beta') && registry.includes('zed') && !registry.includes('forum')).toBe(true);

    const set = await registry.use([{ id: 'beta', options: {} }, writePlugin('forum', sources(source('forum')))]);

    expect(set.plugins.map((one) => [one.id, one.included === true, one.disabled === true])).toEqual([['forum', false, false], ['zed', true, false], ['beta', true, true]]);
    expect(set.all().map((one) => one.kind)).toEqual(['github', 'zoho', 'forum', 'alpha']);
    // An off included plugin is no reason to warn of every unknown kind; it is named where a source's kind is unknown.
    expect(set.waits).toEqual([]);
    expect(registry.makeSource('support', { ...SOURCE, kind: 'beta' }, LINK_KINDS)).toEqual({ error: 'Volant Code has no source kind beta. Included plugins that are off in this environment: Beta meter.' });

    chosen.set('beta', true);
    chosen.set('zed', false);
    expect((await registry.use([])).plugins.map((one) => [one.id, one.disabled === true])).toEqual([['zed', true], ['beta', false]]);
  });

  it("runs an included plugin from its own folder whatever settings.json names for its ID, with a warning on the folder or release", async () => {
    const folder = writeIncluded('forum', 'Forum', sources(source('forum')), { defaultOn: true });
    writePlugin('forum', sources(source('elsewhere')));
    const registry = new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS, 'bash', { folder, enabled: (_id, defaultOn) => defaultOn });
    const set = await registry.use([{ id: 'forum', path: '~/plugins/forum', options: {} }]);

    expect(set.all().map((one) => one.kind)).toEqual(['github', 'zoho', 'forum']);
    expect(problems(set)).toEqual([['plugins.forum', 'plugins.forum: Volant Code includes forum, so plugins.forum.path and release are not used.']]);
  });

  it('names a plugin settings.json holds only by its keys, which no one includes, as missing', async () => {
    const set = await new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS).use([{ id: 'gone', options: { days: 2 } }]);

    expect(problems(set)).toEqual([['plugins.gone', 'plugins.gone: Volant Code does not include the plugin, and settings.json has no folder or release for the plugin. Install the plugin, or remove its settings.']]);
  });
});
