import { describe, expect, it } from 'vitest';
import { BROWSE_OPEN_CODE, BROWSE_REPOSITORIES, BROWSE_STATUS, WORKTREE_BASE, WORKTREE_PICK, WORKTREE_SEEN, WORKTREES } from '@volant/shared/routes/worktreeRoutes';
import { checkScope } from '../../access/pageScopes.js';
import type { PageScope, ScopeSource } from '../../access/pageScopes.js';
import { declared } from '../../routes/test/declared.js';
import type { WorktreeState } from '../../git/worktreeStatus.js';
import { migrated } from '../../db/test/migrated.js';
import { PageWorktrees, POLLED, worktreeRoutes } from '../worktreeRoutes.js';
import type { PageWorktreesDeps } from '../worktreeRoutes.js';

/** A work item 1 of ticket 1 whose page `p1` shows it with `worktrees`, the last its session's folder. */
function setup(worktrees: string[], { pick, states = {}, listed = [], whileReading }: { pick?: string; states?: Record<string, Partial<WorktreeState>>; listed?: string[]; whileReading?: (path: string) => Promise<void> | void } = {}) {
  const store = migrated.open();
  const ticket = store.work.insertTicket({ project: 'p', source: 'github', sourceKey: '1', ref: '#1', number: '1', repo: '', sourceId: null, title: 'One', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
  const item = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', taskPrompt: null, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null, createdAt: 1, statusAt: 1, runStartedAt: null, readyAt: null, arrivedAt: null, doneAt: null, doneReason: null });
  const page = { worktrees, pick, open: new Set(['p1', 'p2']), gen: 3 };
  const scopeOf = (key: string): PageScope | null =>
    !page.open.has(key)
      ? null
      : { kind: 'page', key, folder: null, title: 'One', scopeGen: page.gen, workItemId: item.id, cwd: worktrees.at(-1)!, worktrees: [...page.worktrees], sessionFolder: worktrees.at(-1)!, ...(page.pick === undefined ? {} : { pick: page.pick }), sessionId: 's1' };
  const source: ScopeSource = { isPage: (key) => page.open.has(key), scope: scopeOf, storedSession: () => 'current' };
  const reads: string[] = [];
  const picked: Array<[number, string | null]> = [];
  const told: unknown[] = [];
  const opened: string[] = [];
  const state = (path: string): WorktreeState => ({ stamp: `stamp of ${path}`, changed: 2, branch: path.split('/').at(-1)!, head: 'abc', upstream: null, ahead: null, behind: null, at: 0, ...states[path] });
  const deps: PageWorktreesDeps = {
    status: {
      read: async (path) => {
        reads.push(path);
        await whileReading?.(path);
        return state(path);
      },
      cached: (path) => ({ ...state(path), changed: 9 }),
    },
    repositories: {
      list: async () => ({ repos: [{ name: 'acme/app', root: listed[0] ?? '', worktrees: listed.map((path, index) => ({ path, branch: index === 0 ? 'main' : null, head: 'abc', locked: index === 2, main: index === 0 })) }], errors: [] }),
      resolve: async (wt) => listed.find((path) => path.toLowerCase() === wt.toLowerCase()) ?? null,
      listed: (wt) => listed.find((path) => path.toLowerCase() === wt.toLowerCase()) ?? null,
      repoName: async () => 'app',
      knownRepoName: () => 'app',
    },
    pageState: store.pageState,
    operations: store.operations,
    transaction: (run) => store.transaction(run),
    actor: (key) => (page.open.has(key) ? 'local' : null),
    isPage: (key) => page.open.has(key),
    picked: (workItemId, path) => void picked.push([workItemId, path]),
    chosen: (workItemId, from, payload) => void told.push([workItemId, from, payload]),
    workItemsAt: (paths) => new Map(paths.filter((path) => path.endsWith('app-b')).map((path) => [path, { id: item.id, title: 'One', status: 'running' as const, at: 5 }])),
    openCode: (folder) => void opened.push(folder),
    now: () => 50,
  };
  const routes = worktreeRoutes(new PageWorktrees(deps));
  const call = async (route: { path: string }, body: Record<string, unknown>, key = 'p1', remote = false) => {
    const handler = routes.find((one) => one.route.path === route.path)!;

    return declared(handler.route as never, await handler.answer(body, { key, remote, scopes: source }));
  };

  return { store, item, page, reads, picked, told, opened, call, scope: () => checkScope(source, 'p1', 'work-item', {}) };
}

/** `D:/wt/b` as a page may spell it: in another case where paths ignore case, as on Windows. */
const SPELLED = process.platform === 'win32' ? 'd:/WT/b' : 'D:/wt/b';

describe('a work item\'s worktrees', () => {
  it('lists them in order with branch, upstream counts, count and the session mark, a dot on each whose state the operator has not seen, and writes nothing', async () => {
    const { store, item, call } = setup(['D:/wt/b', 'D:/wt/a', 'D:/main'], { states: { 'D:/wt/b': { upstream: 'origin/b', ahead: 2, behind: 1 } } });

    store.pageState.setSeen(item.id, 'D:/wt/a', 'stamp of D:/wt/a');

    const answer = await call(WORKTREES, {});

    expect(answer).toEqual({
      status: 200,
      body: {
        scopeGen: 3,
        pick: null,
        rows: [
          { path: 'D:/wt/b', name: 'b', repo: 'app', branch: 'b', head: 'abc', upstream: 'origin/b', ahead: 2, behind: 1, changed: 2, fresh: true, session: false, stamp: 'stamp of D:/wt/b' },
          { path: 'D:/wt/a', name: 'a', repo: 'app', branch: 'a', head: 'abc', upstream: null, ahead: null, behind: null, changed: 2, fresh: false, session: false, stamp: 'stamp of D:/wt/a' },
          { path: 'D:/main', name: 'main', repo: 'app', branch: 'main', head: 'abc', upstream: null, ahead: null, behind: null, changed: 2, fresh: true, session: true, stamp: 'stamp of D:/main' },
        ],
      },
    });
    expect(store.pageState.worktreeView(item.id).seen).toEqual(new Map([['D:/wt/a', 'stamp of D:/wt/a']]));
  });

  it(`reads the newest ${POLLED} and the picked one, answering what was last read of the rest with no dot`, async () => {
    const paths = Array.from({ length: POLLED + 2 }, (_, index) => `D:/wt/${index}`);
    const { reads, call } = setup(paths, { pick: paths[POLLED + 1]! });
    const rows = ((await call(WORKTREES, {})).body as { rows: Array<{ path: string; changed: number | null; fresh: boolean }> }).rows;

    expect(reads).toEqual([...paths.slice(0, POLLED), paths[POLLED + 1]]);
    expect(rows[POLLED]).toMatchObject({ path: paths[POLLED], changed: 9, fresh: false });
    expect(rows[POLLED + 1]).toMatchObject({ changed: 2, fresh: true });
  });

  it('picks a listed worktree for every page, keeping its state as seen, answers a repeated opId as the first, and refuses one not listed', async () => {
    const { store, item, picked, told, call } = setup(['D:/wt/b', 'D:/main']);

    expect(await call(WORKTREE_PICK, { pageKey: 'p1', scopeGen: 3, opId: 'o1', workItemId: item.id, path: SPELLED })).toEqual({ status: 200, body: { path: 'D:/wt/b' } });
    expect(store.pageState.worktreeView(item.id)).toEqual({ pick: 'D:/wt/b', seen: new Map([['D:/wt/b', 'stamp of D:/wt/b']]), bases: new Map() });
    expect(picked).toEqual([[item.id, 'D:/wt/b']]);
    expect(told).toEqual([[item.id, 'p1', { pick: 'D:/wt/b', seen: { path: 'D:/wt/b', stamp: 'stamp of D:/wt/b' } }]]);

    expect(await call(WORKTREE_PICK, { pageKey: 'p1', scopeGen: 3, opId: 'o1', workItemId: item.id, path: SPELLED })).toEqual({ status: 200, body: { path: 'D:/wt/b' } });
    expect(picked).toHaveLength(1);
    expect(await call(WORKTREE_PICK, { pageKey: 'p1', scopeGen: 3, opId: 'o1', workItemId: item.id, path: 'D:/main' })).toMatchObject({ status: 409 });
    expect(await call(WORKTREE_PICK, { pageKey: 'p1', scopeGen: 3, opId: 'o2', workItemId: item.id, path: 'D:/wt/c' })).toEqual({ status: 409, body: { error: "That worktree is no longer one of this work item's worktrees.", code: 'worktree-gone' } });
    expect(await call(WORKTREE_PICK, { pageKey: 'p1', scopeGen: 2, opId: 'o3', workItemId: item.id, path: 'D:/main' })).toMatchObject({ status: 409, body: { code: 'scope-changed' } });

    // Null follows the newest again.
    expect(await call(WORKTREE_PICK, { pageKey: 'p1', scopeGen: 3, opId: 'o4', workItemId: item.id, path: null })).toEqual({ status: 200, body: { path: null } });
    expect(store.pageState.worktreeView(item.id).pick).toBeNull();
    expect(picked.at(-1)).toEqual([item.id, null]);
  });

  it("sets a listed worktree's base for every page and tells the others, clears it with null, answers a repeated opId as the first, and refuses a base that is no branch name or a worktree not listed", async () => {
    const { store, item, told, call } = setup(['D:/wt/b', 'D:/main']);
    const base = (opId: string, path: string, name: string | null, scopeGen = 3, workItemId = item.id) => call(WORKTREE_BASE, { pageKey: 'p1', scopeGen, opId, workItemId, path, base: name });

    expect(await base('o1', SPELLED, 'refs/remotes/origin/develop')).toEqual({ status: 200, body: { path: 'D:/wt/b', base: 'refs/remotes/origin/develop' } });
    expect(store.pageState.worktreeView(item.id).bases).toEqual(new Map([['D:/wt/b', 'refs/remotes/origin/develop']]));
    expect(told).toEqual([[item.id, 'p1', { base: { path: 'D:/wt/b', base: 'refs/remotes/origin/develop' } }]]);

    // A retry answers as the first and tells no one again; the same opId with another base is refused.
    expect(await base('o1', SPELLED, 'refs/remotes/origin/develop')).toEqual({ status: 200, body: { path: 'D:/wt/b', base: 'refs/remotes/origin/develop' } });
    expect(told).toHaveLength(1);
    expect(await base('o1', SPELLED, 'origin/main')).toMatchObject({ status: 409 });

    for (const refused of ['-c', 'main..x', 'origin/main^', 'a b', 'HEAD@{1}', '']) {
      expect(await base('o2', 'D:/wt/b', refused)).toMatchObject({ status: 400 });
    }

    expect(await base('o3', 'D:/wt/c', 'origin/main')).toEqual({ status: 409, body: { error: "That worktree is no longer one of this work item's worktrees.", code: 'worktree-gone' } });
    expect(await base('o4', 'D:/wt/b', 'origin/main', 2)).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
    expect(await base('o5', 'D:/wt/b', 'origin/main', 3, item.id + 1)).toMatchObject({ status: 403 });
    expect(store.pageState.worktreeView(item.id).bases).toEqual(new Map([['D:/wt/b', 'refs/remotes/origin/develop']]));

    expect(await base('o6', 'D:/wt/b', null)).toEqual({ status: 200, body: { path: 'D:/wt/b', base: null } });
    expect(store.pageState.worktreeView(item.id).bases).toEqual(new Map());
    expect(told.at(-1)).toEqual([item.id, 'p1', { base: { path: 'D:/wt/b', base: null } }]);
  });

  it('refuses a pick whose folder left the list while git read it, storing and telling nothing', async () => {
    const holder: { page?: { worktrees: string[] } } = {};
    const { store, item, told, picked, call, page } = setup(['D:/wt/b', 'D:/main'], { whileReading: () => void (holder.page!.worktrees = ['D:/main']) });

    holder.page = page;
    expect(await call(WORKTREE_PICK, { pageKey: 'p1', scopeGen: 3, opId: 'o1', workItemId: item.id, path: 'D:/wt/b' })).toMatchObject({ status: 409, body: { code: 'worktree-gone' } });
    expect(store.pageState.worktreeView(item.id)).toEqual({ pick: null, seen: new Map(), bases: new Map() });
    expect([told, picked]).toEqual([[], []]);
  });

  it('refuses a pick whose page moved to another session of the work item while git read, storing nothing', async () => {
    const holder: { page?: { gen: number } } = {};
    const { store, item, picked, call, page } = setup(['D:/wt/b', 'D:/main'], { whileReading: () => void (holder.page!.gen = 4) });

    holder.page = page;
    expect(await call(WORKTREE_PICK, { pageKey: 'p1', scopeGen: 3, opId: 'o1', workItemId: item.id, path: 'D:/wt/b' })).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
    expect([store.pageState.worktreeView(item.id).pick, picked]).toEqual([null, []]);
  });

  it('answers a retry of a pick that came in while the first read git as the first, picking once', async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { item, picked, call } = setup(['D:/wt/b', 'D:/main'], { whileReading: () => gate });
    const body = { pageKey: 'p1', scopeGen: 3, opId: 'o1', workItemId: item.id, path: 'D:/wt/b' };
    const both = Promise.all([call(WORKTREE_PICK, body), call(WORKTREE_PICK, body)]);

    release();
    expect(await both).toEqual([{ status: 200, body: { path: 'D:/wt/b' } }, { status: 200, body: { path: 'D:/wt/b' } }]);
    expect(picked).toEqual([[item.id, 'D:/wt/b']]);
  });

  it('answers the list as it is once git has read, when a worktree came or went meanwhile', async () => {
    const holder: { page?: { worktrees: string[] } } = {};
    let first = true;
    const { call, page } = setup(['D:/wt/b', 'D:/main'], { whileReading: () => void (first && ((first = false), (holder.page!.worktrees = ['D:/wt/c', 'D:/wt/b', 'D:/main']))) });

    holder.page = page;
    expect(((await call(WORKTREES, {})).body as { rows: Array<{ path: string }> }).rows.map((row) => row.path)).toEqual(['D:/wt/c', 'D:/wt/b', 'D:/main']);
    // A page closed meanwhile gets nothing.
    page.open.delete('p1');
    expect(await call(WORKTREES, {})).toMatchObject({ status: 403 });
  });

  it('keeps a worktree seen at the stamp the page showed, for every page, and refuses one not listed', async () => {
    const { store, item, told, call } = setup(['D:/wt/b', 'D:/main']);

    expect(await call(WORKTREE_SEEN, { pageKey: 'p1', scopeGen: 3, workItemId: item.id, path: 'D:/main', stamp: 'older' })).toEqual({ status: 200, body: { path: 'D:/main' } });
    expect(store.pageState.worktreeView(item.id).seen).toEqual(new Map([['D:/main', 'older']]));
    expect(told).toEqual([[item.id, 'p1', { seen: { path: 'D:/main', stamp: 'older' } }]]);
    expect(await call(WORKTREE_SEEN, { pageKey: 'p1', scopeGen: 3, workItemId: item.id, path: 'D:/x', stamp: 's' })).toMatchObject({ status: 409, body: { code: 'worktree-gone' } });
    // Only that worktree has a dot no more.
    expect(((await call(WORKTREES, {})).body as { rows: Array<{ fresh: boolean }> }).rows.map((row) => row.fresh)).toEqual([true, true]);
  });
});

describe('the worktree browser', () => {
  const listed = ['D:/src/app', 'D:/src/app-b', 'D:/src/app-c'];

  it("lists Settings' repositories with each worktree's last work item, on this computer and on a paired device alike", async () => {
    const { item, call } = setup(['D:/main'], { listed });
    const answer = {
      status: 200,
      body: {
        repos: [
          {
            name: 'acme/app',
            root: 'D:/src/app',
            worktrees: [
              { path: 'D:/src/app', name: 'app', branch: 'main', head: 'abc', main: true, locked: false },
              { path: 'D:/src/app-b', name: 'app-b', branch: null, head: 'abc', main: false, locked: false, workItem: { id: item.id, title: 'One', status: 'running' } },
              { path: 'D:/src/app-c', name: 'app-c', branch: null, head: 'abc', main: false, locked: true },
            ],
          },
        ],
        errors: [],
      },
    };

    expect(await call(BROWSE_REPOSITORIES, {})).toEqual(answer);
    expect(await call(BROWSE_REPOSITORIES, {}, 'p2', true)).toEqual(answer);
  });

  it('counts the named worktrees, at most a batch, and refuses a folder outside the repositories in Settings or a closed page', async () => {
    const { page, call } = setup(['D:/main'], { listed, states: { 'D:/src/app': { upstream: 'origin/main', ahead: 0, behind: 3 }, 'D:/src/app-b': { changed: null } } });

    expect(await call(BROWSE_STATUS, { paths: 'D:/src/app\nd:/SRC/app-b' })).toEqual({
      status: 200,
      body: { rows: [{ path: 'D:/src/app', changed: 2, upstream: 'origin/main', ahead: 0, behind: 3 }, { path: 'd:/SRC/app-b', changed: null, upstream: null, ahead: null, behind: null }] },
    });
    expect(await call(BROWSE_STATUS, { paths: 'D:/src/app\nD:/elsewhere' })).toEqual({ status: 403, body: { error: 'That folder is not a worktree of a repository in Settings.', code: 'out-of-scope' } });
    expect(await call(BROWSE_STATUS, { paths: Array.from({ length: 9 }, () => 'D:/src/app').join('\n') })).toMatchObject({ status: 400 });
    page.open.delete('p1');
    expect(await call(BROWSE_STATUS, { paths: 'D:/src/app' })).toMatchObject({ status: 403, body: { code: 'page-closed' } });
  });

  it("opens a listed worktree in VS Code, and nothing outside the bound", async () => {
    const { opened, call } = setup(['D:/main'], { listed });

    expect(await call(BROWSE_OPEN_CODE, { pageKey: 'p1', wt: 'D:/src/app-b' })).toEqual({ status: 200, body: { done: true } });
    expect(await call(BROWSE_OPEN_CODE, { pageKey: 'p1', wt: 'C:/Windows' })).toMatchObject({ status: 403 });
    expect(opened).toEqual(['D:/src/app-b']);
    // Only this computer's page opens it: the router refuses a paired device for a local-only route.
    expect(BROWSE_OPEN_CODE.access).toEqual({ localOnly: true, scope: 'browse', project: 'page' });
  });
});
