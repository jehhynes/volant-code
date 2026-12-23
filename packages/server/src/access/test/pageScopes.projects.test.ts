import { describe, expect, it } from 'vitest';
import { OTHER_PROJECT } from '@volant/shared/routes/selectionRoutes';
import { PLUGIN_CALL } from '@volant/shared/routes/pluginRoutes';
import { NO_PROJECT_HERE, PageScopes } from '../pageScopes.js';

/** Work items 1 and 2 of tickets in acme and contoso, a session of each, a source and a schedule of each, as one environment runs both. */
function scopesOf(keys: string[] = ['acme', 'contoso']) {
  const ticketProject: Record<number, string> = { 1: 'acme', 2: 'contoso', 3: 'home-lab' };
  let n = 0;
  const scopes = new PageScopes({
    projects: {
      keys: () => keys,
      ticket: (ticketId) => ticketProject[ticketId] ?? null,
      session: (sessionId) => ({ 's1': 1, 's2': 2 })[sessionId] ?? null,
      source: (name) => ({ 'acme-board': 'acme', 'contoso-desk': 'contoso' })[name] ?? null,
      schedule: (name) => ({ nightly: 'contoso' })[name] ?? null,
    },
    store: {
      workItem: (id) => (id in ticketProject ? { id, ticketId: id, status: 'running', name: null } : null),
      ticket: (id) => ({ title: `Issue ${id}`, repoRoot: '' }),
      sessionsFor: (workItemId) => [{ id: `s${workItemId}`, cwd: 'D:/w' }],
      worktreesFor: () => [],
      worktreePick: () => null,
    },
    newKey: () => `k${++n}`,
    isFolder: () => true,
  });

  return { scopes, key: scopes.openPage() };
}

