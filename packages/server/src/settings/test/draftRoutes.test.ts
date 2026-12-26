import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DRAFT_CHECK, DRAFT_READ, DRAFT_SAVE, SOURCE_CHECK } from '@volant/shared/routes/controlRoutes';
import { routeOf, start, temp, toggleSource, useAppHome, writeSettings } from '../../test/appFixtures.js';
import { until } from '../../test/helpers.js';

useAppHome();

/** A server that runs the `acme` plugin, whose source lists one ticket named by its `queue` and writes each poll to `polls`. */
async function setup() {
  const dir = join(temp.home, 'acme');
  const polls = join(temp.home, 'polls');

  mkdirSync(dir);
  writeFileSync(polls, '');
  writeFileSync(join(dir, 'volant-plugin.json'), JSON.stringify({ id: 'acme', name: 'Acme', version: '1.0.0', server: 'server.mjs' }));
  writeFileSync(
    join(dir, 'server.mjs'),
    `import { appendFileSync } from 'node:fs';
    export default { sources: [{ kind: 'acme', label: 'Acme', settings: { fields: [{ key: 'queue', label: 'Queue', type: 'text' }], parse: (value) => ({ value, issues: [] }) },
      create: (name, { queue }) => ({ name, context: async () => ({ context: '' }), poll: async (current) => {
        appendFileSync(${JSON.stringify(polls)}, name + ' ' + queue + ' ' + current.length + '\\n');
        if (queue === 'down') return { error: 'Acme did not answer.' };
        const ticket = { sourceKey: queue, ref: 'A-' + queue, repo: '', sourceId: null, title: 'From ' + queue, url: 'https://acme.example/' + queue, sortAt: null, enteredAt: null };
        return { tickets: [{ ...ticket, assigned: true, pool: false }, { ...ticket, sourceKey: queue + '2', ref: 'A-' + queue + '2', assigned: false, pool: true }] };
      } }) }] };`,
  );
  writeSettings({ plugins: { acme: { path: '~/acme' } }, sources: { work: { kind: 'acme', queue: 'inbox', pollIntervalSeconds: 3600 } } });

  const app = await start();

  const file = join(temp.home, '.volant', 'settings.json');

  return { app, file, polled: () => readFileSync(polls, 'utf8').split('\n').filter(Boolean), draft: () => JSON.parse(readFileSync(file, 'utf8')) as { sources: Record<string, Record<string, unknown>>; ui?: unknown } };
}

it("lists a draft source's tickets, for a new source and a change to one that is on, leaving the settings, polls and tickets in force", async () => {
  const { app, file, polled, draft } = await setup();
  const check = (settings: unknown, name: string) => routeOf(app, SOURCE_CHECK.path)({ settings, name });

  await toggleSource(app, { name: 'work', enabled: true });
  await until(() => (app.store.work.currentTickets('work').length === 2 ? true : null));

  const before = readFileSync(file, 'utf8');
  const next = draft();

  next.sources['work']!['queue'] = 'backlog';
  next.sources['extra'] = { ...next.sources['work'], queue: 'new' };

  expect(await check(next, 'work')).toEqual({
    status: 200,
    body: { tickets: [{ ref: 'A-backlog', title: 'From backlog', url: 'https://acme.example/backlog', state: 'assigned' }, { ref: 'A-backlog2', title: 'From backlog', url: 'https://acme.example/backlog', state: 'pool' }] },
  });
  expect(await check(next, 'extra')).toMatchObject({ status: 200, body: { tickets: [{ ref: 'A-new' }, { ref: 'A-new2' }] } });

  // The check of the source in force gets its stored tickets, as its own poll would; a new source has none.
  expect(polled()).toEqual(['work inbox 0', 'work backlog 2', 'extra new 0']);
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(app.store.work.currentTickets('work').map((ticket) => ticket.ref).sort()).toEqual(['A-inbox', 'A-inbox2']);
});

it('says why a draft source gives no tickets', async () => {
  const { app, draft } = await setup();
  const check = (settings: unknown, name: string) => routeOf(app, SOURCE_CHECK.path)({ settings, name });
  const down = draft();

  down.sources['work']!['queue'] = 'down';

  expect(await check(down, 'work')).toEqual({ status: 409, body: { error: 'Acme did not answer.' } });
  expect(await check(draft(), 'other')).toEqual({ status: 409, body: { error: 'The draft has no source named other.' } });
  down.sources['work']!['kind'] = 'nowhere';
  expect(await check(down, 'work')).toMatchObject({ status: 409, body: { error: expect.stringContaining('nowhere') } });
  expect(await check([], 'work')).toMatchObject({ status: 409 });
});

it('checks a draft without writing it, and saves it only over the version it was made from', async () => {
  const { app, file, draft } = await setup();
  const check = (settings: unknown) => routeOf(app, DRAFT_CHECK.path)({ settings });
  const save = (settings: unknown, version: unknown) => routeOf(app, DRAFT_SAVE.path)({ settings, version });
  const before = readFileSync(file, 'utf8');
  const { settings: base, version } = (await routeOf(app, DRAFT_READ.path)({})).body as { settings: unknown; version: string };
  const checked = (await check({ ...draft(), ui: { extremeEffort: 'yes' } })).body as { issues: { path: string; scope: string }[] };

  expect(base).toEqual(draft());

  expect(checked.issues).toEqual([expect.objectContaining({ path: 'ui.extremeEffort', scope: 'file' })]);
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(await save({ ...draft(), ui: { extremeEffort: 'yes' } }, version)).toMatchObject({ status: 409 });
  expect(readFileSync(file, 'utf8')).toBe(before);

  expect(await save({ ...draft(), ui: { extremeEffort: true } }, version)).toMatchObject({ status: 200, body: { saved: true } });
  expect(draft().ui).toEqual({ extremeEffort: true });

  // The first version is out of date now, as after a save in Settings.
  appendFileSync(file, '\n');
  expect(await save({ ...draft(), ui: {} }, version)).toMatchObject({ status: 409, body: { error: expect.stringContaining('changed on disk') } });
  expect(draft().ui).toEqual({ extremeEffort: true });
});

it('says where settings.json is broken without quoting it', async () => {
  const { app, file } = await setup();

  writeFileSync(file, '{"plugins": sk-secret-key}');

  const reply = await routeOf(app, DRAFT_READ.path)({});

  expect(reply).toMatchObject({ status: 409, body: { error: expect.stringMatching(/^settings\.json is not valid JSON/) } });
  expect(JSON.stringify(reply)).not.toContain('sk-');
});
