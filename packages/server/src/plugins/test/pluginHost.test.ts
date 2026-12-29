import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginModule, PluginPorts, PluginWorkItem } from '@volant/domain/contract/plugin';
import { PLUGIN_ANSWER_MAX } from '@volant/shared/routes/pluginRoutes';
import { pluginSet } from '../../sources/plugins.js';
import type { LoadedPlugin } from '../../sources/plugins.js';
import { PLUGIN_CALL_MS, PluginHost } from '../pluginHost.js';

const MANIFEST = { id: 'week-log', name: 'Week log', version: '1.0.0' };

/** Week log as its folder loaded, with `module` and `settings`. */
const loaded = (module: PluginModule, settings: Record<string, unknown> = {}): LoadedPlugin => ({ id: 'week-log', folder: '/plugins/week-log', manifest: MANIFEST, module, settings, error: null });

const item = (id: number, project: string, group: string, doneAt: number | null): PluginWorkItem => ({ id, title: `Item ${id}`, project, group, ticket: null, playbook: null, links: [], session: null, createdAt: 1, doneAt });

const ITEMS = [item(1, 'acme', 'done', 500), item(2, 'acme', 'progress', null), item(3, 'other', 'done', 900), item(4, 'acme', 'done', 50)];

function host() {
  const logs: string[] = [];
  const asked: Array<readonly string[]> = [];
  const sent: Array<[string, string, unknown]> = [];
  const open: string[] = [];
  const made = new PluginHost({
    log: (line) => logs.push(line),
    workItems: (projects) => {
      asked.push(projects);
      return ITEMS.filter((one) => projects.includes(one.project));
    },
    events: { pages: () => open, notify: (key, event, payload) => void sent.push([key, event.name, payload]) },
    usage: { holder: () => 5, sessions: () => ({ bytes: 7, count: 1 }) },
  });

  return { made, logs, asked, sent, open };
}

const PAGE = { projects: ['acme'], local: true };

afterEach(() => vi.useRealTimers());

it("reads a plugin its own secret as it is at each use", async () => {
  const kept = new Map([['week-log.key', 'first'], ['notes.key', 'another plugin’s']]);
  const made = new PluginHost({ log: () => {}, workItems: () => [], secret: (id, key) => kept.get(`${id}.${key}`) ?? null });

  await made.sync(pluginSet([loaded({ create: (_settings, { secret }) => ({ routes: { read: async () => [secret('key'), secret('other')] } }) })]));
  expect(await made.call('week-log', 'read', null, PAGE)).toEqual({ value: ['first', null] });
  kept.set('week-log.key', 'second');
  expect(await made.call('week-log', 'read', null, PAGE)).toEqual({ value: ['second', null] });
});

it('gives a plugin its server: the home it serves, the build it runs and the one installed, and where a build from source comes from', async () => {
  const server = { home: '/home/alex', source: { checkout: '/home/alex/volant-code', commit: 'c1' }, build: 'b1', installedBuild: () => 'b2' };
  const made = new PluginHost({ log: () => {}, workItems: () => [], server });

  await made.sync(pluginSet([loaded({ create: (_settings, ports) => ({ routes: { server: async () => ({ ...ports.server, installed: ports.server.installedBuild() }) } }) })]));
  expect(await made.call('week-log', 'server', null, PAGE)).toEqual({ value: { home: '/home/alex', source: server.source, build: 'b1', installed: 'b2' } });
});

