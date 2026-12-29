import { t } from '@volant/shared/language/serverTexts';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../db/store.js';
import { PAGE_PROJECTS, SELECT } from '@volant/shared/routes/selectionRoutes';
import { AUTO_START_SET } from '@volant/shared/routes/listHeaderRoutes';
import { SETTINGS_PROJECT_AUTO_START } from '@volant/shared/routes/settingsRoutes';
import { TICKET_HISTORY } from '@volant/shared/routes/historyRoutes';
import { until } from './helpers.js';
import { closers, routeOf, start, temp, useAppHome, writeSettings, promptRow } from './appFixtures.js';

useAppHome();

/** Settings with two projects, acme first, and a repository each. */
const TWO = {
  projects: { acme: { name: 'ACME' }, contoso: { name: 'Contoso' } },
  repos: [
    { name: 'acme-app', folder: 'D:/acme', projectKey: 'acme' },
    { name: 'contoso-app', folder: 'D:/contoso', projectKey: 'contoso' },
  ],
};

type Frame = { type: string; [field: string]: unknown };

/** Starts the app with two projects and an ad-hoc work item in each; the work items' IDs by project. */
async function twoProjects() {
  writeSettings(TWO);
  const app = await start();
  const published = () => new Promise((done) => setImmediate(done));
  const made = (project: string, prompt: string): number => promptRow(app, prompt, { project, repoRoot: `D:/${project}` });
  const ids = { acme: made('acme', 'Fix the acme badge'), contoso: made('contoso', 'Fix the contoso form') };

  await app.activity.settled();
  await published();

  return { app, ids, published };
}

/** A page's stream, read as frames. */
function pageOf(app: Awaited<ReturnType<typeof start>>) {
  const frames: Frame[] = [];
  const key = app.page!.opened();
  const stream = app.conversation!(key, (frame) => frames.push(JSON.parse(frame.slice(frame.indexOf('data: ') + 6)) as Frame))!;

  closers.push(() => {
    stream.close();
    app.windowClosed!(key);
  });

  const rows = (frame: Frame | undefined) => ((frame?.['groups'] ?? []) as Array<{ rows: Array<{ workItemId: number | null; project: string }> }>).flatMap((group) => group.rows.map((row) => [row.workItemId, row.project]));

  return { key, frames, hellos: () => frames.filter((frame) => frame.type === 'hello'), rows };
}

