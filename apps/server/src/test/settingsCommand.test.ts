import { describe, expect, it } from 'vitest';
import { PLUGIN_USAGE, runPlugin, runSettings, runSource, SETTINGS_USAGE, SOURCE_USAGE } from '../settingsCommand.js';
import type { SettingsCommandDeps } from '../settingsCommand.js';

/** Runs a command against a server stub that answers `reply`, with `draft.json` holding `{"ui":{}}`. */
async function run(command: typeof runSettings, argv: string[], reply: Awaited<ReturnType<SettingsCommandDeps['post']>>) {
  const posted: Array<{ path: string; body: unknown }> = [];
  const out: string[] = [];
  const err: string[] = [];
  const files: Record<string, string> = { 'draft.json': '{"ui":{}}', 'broken.json': '{"plugins": sk-secret-key}' };
  const code = await command(argv, {
    post: async (path, body) => (posted.push({ path, body }), reply),
    noServer: () => 'The Volant Code server is not running',
    readText: (path) => {
      const text = files[path];

      if (text === undefined) throw new Error('ENOENT: no such file');
      return text;
    },
    writeNew: (path, text) => {
      if (files[path] !== undefined) throw new Error('EEXIST: file already exists');
      files[path] = text;
    },
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });

  return { code, posted, out: out.join(''), err: err.join(''), ...(files['new.json'] === undefined ? {} : { written: files['new.json'] }) };
}

const ok = (body: unknown) => ({ status: 200, error: null, body });

describe('runSettings', () => {
  it('writes the current settings to a new file and prints the version they were read at', async () => {
    expect(await run(runSettings, ['read', 'new.json'], ok({ settings: { ui: {} }, version: 'v1' }))).toEqual({ code: 0, posted: [{ path: '/settings/read', body: {} }], out: 'version: v1\n', err: '', written: '{\n  "ui": {}\n}\n' });
    expect(await run(runSettings, ['read', 'new.json'], ok({ settings: {}, version: null }))).toMatchObject({ out: 'version: none\n' });
    expect(await run(runSettings, ['read', 'draft.json'], ok({ settings: {}, version: 'v1' }))).toMatchObject({ code: 1, out: '', err: 'draft.json could not be written: EEXIST: file already exists\n' });
  });

  it('lists a draft\'s issues, and fails only on one that refuses a save', async () => {
    const warning = { path: 'repos[0].folder', message: 'No checkout.', scope: 'warning' };
    const error = { path: 'ui', message: 'ui must be an object.', scope: 'file' };

    expect(await run(runSettings, ['check', 'draft.json'], ok({ issues: [warning] }))).toEqual({
      code: 0,
      posted: [{ path: '/settings/check', body: { settings: { ui: {} } } }],
      out: 'warning: No checkout.\n',
      err: '',
    });
    expect(await run(runSettings, ['check', 'draft.json'], ok({ issues: [error] }))).toMatchObject({ code: 3, out: 'error: ui must be an object.\n' });
    expect(await run(runSettings, ['check', 'draft.json'], ok({ issues: [] }))).toMatchObject({ code: 0, out: 'No issues.\n' });
  });

  it('saves over the version named, none being a file that does not exist yet', async () => {
    expect(await run(runSettings, ['save', 'draft.json', '--version', 'v1'], ok({ saved: true, version: 'v2' }))).toMatchObject({
      code: 0,
      posted: [{ path: '/settings/save', body: { settings: { ui: {} }, version: 'v1' } }],
      out: 'saved\nversion: v2\n',
    });
    expect((await run(runSettings, ['save', 'draft.json', '--version', 'none'], ok({ saved: true, version: 'v2' }))).posted[0]!.body).toMatchObject({ version: null });
  });

  it('says why a save was refused, or saved without taking effect', async () => {
    expect(await run(runSettings, ['save', 'draft.json', '--version', 'v1'], { status: 409, error: 'settings.json changed on disk.', body: null })).toMatchObject({ code: 3, out: '', err: 'Refused: settings.json changed on disk.\n' });
    expect(await run(runSettings, ['save', 'draft.json', '--version', 'v1'], ok({ saved: true, version: 'v2', problem: 'It did not take effect.' }))).toMatchObject({ code: 3, out: '', err: 'It did not take effect.\n' });
  });

  it('posts nothing for bad usage or a draft it cannot read, and says when no server runs', async () => {
    for (const argv of [[], ['check'], ['check', 'draft.json', 'x'], ['save', 'draft.json'], ['save', 'draft.json', '--version'], ['load', 'draft.json']]) {
      expect(await run(runSettings, argv, null)).toEqual({ code: 1, posted: [], out: '', err: SETTINGS_USAGE });
    }

    expect(await run(runSettings, ['check', 'missing.json'], null)).toMatchObject({ code: 1, posted: [], err: 'missing.json could not be read: ENOENT: no such file\n' });

    const broken = await run(runSettings, ['check', 'broken.json'], null);

    expect(broken).toMatchObject({ code: 1, posted: [], err: expect.stringMatching(/^broken\.json is not valid JSON/) });
    expect(broken.err).not.toContain('sk-');
    expect(await run(runSettings, ['check', 'draft.json'], null)).toMatchObject({ code: 2, err: 'The Volant Code server is not running, so the command was not run.\n' });
  });
});

describe('runSource', () => {
  it('lists the tickets a draft\'s source reads, one per line', async () => {
    const tickets = [{ ref: '#1', title: 'Fix login', url: 'https://x/1', state: 'assigned' }, { ref: '#2', title: 'Export', url: 'https://x/2', state: 'pool' }];

    expect(await run(runSource, ['check', 'work', 'draft.json'], ok({ tickets }))).toEqual({
      code: 0,
      posted: [{ path: '/source/check', body: { name: 'work', settings: { ui: {} } } }],
      out: 'assigned\t#1\tFix login\thttps://x/1\npool\t#2\tExport\thttps://x/2\n',
      err: '',
    });
    expect((await run(runSource, ['check', 'work', 'draft.json'], ok({ tickets: [] }))).out).toBe('No tickets.\n');
  });

  it('refuses bad usage and passes on why the source could not be read', async () => {
    expect(await run(runSource, ['check', 'work'], null)).toEqual({ code: 1, posted: [], out: '', err: SOURCE_USAGE });
    expect(await run(runSource, ['check', 'work', 'draft.json'], { status: 409, error: 'gh is signed out.', body: null })).toMatchObject({ code: 3, err: 'Refused: gh is signed out.\n' });
  });
});

describe('runPlugin', () => {
  it('says that the plugin runs, or why it does not', async () => {
    expect(await run(runPlugin, ['reload', 'acme'], ok({ problem: null }))).toEqual({ code: 0, posted: [{ path: '/plugin/reload', body: { id: 'acme' } }], out: 'acme runs.\n', err: '' });
    expect(await run(runPlugin, ['reload', 'acme'], ok({ problem: 'url must be set.' }))).toMatchObject({ code: 3, out: '', err: 'acme does not run: url must be set.\n' });
    expect(await run(runPlugin, ['reload'], null)).toEqual({ code: 1, posted: [], out: '', err: PLUGIN_USAGE });
  });
});
