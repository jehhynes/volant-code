import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DRAFT_CHECK, DRAFT_READ, DRAFT_SAVE, PLUGIN_LOAD, SOURCE_CHECK } from '@volant/shared/routes/controlRoutes';
import { PLUGIN_SECRET } from '@volant/shared/routes/settingsRoutes';
import { checkIssues } from '../../settings/config.js';
import { PluginRegistry, pluginSet } from '../../sources/plugins.js';
import { closers, routeOf, start, temp, useAppHome, writeSettings } from '../../test/appFixtures.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { BUILT_IN_PLUGINS } from '../../test/sourcePlugins.js';

const ROOT = join(import.meta.dirname, '../../../../..');

useAppHome();

it('are not taken for an included plugin', () => {
  expect(new PluginRegistry(ROOT, undefined, [], 'bash', { folder: ROOT, enabled: () => true }).includes('skills')).toBe(false);
});

describe('the setup skill', () => {
  it('gives an example that Settings saves without an error or a warning, and that starts no work by itself', () => {
    const example = JSON.parse(readFileSync(join(ROOT, 'skills', 'setup', 'settings-example.json'), 'utf8')) as { playbooks: Record<string, { kind?: string; autoStart?: boolean }> };
    const tasks = Object.values(example.playbooks).filter((playbook) => playbook.kind !== 'triage');

    expect(checkIssues(example, BUILT_IN_HARNESSES, new Set(['github']), {}, pluginSet([], BUILT_IN_PLUGINS))).toEqual([]);
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.map((playbook) => playbook.autoStart)).toEqual(tasks.map(() => false));
  });
});

describe('the plugin skill', () => {
  /** A tracker of two pages that takes the key `good`, and records each request's method. */
  async function tracker() {
    const methods: string[] = [];
    const ticket = (id: number, status = 'Open') => ({ id, key: `T-${id}`, title: `Ticket ${id}`, url: `https://tracker.example.com/T-${id}`, assignee: 'me', status });
    const server = createServer((request, response) => {
      const url = new URL(request.url!, 'http://tracker');

      methods.push(request.method!);
      response.statusCode = request.headers.authorization === 'Bearer good' ? 200 : 401;
      response.end(JSON.stringify(response.statusCode === 401 ? { echo: request.headers.authorization } : url.searchParams.get('page') === '1' ? { items: [ticket(1), ticket(2, 'Closed')], nextPage: 2 } : { items: [ticket(3)] }));
    });

    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    closers.push(() => new Promise<void>((done) => server.close(() => done())));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, methods };
  }

  it('gives a template that runs while the operator keeps its default address, which settings leave out', async () => {
    cpSync(join(ROOT, 'skills', 'plugin', 'template'), join(temp.home, 'my-tracker'), { recursive: true });
    writeSettings({ plugins: { 'my-tracker': { path: '~/my-tracker' } } });

    const app = await start();
    const draft = { projects: { p: { name: 'P' } }, plugins: { 'my-tracker': { path: '~/my-tracker' } }, sources: { work: { projectKey: 'p', kind: 'my-tracker', user: 'me', statuses: ['Open'] } } };

    expect(await routeOf(app, DRAFT_CHECK.path)({ settings: draft })).toEqual({ status: 200, body: { issues: [] } });
  });

  it('gives a plugin that a saved draft adds and loads, and that a reload runs again after its files change', async () => {
    const folder = join(temp.home, 'volant-plugins', 'my-tracker');
    const file = join(folder, 'server.mjs');

    cpSync(join(ROOT, 'skills', 'plugin', 'template'), folder, { recursive: true });

    const app = await start();
    const { settings, version } = (await routeOf(app, DRAFT_READ.path)({})).body as { settings: Record<string, unknown>; version: string | null };
    const reload = () => routeOf(app, PLUGIN_LOAD.path)({ id: 'my-tracker' });

    expect(await reload()).toMatchObject({ body: { problem: 'settings.json does not name the plugin.' } });
    expect(await routeOf(app, DRAFT_SAVE.path)({ settings: { ...settings, plugins: { 'my-tracker': { path: '~/volant-plugins/my-tracker' } } }, version })).toMatchObject({ status: 200, body: { saved: true } });
    expect(await reload()).toEqual({ status: 200, body: { problem: null } });

    const good = readFileSync(file, 'utf8');

    writeFileSync(file, `${good}\nthrow new Error('Broken build.');`);
    expect(await reload()).toMatchObject({ body: { problem: expect.stringContaining('Broken build.') } });
    writeFileSync(file, `${good}\n// fixed`);
    expect(await reload()).toEqual({ status: 200, body: { problem: null } });
  });

  it('gives a template that loads as a plugin, reads the key kept in Settings at each use, and lists every page', async () => {
    const { url, methods } = await tracker();
    // An address only the draft names never gets the key.
    const elsewhere = await tracker();
    const lines: string[] = [];

    cpSync(join(ROOT, 'skills', 'plugin', 'template'), join(temp.home, 'my-tracker'), { recursive: true });
    writeSettings({ plugins: { 'my-tracker': { path: '~/my-tracker', url } } });

    const app = await start((line) => void lines.push(line));
    const draft = { projects: { p: { name: 'P' } }, plugins: { 'my-tracker': { path: '~/my-tracker', url: elsewhere.url } }, sources: { work: { projectKey: 'p', kind: 'my-tracker', user: 'me', statuses: ['Open'] } } };
    const check = () => routeOf(app, SOURCE_CHECK.path)({ settings: draft, name: 'work' });
    const key = (value: string) => routeOf(app, PLUGIN_SECRET.path)({ id: 'my-tracker', key: 'apiKey', value });

    expect(await check()).toEqual({ status: 409, body: { error: 'My tracker has no API key. Enter it in Settings › Plugins › My tracker.' } });
    expect(methods).toEqual([]);

    await key('wrong-key');

    const refused = await check();

    expect(refused).toMatchObject({ status: 409, body: { error: expect.stringContaining('refused the API key') } });
    expect(JSON.stringify([refused, lines])).not.toContain('wrong-key');

    await key('good');
    expect(await check()).toMatchObject({ status: 200, body: { tickets: [{ ref: 'T-1', state: 'assigned' }, { ref: 'T-2', state: 'other' }, { ref: 'T-3', state: 'assigned' }] } });
    expect(new Set(methods)).toEqual(new Set(['GET']));
    expect(elsewhere.methods).toEqual([]);
  });
});