describe('several projects in one environment', () => {
  it('shows a page the first project until it chooses another, with every project in its menu, and then the one it chose', async () => {
    const { app, ids } = await twoProjects();
    const page = pageOf(app);
    const first = page.hellos()[0];

    expect(page.rows(first)).toEqual([[ids.acme, 'acme']]);
    expect(first).toMatchObject({
      header: { project: { key: 'acme', name: 'ACME' }, repos: [{ name: 'acme-app', project: 'acme' }] },
      projects: [
        { key: 'acme', name: 'ACME', managedBy: null, waiting: false },
        { key: 'contoso', name: 'Contoso', managedBy: null, waiting: false },
      ],
    });

    expect(await routeOf(app, PAGE_PROJECTS.path)({ pageKey: page.key, projects: ['home-lab', 'contoso'] })).toEqual({ status: 200, body: { projects: ['contoso'] } });

    const chosen = page.hellos().at(-1);

    expect(page.rows(chosen)).toEqual([[ids.contoso, 'contoso']]);
    expect(chosen).toMatchObject({ header: { project: { key: 'contoso' }, repos: [{ name: 'contoso-app' }] } });
  });

  it("refuses to open another project's work item, and leaves the page as it was", async () => {
    const { app, ids } = await twoProjects();
    const page = pageOf(app);

    expect(await routeOf(app, SELECT.path)({ pageKey: page.key, scopeGen: 0, opId: 'o1', workItemId: ids.contoso })).toEqual({ status: 403, body: { error: t('access.otherProject.error'), code: 'out-of-scope' } });
    expect(await routeOf(app, SELECT.path)({ pageKey: page.key, scopeGen: 0, opId: 'o2', workItemId: ids.acme })).toMatchObject({ status: 200 });

    // Choosing the other project ends the selection of a work item in the first.
    await routeOf(app, PAGE_PROJECTS.path)({ pageKey: page.key, projects: ['contoso'] });
    expect(page.frames.filter((frame) => frame.type === 'scope').at(-1)).toMatchObject({ scope: null });
    expect(await routeOf(app, TICKET_HISTORY.path)({ pageKey: page.key, ticketId: app.store.work.workItem(ids.acme)!.ticketId })).toEqual({ status: 403, body: { error: t('access.otherProject.error'), code: 'out-of-scope' } });
  });

  it("raises a needs-you alert only on a page that shows the work item's project", async () => {
    const { app, ids, published } = await twoProjects();
    const page = pageOf(app);
    const needs = () => page.frames.filter((frame) => frame.type === 'needs').flatMap((frame) => (frame['items'] as Array<{ workItemId: number }>).map((item) => item.workItemId));

    await routeOf(app, PAGE_PROJECTS.path)({ pageKey: page.key, projects: ['contoso'] });

    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));

    writer.work.updateWorkItem(ids.acme, { status: 'in-review' });
    writer.work.updateWorkItem(ids.contoso, { status: 'in-review' });
    writer.close();
    promptRow(app, 'Rebuild', { repoRoot: 'D:/acme', project: 'acme' });
    await app.activity.settled();
    await published();
    await until(() => (needs().length > 0 ? true : null));

    expect(needs()).toEqual([ids.contoso]);
    // The amber dot: acme, which the page does not show, has work waiting.
    const waiting = () => (page.frames.filter((frame) => frame.type === 'list' || frame.type === 'hello').at(-1)?.['projects'] as Array<{ key: string; waiting: boolean }> | undefined)?.map((one) => [one.key, one.waiting]);

    await until(() => (waiting()?.every(([, on]) => on === true) === true ? true : null));
    expect(waiting()).toEqual([['acme', true], ['contoso', true]]);
  });

  it("shows a page that checked both projects both projects' rows, and sets the auto-start of the project the switch names", async () => {
    const { app, ids } = await twoProjects();
    const page = pageOf(app);
    const second = pageOf(app);

    await routeOf(app, PAGE_PROJECTS.path)({ pageKey: page.key, projects: ['acme', 'contoso'] });
    expect(page.rows(page.hellos().at(-1)).sort()).toEqual([[ids.acme, 'acme'], [ids.contoso, 'contoso']].sort());

    expect(await routeOf(app, AUTO_START_SET.path)({ pageKey: page.key, enabled: false, project: 'contoso' })).toEqual({ status: 200, body: { done: true } });
    expect([app.store.pageState.autoStart('acme'), app.store.pageState.autoStart('contoso')]).toEqual([true, false]);

    const catalogOf = (one: typeof page) => (one.frames.filter((frame) => frame.type === 'list' || frame.type === 'hello').at(-1)?.['projects'] as Array<{ key: string; autoStart: boolean }>).map((each) => [each.key, each.autoStart]);
    const catalog = () => catalogOf(page);

    await until(() => (catalog().some(([, on]) => on === false) ? true : null));
    expect(catalog()).toEqual([['acme', true], ['contoso', false]]);
    // Another open page's list shows it too, and its Settings reads again.
    await until(() => (catalogOf(second).some(([, on]) => on === false) ? true : null));
    expect(second.frames.some((frame) => frame.type === 'settings-reloaded')).toBe(true);

    // Settings sets a project that the page's list does not show.
    await routeOf(app, PAGE_PROJECTS.path)({ pageKey: page.key, projects: ['acme'] });
    expect(await routeOf(app, SETTINGS_PROJECT_AUTO_START.path)({ pageKey: page.key, project: 'contoso', enabled: true })).toEqual({ status: 200, body: { done: true } });
    expect(app.store.pageState.autoStart('contoso')).toBe(true);
  });

  it('declares what of a project every page and browse route acts on', async () => {
    writeSettings(TWO);
    const app = await start();
    const undeclared = app.routes.filter(({ route }) => (route.access.scope === 'page' || route.access.scope === 'browse') && !('project' in route.access && route.access.project !== undefined)).map(({ route }) => route.path);

    expect(undeclared).toEqual([]);
  });
});
