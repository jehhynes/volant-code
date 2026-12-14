import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PLUGIN_CALL, PLUGIN_FILE } from '@volant/shared/routes/pluginRoutes';
import { closers, routeOf, start, temp, useAppHome, writeSettings } from '../../test/appFixtures.js';
import { pluginWorkItems } from '../pluginRoutes.js';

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

  return { app, key: page, logs, hello: JSON.parse(hello.slice(hello.indexOf('data: ') + 6)) as Record<string, unknown> };
}

it("loads Week log from its folder, lists it in Settings and in hello, serves its frame's files and runs its route", async () => {
  const { app, key, logs, hello } = await weekLog(3);

  expect(logs).toContain('plugins: week-log: lists 3 days');
  // A plugin whose folder is missing shows its problem on itself alone.
  expect(hello['plugins']).toEqual([{ id: 'week-log', name: 'Week log', app: { icon: { codicon: 'calendar' }, entry: 'app.html' } }]);
  expect(await routeOf(app, '/v1/conversation/page-settings-read')({})).toMatchObject({ status: 200, body: { plugins: [
    { id: 'week-log', name: 'Week log', version: '1.0.0', adds: ['App', 'Routes: summary'], problem: null, fields: [expect.objectContaining({ key: 'days', label: 'Days to show' })] },
    { id: 'notes', name: 'notes', version: '', adds: [], problem: 'no volant-plugin.json at ~/plugins/notes.', fields: [] },
  ] } });

  const call = (body: unknown) => routeOf(app, PLUGIN_CALL.path)(body, { key, remote: false });

  expect(await call({ plugin: 'week-log', route: 'summary', input: {} })).toEqual({ status: 200, body: { value: { days: 3, items: [] } } });
  expect(await call({ plugin: 'week-log', route: 'other' })).toEqual({ status: 409, body: { error: 'The plugin week-log has no route other.' } });
  expect(await call({ plugin: 'notes', route: 'summary' })).toEqual({ status: 409, body: { error: 'The plugin notes is not running here.' } });

  const file = async (name: string) => {
    const reply = await app.routes!.find((one) => one.route.path === PLUGIN_FILE.path)!.answer({ name }, { key, remote: false });

    return reply.status === 200 && reply.artifact !== undefined && 'bytes' in reply.artifact ? { mime: reply.artifact.mime, sandboxed: reply.artifact.sandboxed, text: reply.artifact.bytes.toString('utf8').slice(0, 15) } : reply.status;
  };

  expect(await file('week-log/app.html')).toEqual({ mime: 'text/html; charset=utf-8', sandboxed: true, text: '<!doctype html>' });
  expect(await file('week-log/_volant/ui.js')).toEqual({ mime: 'text/javascript; charset=utf-8', sandboxed: true, text: '"use strict";\n(' });
  expect(await file('week-log/_volant/base.css')).toMatchObject({ mime: 'text/css; charset=utf-8', sandboxed: true });
  // Only the ui folder's files: not the manifest or the server module beside it, nor another plugin's, nor a frame file that is not there.
  for (const name of ['week-log/../volant-plugin.json', 'week-log/../server.mjs', 'week-log/', 'week-log/_volant/other.js', 'notes/app.html', 'week-log']) {
    expect(await file(name)).toBe(404);
  }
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