describe("a plugin's messages, notice and tracked work", () => {
  /** A host whose server is up once `up` is called, with what it sent, ran and how often the notices changed. */
  function linked(sendToEnvironments = async (id: string, data: unknown) => [{ machine: 'laptop', error: `${id} ${JSON.stringify(data)}` }] as Array<{ machine: string; error: string | null }>) {
    let up: () => void = () => {};
    const seen = { sent: 0, ran: [] as string[], changes: 0 };
    const made = new PluginHost({
      log: () => {},
      workItems: () => [],
      up: new Promise<void>((resolve) => (up = resolve)),
      sendToEnvironments: (id, data) => (seen.sent++, sendToEnvironments(id, data)),
      run: (label, work) => (seen.ran.push(label), work()),
      noticesChanged: () => seen.changes++,
    });

    return { made, seen, up: () => up() };
  }

  it('sends once the server is up, with each answer, and nothing once the instance stopped', async () => {
    const { made, seen, up } = linked();
    let ports!: PluginPorts;

    await made.sync(pluginSet([loaded({ create: (_settings, given) => ((ports = given), {}) })]));

    const first = ports.environments.send({ commit: 'c1' });

    await new Promise((resolve) => setImmediate(resolve));
    expect(seen.sent).toBe(0);
    up();
    expect(await first).toEqual([{ machine: 'laptop', error: 'week-log {"commit":"c1"}' }]);
    await made.sync(pluginSet([]));
    expect(await ports.environments.send(1)).toEqual([]);
    expect(seen.sent).toBe(1);
  });

  it('gives a message to the running plugin that takes them, and says when none does', async () => {
    const { made } = linked();
    const heard: unknown[] = [];

    await made.sync(pluginSet([loaded({ create: (_settings, { environments }) => (environments.received((machine, data) => heard.push([machine, data])), {}) })]));
    expect([made.receive('week-log', 'laptop', { commit: 'c1' }), made.receive('notes', 'laptop', 1)]).toEqual([true, false]);
    await made.sync(pluginSet([]));
    expect(made.receive('week-log', 'laptop', 2)).toBe(false);
    await made.sync(pluginSet([loaded({ create: () => ({}) })]));
    expect(made.receive('week-log', 'laptop', 3)).toBe(false);
    expect(heard).toEqual([['laptop', { commit: 'c1' }]]);
  });

  it('keeps one notice a plugin, which its null and its stop take away, and runs its work as an operation of the server', async () => {
    const { made, seen } = linked();
    let ports!: PluginPorts;
    const plugin = loaded({ create: (_settings, given) => ((ports = given), {}) });

    await made.sync(pluginSet([plugin]));
    ports.notice('One.');
    ports.notice('Two.');
    ports.notice('Two.');
    expect([made.notices(), seen.changes]).toEqual([[{ id: 'week-log', name: 'Week log', text: 'Two.' }], 2]);
    ports.notice(null);
    expect([made.notices(), seen.changes]).toEqual([[], 3]);
    expect(await ports.run('the week is being logged', async () => 7)).toBe(7);
    expect(seen.ran).toEqual(['the week is being logged']);
    ports.notice('Three.');
    await made.sync(pluginSet([]));
    ports.notice('Late.');
    expect([made.notices(), seen.changes]).toEqual([[], 5]);
  });
});