describe("a page's projects", () => {
  it('shows the first project before the page chooses, then those it chose that this environment runs, in its order', () => {
    const { scopes, key } = scopesOf();

    expect(scopes.projectsOf(key)).toEqual(['acme']);
    scopes.bindProjects(key, ['home-lab', 'contoso']);
    expect(scopes.projectsOf(key)).toEqual(['contoso']);
    scopes.bindProjects(key, ['home-lab']);
    expect(scopes.projectsOf(key)).toEqual([]);
    expect(scopes.projectsOf('gone')).toEqual([]);
  });

  it('shows the work of no project, the empty key, while settings name none', () => {
    const { scopes, key } = scopesOf([]);

    expect(scopes.projectsOf(key)).toEqual(['']);
  });

  it("ends the page's selection, with a new scope generation, when its work item's project is not among the projects it chose", () => {
    const { scopes, key } = scopesOf();

    scopes.select(key, 1);
    const before = scopes.scope(key)!.scopeGen;

    scopes.bindProjects(key, ['acme']);
    expect(scopes.scope(key)).toMatchObject({ workItemId: 1, scopeGen: before + 1 });
    scopes.bindProjects(key, ['contoso']);
    expect(scopes.scope(key)).toBeNull();
    expect(scopes.bindProjects('gone', ['acme'])).toBe(false);
  });

  it("refuses a route's work item, session, ticket, source, schedule or project key of a project the page does not show", () => {
    const { scopes, key } = scopesOf();
    const refused = { status: 403, body: { error: OTHER_PROJECT, code: 'out-of-scope' } };

    scopes.bindProjects(key, ['acme']);
    expect(scopes.projectRefusal(key, { workItem: 'workItemId' }, { workItemId: 2 })).toEqual(refused);
    expect(scopes.projectRefusal(key, { session: 'id' }, { id: 's2' })).toEqual(refused);
    expect(scopes.projectRefusal(key, { ticket: 'ticketId' }, { ticketId: 2 })).toEqual(refused);
    expect(scopes.projectRefusal(key, { source: 'name' }, { name: 'contoso-desk' })).toEqual(refused);
    expect(scopes.projectRefusal(key, { schedule: 'schedule' }, { schedule: 'nightly' })).toEqual(refused);
    expect(scopes.projectRefusal(key, { key: 'project' }, { project: 'contoso' })).toEqual(refused);
    // One of two named fields is enough to refuse.
    expect(scopes.projectRefusal(key, { workItem: 'workItemId', ticket: 'ticketId' }, { ticketId: 2 })).toEqual(refused);

    expect(scopes.projectRefusal(key, { workItem: 'workItemId' }, { workItemId: 1 })).toBeNull();
    expect(scopes.projectRefusal(key, { source: 'name' }, { name: 'acme-board' })).toBeNull();
    expect(scopes.projectRefusal(key, 'machine', {})).toBeNull();
  });

  it("leaves what the store or settings do not have, and a project this environment does not run, to the route's own refusal", () => {
    const { scopes, key } = scopesOf();

    scopes.bindProjects(key, ['acme']);
    expect(scopes.projectRefusal(key, { workItem: 'workItemId' }, { workItemId: 9 })).toBeNull();
    expect(scopes.projectRefusal(key, { source: 'name' }, { name: 'forum' })).toBeNull();
    expect(scopes.projectRefusal(key, { key: 'project' }, { project: 'home-lab' })).toBeNull();
  });

  it("ends a selection whose project settings no longer name at the next snapshot, as after Remove project on another page", () => {
    const keys = ['acme', 'contoso'];
    const { scopes, key } = scopesOf(keys);

    scopes.bindProjects(key, ['acme', 'contoso']);
    scopes.select(key, 1);
    keys.splice(0, 1);
    expect(scopes.update({ workItems: [] } as never)).toEqual([key]);
    expect(scopes.scope(key)).toBeNull();
  });

  it("refuses the stored work of a project settings no longer name, as after Remove project", () => {
    const { scopes, key } = scopesOf();

    expect(scopes.projectRefusal(key, { workItem: 'workItemId' }, { workItemId: 3 })).toEqual({ status: 403, body: { error: OTHER_PROJECT, code: 'out-of-scope' } });
  });

  it("refuses a route that acts in the page's project where this environment runs none of the page's projects", () => {
    const { scopes, key } = scopesOf();

    expect(scopes.projectRefusal(key, 'page', {})).toBeNull();
    scopes.bindProjects(key, ['home-lab']);
    expect(scopes.projectRefusal(key, 'page', {})).toEqual({ status: 403, body: { error: NO_PROJECT_HERE, code: 'out-of-scope' } });
    // A plugin is the machine's: its speech server hears a page that shows only another machine's projects.
    expect(scopes.projectRefusal(key, PLUGIN_CALL.access.project!, { plugin: 'speech-server', route: 'step' })).toBeNull();
  });

  it('checks the project a creating route names: one this environment runs and the page shows; left out, as a route of the page\'s project', () => {
    const { scopes, key } = scopesOf();
    const declared = { inProject: 'project' };

    scopes.bindProjects(key, ['acme', 'contoso']);
    expect(scopes.projectRefusal(key, declared, { project: 'contoso' })).toBeNull();
    expect(scopes.projectRefusal(key, declared, { project: 'home-lab' })).toEqual({ status: 403, body: { error: NO_PROJECT_HERE, code: 'out-of-scope' } });
    expect(scopes.projectRefusal(key, declared, {})).toBeNull();
    scopes.bindProjects(key, ['acme']);
    expect(scopes.projectRefusal(key, declared, { project: 'contoso' })).toEqual({ status: 403, body: { error: OTHER_PROJECT, code: 'out-of-scope' } });
    scopes.bindProjects(key, ['home-lab']);
    expect(scopes.projectRefusal(key, declared, {})).toEqual({ status: 403, body: { error: NO_PROJECT_HERE, code: 'out-of-scope' } });
  });

  it("says whether a work item is in one of the page's projects", () => {
    const { scopes, key } = scopesOf();

    expect([scopes.showsWorkItem(key, 1), scopes.showsWorkItem(key, 2)]).toEqual([true, false]);
  });
});
