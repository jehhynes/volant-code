import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginModule, PluginWorkItem } from '@volant/domain/contract/plugin';
import { PLUGIN_ANSWER_MAX } from '@volant/shared/routes/pluginRoutes';
import { pluginSet } from '../../sources/plugins.js';
import type { LoadedPlugin } from '../../sources/plugins.js';
import { PLUGIN_CALL_MS, PluginHost } from '../pluginHost.js';

const MANIFEST = { id: 'week-log', name: 'Week log', version: '1.0.0', protocol: 1, routes: { summary: { scope: 'page' as const }, slow: { scope: 'page' as const }, big: { scope: 'page' as const }, broken: { scope: 'page' as const } } };

/** Week log as its folder loaded, with `module` and `settings`. */
const loaded = (module: PluginModule, settings: Record<string, unknown> = {}): LoadedPlugin => ({ id: 'week-log', folder: '/plugins/week-log', manifest: MANIFEST, module, settings, error: null });

const item = (id: number, project: string, group: string, doneAt: number | null): PluginWorkItem => ({ id, title: `Item ${id}`, project, group, ticket: null, playbook: null, links: [], session: null, createdAt: 1, doneAt });

const ITEMS = [item(1, 'acme', 'done', 500), item(2, 'acme', 'progress', null), item(3, 'other', 'done', 900), item(4, 'acme', 'done', 50)];

function host() {
  const logs: string[] = [];
  const asked: Array<readonly string[]> = [];
  const made = new PluginHost({
    log: (line) => logs.push(line),
    workItems: (projects) => {
      asked.push(projects);
      return ITEMS.filter((one) => projects.includes(one.project));
    },
  });

  return { made, logs, asked };
}

const PAGE = { projects: ['acme'], local: true };

afterEach(() => vi.useRealTimers());

describe('PluginHost', () => {
  it("runs a declared route with the page's projects' work items, filtered by group and time", async () => {
    const { made, asked } = host();

    await made.sync(pluginSet([loaded({ create: () => ({ routes: { summary: async (input, call) => ({ input, local: call.local, items: (await call.workItems.list({ groups: ['done'], since: 100 })).map((one) => one.id) }) } }) })]));

    expect(await made.call('week-log', 'summary', { days: 3 }, PAGE)).toEqual({ value: { input: { days: 3 }, local: true, items: [1] } });
    expect(asked).toEqual([['acme']]);
  });

  it('refuses a route the manifest does not declare, one the instance lacks, and a plugin that does not run, with no handler run', async () => {
    const { made } = host();
    const ran = vi.fn(async () => 'ran');

    await made.sync(pluginSet([loaded({ create: () => ({ routes: { undeclared: ran, constructor: ran } as never }) })]));

    expect(await made.call('week-log', 'undeclared', null, PAGE)).toEqual({ error: 'The plugin week-log has no route undeclared.' });
    expect(await made.call('week-log', 'constructor', null, PAGE)).toEqual({ error: 'The plugin week-log has no route constructor.' });
    expect(await made.call('week-log', 'summary', null, PAGE)).toEqual({ error: 'The plugin week-log has no route summary.' });
    expect(await made.call('notes', 'summary', null, PAGE)).toEqual({ error: 'The plugin notes is not running here.' });
    expect(ran).not.toHaveBeenCalled();
  });

  it("gives a handler's throw, a timeout and an answer too large as the call's error, each with a log line", async () => {
    vi.useFakeTimers();
    const { made, logs } = host();

    await made.sync(pluginSet([loaded({ create: () => ({ routes: { broken: async () => { throw new Error('no board'); }, slow: () => new Promise(() => {}), big: async () => 'x'.repeat(PLUGIN_ANSWER_MAX) } }) })]));

    expect(await made.call('week-log', 'broken', null, PAGE)).toEqual({ error: 'no board' });
    const slow = made.call('week-log', 'slow', null, PAGE);

    await vi.advanceTimersByTimeAsync(PLUGIN_CALL_MS);
    expect(await slow).toEqual({ error: `gave no answer in ${PLUGIN_CALL_MS / 1000} s.` });
    expect(await made.call('week-log', 'big', null, PAGE)).toEqual({ error: `its answer is larger than ${PLUGIN_ANSWER_MAX} characters.` });
    expect(logs).toEqual(['plugins: week-log: route broken: no board', `plugins: week-log: route slow: gave no answer in ${PLUGIN_CALL_MS / 1000} s.`, `plugins: week-log: route big: its answer is larger than ${PLUGIN_ANSWER_MAX} characters.`]);
  });

  it('makes a plugin again after its keys change, stopping the one before, and stops each it no longer names and all at shutdown', async () => {
    const { made } = host();
    const events: string[] = [];
    const module: PluginModule = {
      create: (settings) => {
        events.push(`create ${JSON.stringify(settings)}`);
        return { stop: () => void events.push(`stop ${JSON.stringify(settings)}`) };
      },
    };

    await made.sync(pluginSet([loaded(module, { days: 7 })]));
    await made.sync(pluginSet([loaded(module, { days: 7 })]));
    await made.sync(pluginSet([loaded(module, { days: 3 })]));
    await made.sync(pluginSet([]));
    await made.sync(pluginSet([loaded(module, { days: 1 })]));
    await made.stop();

    expect(events).toEqual(['create {"days":7}', 'stop {"days":7}', 'create {"days":3}', 'stop {"days":3}', 'create {"days":1}', 'stop {"days":1}']);
  });

  it("takes a reloaded manifest's routes while its instance, of the same module and keys, stays", async () => {
    const { made } = host();
    const create = vi.fn(() => ({ routes: { summary: async () => 'summary', other: async () => 'other' } }));
    const module: PluginModule = { create };
    const routes = { other: { scope: 'page' as const } };

    await made.sync(pluginSet([loaded(module)]));
    await made.sync(pluginSet([{ ...loaded(module), manifest: { ...MANIFEST, routes } }]));

    expect([await made.call('week-log', 'other', null, PAGE), await made.call('week-log', 'summary', null, PAGE), create.mock.calls.length]).toEqual([{ value: 'other' }, { error: 'The plugin week-log has no route summary.' }, 1]);
  });

  it("keeps why create failed as the plugin's problem, and makes none for keys with issues", async () => {
    const { made, logs } = host();
    const create = vi.fn(() => ({}));

    await made.sync(pluginSet([{ ...loaded({ create }), settings: null }]));
    expect(create).not.toHaveBeenCalled();

    await made.sync(pluginSet([loaded({ create: () => { throw new Error('no token'); } })]));
    expect(made.error('week-log')).toBe('its create failed: no token');
    expect(logs).toEqual(['plugins: week-log: its create failed: no token']);
    expect(await made.call('week-log', 'summary', null, PAGE)).toEqual({ error: 'The plugin week-log is not running here.' });
  });
});