describe('PluginHost', () => {
  it("runs a declared route with the page's projects' work items, filtered by group and time", async () => {
    const { made, asked } = host();

    await made.sync(pluginSet([loaded({ create: () => ({ routes: { summary: async (input, call) => ({ input, local: call.local, items: (await call.workItems.list({ groups: ['done'], since: 100 })).map((one) => one.id) }) } }) })]));

    expect(await made.call('week-log', 'summary', { days: 3 }, PAGE)).toEqual({ value: { input: { days: 3 }, local: true, items: [1] } });
    expect(asked).toEqual([['acme']]);
  });

  it('refuses a route the instance lacks, an inherited name, and a plugin that does not run, with no handler run', async () => {
    const { made } = host();
    const ran = vi.fn(async () => 'ran');

    await made.sync(pluginSet([loaded({ create: () => ({ routes: { other: ran } }) })]));

    expect(await made.call('week-log', 'constructor', null, PAGE)).toEqual({ error: 'The plugin week-log has no route constructor.' });
    expect(await made.call('week-log', 'summary', null, PAGE)).toEqual({ error: 'The plugin week-log has no route summary.' });
    expect(await made.call('notes', 'summary', null, PAGE)).toEqual({ error: 'The plugin notes is not running on this environment.' });
    expect(ran).not.toHaveBeenCalled();
  });

  it("gives a handler's throw, a timeout and an answer too large as the call's error, each with a log line", async () => {
    vi.useFakeTimers();
    const { made, logs } = host();

    await made.sync(pluginSet([loaded({ create: () => ({ routes: { broken: async () => { throw new Error('no board'); }, slow: () => new Promise(() => {}), big: async () => 'x'.repeat(PLUGIN_ANSWER_MAX) } }) })]));

    expect(await made.call('week-log', 'broken', null, PAGE)).toEqual({ error: 'no board' });
    const slow = made.call('week-log', 'slow', null, PAGE);

    await vi.advanceTimersByTimeAsync(PLUGIN_CALL_MS);
    expect(await slow).toEqual({ error: `gave no answer within ${PLUGIN_CALL_MS / 1000} seconds.` });
    expect(await made.call('week-log', 'big', null, PAGE)).toEqual({ error: `the plugin's answer is larger than ${PLUGIN_ANSWER_MAX.toLocaleString('en-US')} characters.` });
    expect(logs).toEqual(['plugins: week-log: route broken: no board', `plugins: week-log: route slow: gave no answer within ${PLUGIN_CALL_MS / 1000} seconds.`, `plugins: week-log: route big: the plugin's answer is larger than ${PLUGIN_ANSWER_MAX.toLocaleString('en-US')} characters.`]);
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

  it("tells an instance of each page's stream opening and closing, and sends its page events to one page", async () => {
    const { made, sent, open } = host();
    const heard: string[] = [];
    let usage = '';
    let kept: (data: unknown) => void = () => {};

    open.push('page-a');
    await made.sync(pluginSet([loaded({
      create: (_settings, ports) => {
        usage = `${ports.usage.holder()} ${ports.usage.sessions().bytes}`;
        heard.push(`pages ${ports.pages.pages().join(',')}`);
        ports.pages.opened((key, send) => (heard.push(`opened ${key}`), (kept = send), send({ hi: key })));
        ports.pages.closed((key) => heard.push(`closed ${key}`));
        ports.pages.send('page-a', 1);
        return {};
      },
    })]));
    made.opened('page-b', (event, payload) => sent.push(['page-b', event.name, payload]));
    made.closed('page-b');
    await made.sync(pluginSet([]));
    made.opened('page-c', () => heard.push('sent after stop'));
    // A sender kept past the instance's stop sends nothing.
    kept('late');

    expect([usage, heard]).toEqual(['5 7', ['pages page-a', 'opened page-b', 'closed page-b']]);
    expect(sent).toEqual([['page-a', 'plugin', { plugin: 'week-log', data: 1 }], ['page-b', 'plugin', { plugin: 'week-log', data: { hi: 'page-b' } }]]);
  });

  it('drops what a create that threw registered', async () => {
    const { made, sent } = host();
    const heard: string[] = [];

    await made.sync(pluginSet([loaded({
      create: (_settings, ports) => {
        ports.pages.opened((key) => heard.push(key));
        // Sent before it threw, so the page hears it; nothing after.
        ports.pages.send('page-a', 'early');
        throw new Error('no token');
      },
    })]));
    made.opened('page-a', () => {});

    expect([heard, sent, made.error('week-log')]).toEqual([[], [['page-a', 'plugin', { plugin: 'week-log', data: 'early' }]], 'the plugin\'s create function failed: no token']);
  });

  it("logs a stream handler's throw and goes on to the next plugin", async () => {
    const { made, logs } = host();
    const heard: string[] = [];
    const throws = { ...loaded({ create: (_settings, ports) => (ports.pages.opened(() => { throw new Error('bad open'); }), {}) }) };
    const other = { ...loaded({ create: (_settings, ports) => (ports.pages.opened((key) => heard.push(key)), {}) }), id: 'notes', manifest: { ...MANIFEST, id: 'notes' } };

    await made.sync(pluginSet([throws, other]));
    made.opened('page-a', () => {});

    expect([heard, logs]).toEqual([['page-a'], ['plugins: week-log: bad open']]);
  });

  it("keeps why create failed as the plugin's problem, and makes none for keys with issues", async () => {
    const { made, logs } = host();
    const create = vi.fn(() => ({}));

    await made.sync(pluginSet([{ ...loaded({ create }), settings: null }]));
    expect(create).not.toHaveBeenCalled();

    await made.sync(pluginSet([loaded({ create: () => { throw new Error('no token'); } })]));
    expect(made.error('week-log')).toBe('the plugin\'s create function failed: no token');
    expect(logs).toEqual(['plugins: week-log: the plugin\'s create function failed: no token']);
    expect(await made.call('week-log', 'summary', null, PAGE)).toEqual({ error: 'The plugin week-log is not running on this environment.' });
  });
});
