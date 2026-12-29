import { describe, expect, it } from 'vitest';
import { keyedChanges } from '../../changes/test/keyed.js';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { declared } from '../../routes/test/declared.js';
import { checkScope, PageScopes } from '../pageScopes.js';
import type { PageScope, ScopeSource } from '../pageScopes.js';
import { selectRoute } from '../select.js';
import { itemTarget } from '../tabsTarget.js';

describe('checkScope', () => {
  const shown: PageScope = { kind: 'page', key: 'p', folder: null, title: 'T', scopeGen: 2, workItemId: 1, cwd: 'D:/w1', worktrees: ['D:/w1'], sessionFolder: 'D:/w1', sessionId: 's1' };

  function source(scope: PageScope | null, known = true, sessions = ['s1']) {
    const now = { scope, known, sessions };
    const read: ScopeSource = { isPage: () => now.known, scope: () => (now.known ? now.scope : null), storedSession: (_, id) => (now.sessions.at(-1) === id ? 'current' : now.sessions.includes(id) ? 'earlier' : null) };

    return { now, read };
  }

  it('says which scope fact failed: a key no page holds, a page with nothing open, another work item or session, or a stale generation', () => {
    expect(checkScope(source(null, false).read, 'p', 'work-item', {})).toEqual({ status: 403, body: { error: "Nothing was done: this page's connection to the server ended. Try again once the page reconnects, or reload the page.", code: 'page-closed' } });
    expect(checkScope(source(null).read, 'p', 'work-item', {})).toEqual({ status: 403, body: { error: 'Nothing was done: this page has no work item open. Open a work item and try again.', code: 'out-of-scope' } });
    expect(checkScope(source(shown).read, 'p', 'work-item', { sessionId: 's2' })).toEqual({ status: 403, body: { error: 'Nothing was done: this page now shows another work item or session. Check what the page shows and try again.', code: 'out-of-scope' } });
    expect(checkScope(source(shown).read, 'p', 'work-item', { workItemId: 2 })).toMatchObject({ status: 403, body: { code: 'out-of-scope' } });
    expect(checkScope(source(shown).read, 'p', 'work-item', { scopeGen: 1 })).toEqual({ status: 409, body: { error: 'Nothing was done: you switched to another session. Try again.', code: 'scope-changed' } });
    // An upload's query gives the generation as digits.
    expect(checkScope(source(shown).read, 'p', 'work-item', { scopeGen: '2' })).toMatchObject({ workItemId: 1, sessionId: 's1' });
  });

  it("refuses a session route for a work item with no session, an earlier session or a session the store no longer has, and gives the shown session", () => {
    expect(checkScope(source({ ...shown, sessionId: null }).read, 'p', 'session', {})).toEqual({ status: 409, body: { error: 'No session has started yet.' } });
    expect(checkScope(source({ ...shown, earlier: true }).read, 'p', 'session', {})).toEqual({ status: 409, body: { error: 'This is an earlier session of the work item, shown read-only.' } });
    expect(checkScope(source(shown, true, []).read, 'p', 'session', {})).toEqual({ status: 409, body: { error: 'No session has started yet.' } });
    expect(checkScope(source(shown, true, []).read, 'p', 'session', { sessionId: 's1' })).toMatchObject({ status: 403, body: { code: 'out-of-scope' } });
    // A work-item route takes an earlier session, which it reads.
    expect(checkScope(source({ ...shown, earlier: true }).read, 'p', 'work-item', { sessionId: 's1' })).toMatchObject({ sessionId: 's1' });
    expect(checkScope(source(shown).read, 'p', 'session', {})).toMatchObject({ workItemId: 1, sessionId: 's1' });
  });

  it('lets every session route act on a child session the page shows, as on the current one, such as a permission answer or a model switch', () => {
    const child: PageScope = { ...shown, sessionId: 'c1', earlier: true };
    const read: ScopeSource = { isPage: () => true, scope: () => child, storedSession: (_, id) => (id === 'c1' ? 'child' : id === 's1' ? 'current' : null) };
    const scope = checkScope(read, 'p', 'session', { sessionId: 'c1' });

    expect(scope).toMatchObject({ workItemId: 1, sessionId: 'c1', earlier: true });
    expect('recheck' in scope && scope.recheck()).toBeNull();
  });

  it("lets a route that answers prompts act on a child of the current session's work item, until the page shows another conversation", () => {
    const now = { scope: shown, current: 's1' };
    const read: ScopeSource = { isPage: () => true, scope: () => now.scope, storedSession: (workItemId, id) => (workItemId !== 1 ? null : id === 'c1' ? 'child' : id === now.current ? 'current' : ['s0', 's1'].includes(id) ? 'earlier' : null) };
    const answers = (sessionId: string) => checkScope(read, 'p', 'session', { sessionId, scopeGen: 2 }, true, true);
    const outOfScope = { status: 403, body: { code: 'out-of-scope' } };
    const scope = answers('c1');

    expect(scope).toMatchObject({ workItemId: 1, sessionId: 'c1' });
    expect('recheck' in scope && scope.recheck()).toBeNull();
    // Every other route needs the child shown, and only a child is answered from beside it.
    expect(checkScope(read, 'p', 'session', { sessionId: 'c1', scopeGen: 2 }, true)).toMatchObject(outOfScope);
    expect(answers('s0')).toMatchObject(outOfScope);
    expect(answers('of-another-item')).toMatchObject(outOfScope);
    // The store has a newer current session before the page's scope follows it.
    now.current = 's0';
    expect(answers('c1')).toMatchObject(outOfScope);
    expect('recheck' in scope && scope.recheck()).toMatchObject(outOfScope);
    now.current = 's1';
    // From an earlier session's conversation, which does not have the child's prompts.
    now.scope = { ...shown, sessionId: 's0', earlier: true };
    expect(answers('c1')).toMatchObject(outOfScope);
    now.scope = { ...shown, workItemId: 2, sessionId: 's9', scopeGen: 3 };
    expect('recheck' in scope && scope.recheck()).toMatchObject(outOfScope);
  });

  it('lets a route that takes a reply act on an earlier session the page shows only while it takes one, also once the reply made it current', () => {
    const earlier: PageScope = { ...shown, sessionId: 's1', earlier: true };
    const replies = new Set(['s1']);
    const { now, read } = source(earlier, true, ['s1', 's2']);
    const replying: ScopeSource = { ...read, repliable: (id) => replies.has(id) };
    const refused = { status: 409, body: { error: 'This is an earlier session of the work item, shown read-only.' } };

    const scope = checkScope(replying, 'p', 'session', { sessionId: 's1' }, true);

    expect(scope).toMatchObject({ workItemId: 1, sessionId: 's1', earlier: true });
    // Routes that take no reply, such as Resume, still refuse it.
    expect(checkScope(replying, 'p', 'session', {})).toEqual(refused);
    // A setup session, or one whose view takes no message, stays read-only for every route.
    replies.clear();
    expect(checkScope(replying, 'p', 'session', {}, true)).toEqual(refused);
    expect('recheck' in scope && scope.recheck()).toEqual(refused);
    replies.add('s1');
    expect('recheck' in scope && scope.recheck()).toBeNull();
    // The pick made it the work item's session before the page's scope followed.
    now.sessions = ['s2', 's1'];
    expect(checkScope(replying, 'p', 'session', {}, true)).toMatchObject({ sessionId: 's1' });
    expect('recheck' in scope && scope.recheck()).toBeNull();
  });

  it('rechecks a route that names its session in full, so a page that moved is refused 403, and any other by its work item, folder and generation', () => {
    const named = source(shown);
    const bySession = checkScope(named.read, 'p', 'session', { sessionId: 's1', scopeGen: 2 });
    const unnamed = source(shown);
    const byItem = checkScope(unnamed.read, 'p', 'work-item', { scopeGen: 2 });

    if (!('recheck' in bySession) || !('recheck' in byItem)) {
      throw new Error('Expected both checks to pass.');
    }

    expect(bySession.recheck()).toBeNull();
    expect(byItem.recheck()).toBeNull();
    // A worktree linked while git read changes only which worktrees a read may name, which each read names itself.
    unnamed.now.scope = { ...shown, worktrees: ['D:/wt', 'D:/w1'] };
    expect(byItem.recheck()).toBeNull();
    named.now.scope = { ...shown, sessionId: 's2', scopeGen: 3 };
    unnamed.now.scope = { ...shown, cwd: 'D:/w2' };
    expect(bySession.recheck()).toMatchObject({ status: 403, body: { code: 'out-of-scope' } });
    expect(byItem.recheck()).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
    // The same work item in its new folder is followed; another work item is not.
    expect(byItem.follow()).toMatchObject({ workItemId: 1, cwd: 'D:/w2' });
    unnamed.now.scope = { ...shown, workItemId: 2 };
    expect(byItem.follow()).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
    unnamed.now.known = false;
    expect(byItem.recheck()).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
  });

  it('rechecks an unnamed session route against the stored sessions as the entry check does: none started, or a newer one started', () => {
    const gone = source(shown);
    const newer = source(shown);
    const fromGone = checkScope(gone.read, 'p', 'session', {});
    const fromNewer = checkScope(newer.read, 'p', 'session', {});

    if (!('recheck' in fromGone) || !('recheck' in fromNewer)) {
      throw new Error('Expected both checks to pass.');
    }

    gone.now.sessions = [];
    newer.now.sessions = ['s1', 's2'];
    expect(fromGone.recheck()).toEqual(checkScope(gone.read, 'p', 'session', {}));
    expect(fromGone.recheck()).toEqual({ status: 409, body: { error: 'No session has started yet.' } });
    expect(fromNewer.recheck()).toEqual(checkScope(newer.read, 'p', 'session', {}));
    expect(fromNewer.recheck()).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
  });
});

describe('a page that selects a work item with no folder', () => {
  it('has no folder before a session or worktree when its ticket has no repository root, so Changes reads no folder', async () => {
    const scopes = new PageScopes({
      store: { workItem: (id) => (id === 1 ? { id, ticketId: 5, status: 'unstarted' } : null), ticket: () => ({ title: 'Issue', repoRoot: '' }), sessionsFor: () => [], worktreesFor: () => [], worktreePick: () => null },
      newKey: () => 'p1',
    });
    const key = scopes.openPage();

    expect(scopes.select(key, 1)).toBe(true);
    expect(scopes.scope(key)).toMatchObject({ folder: null, cwd: null });
    expect(scopes.scope(key)).toMatchObject({ worktrees: [] });
    expect(await keyedChanges({ isPage: (one) => scopes.isPage(one), scope: (one) => scopes.scope(one) }).changes(key, null, null, 'D:/any')).toEqual({ status: 409, body: { error: 'This conversation has no folder yet.' } });
  });
});

describe('the select route', () => {
  function setup() {
    let keys = 0;
    const scopes = new PageScopes({
      store: { workItem: (id) => (id === 1 || id === 2 ? { id, ticketId: id, status: 'unstarted' } : null), ticket: (id) => ({ title: `Issue ${id}`, repoRoot: '' }), sessionsFor: (id) => (id === 2 ? [{ id: 's2', cwd: 'D:/w2' }, { id: 's3', cwd: 'D:/w2' }] as never : []), worktreesFor: () => [], worktreePick: () => null },
      newKey: () => `p${++keys}`,
    });
    const changed: string[][] = [];
    const route = selectRoute(scopes, (keys: string[]) => changed.push(keys));
    const select = async (key: string, body: Record<string, unknown>) => declared(SELECT, await route.answer({ pageKey: key, scopeGen: 0, opId: 'o', ...body }, { key, remote: false }));

    return { scopes, changed, select };
  }

  it("selects any work item the store knows on the page, raising its scope generation, and tells the page's scope changed", async () => {
    const { scopes, changed, select } = setup();
    const key = scopes.openPage();

    expect(await select(key, { workItemId: 1 })).toEqual({ status: 200, body: { scopeGen: 1 } });
    expect(scopes.scope(key)).toMatchObject({ workItemId: 1, sessionId: null });
    // An earlier session of the work item, shown read-only.
    expect(await select(key, { workItemId: 2, sessionId: 's2' })).toEqual({ status: 200, body: { scopeGen: 2 } });
    expect(scopes.scope(key)).toMatchObject({ workItemId: 2, sessionId: 's2', earlier: true });
    expect(changed).toEqual([[key], [key]]);
  });

  it("refuses a key no page holds, a work item the store does not know and a session that is not the work item's, changing no scope", async () => {
    const { scopes, changed, select } = setup();
    const key = scopes.openPage();

    expect(await select('forged', { workItemId: 1 })).toEqual({ status: 403, body: { error: "Nothing was done: this page's connection to the server ended. Try again once the page reconnects, or reload the page.", code: 'page-closed' } });
    expect(await select(key, { workItemId: 9 })).toEqual({ status: 403, body: { error: 'This work item no longer exists, or the session is not one of its sessions.' } });
    expect(await select(key, { workItemId: 1, sessionId: 's2' })).toEqual({ status: 403, body: { error: 'This work item no longer exists, or the session is not one of its sessions.' } });
    expect(scopes.scope(key)).toBeNull();
    // A page's key ends with its stream.
    scopes.close(key);
    expect(await select(key, { workItemId: 1 })).toMatchObject({ status: 403, body: { code: 'page-closed' } });
    expect(changed).toEqual([]);
  });

  it('follows an earlier session the page shows that a reply made current: the pin clears and the page is told, under a new generation', async () => {
    let order = ['s2', 's3'];
    const scopes = new PageScopes({ store: { workItem: (id) => ({ id, ticketId: id, status: 'running' }), ticket: (id) => ({ title: `Issue ${id}`, repoRoot: '' }), sessionsFor: () => order.map((id) => ({ id, cwd: 'D:/w2' })) as never, worktreesFor: () => [], worktreePick: () => null } });
    const key = scopes.openPage();

    scopes.select(key, 2, 's2');
    const before = scopes.scope(key)!;

    expect(before).toMatchObject({ sessionId: 's2', earlier: true });
    expect(scopes.update({ workItems: [] } as never)).toEqual([]);
    order = ['s3', 's2'];
    expect(scopes.update({ workItems: [] } as never)).toEqual([key]);
    expect(scopes.scope(key)).toMatchObject({ sessionId: 's2', scopeGen: before.scopeGen + 1 });
    expect(scopes.scope(key)!.earlier).toBeUndefined();
  });
});

describe("a page's worktrees", () => {
  /** A page on work item 1 of ticket 5 whose stored worktrees, pick, current session's folder and existing folders the test sets. */
  function page() {
    const now = { stored: [] as string[], pick: null as string | null, cwd: 'D:/main', folders: new Set<string>(), children: [] as Array<{ id: string; cwd: string; shortId: string; parentId: string }> };
    const scopes = new PageScopes({
      store: {
        workItem: (id) => (id === 1 ? { id, ticketId: 5, status: 'running' } : null),
        ticket: () => ({ title: 'Issue', repoRoot: '' }),
        sessionsFor: () => [...now.children, { id: 's1', cwd: now.cwd }],
        worktreesFor: (ticketId) => (ticketId === 5 ? now.stored.map((path) => ({ path })) : []),
        worktreePick: () => now.pick,
      },
      isFolder: (path) => now.folders.has(path),
      platform: 'win32',
      newKey: () => 'p1',
    });

    scopes.openPage();
    scopes.select('p1', 1);
    return { now, scopes };
  }

  it("lists the ticket's worktrees whose folders exist, newest report first, then the session's folder once, without a new scope generation", () => {
    const { now, scopes } = page();
    const before = scopes.scope('p1')!;

    expect(before).toMatchObject({ worktrees: ['D:/main'], sessionFolder: 'D:/main' });

    now.stored = ['D:/wt/b', 'D:/wt/a', 'D:/wt/gone'];
    now.folders = new Set(['D:/wt/a', 'D:/wt/b']);
    expect(scopes.update({ workItems: [] } as never)).toEqual(['p1']);
    expect(scopes.scope('p1')).toMatchObject({ worktrees: ['D:/wt/b', 'D:/wt/a', 'D:/main'], sessionFolder: 'D:/main', scopeGen: before.scopeGen });

    // A session in one of the worktrees, spelled another way, is that row, not another.
    now.cwd = 'd:\\WT\\a\\';
    scopes.update({ workItems: [] } as never);
    expect(scopes.scope('p1')!.worktrees).toEqual(['D:/wt/b', 'D:/wt/a']);
    expect(scopes.scope('p1')!.sessionFolder).toBeUndefined();
  });

  it("lists a child session's own worktree last under the child's name, and not a child that runs in its parent's folder", () => {
    const { now, scopes } = page();

    now.children = [
      { id: 'c1', cwd: 'D:/main.worktrees/c-1', shortId: 'c1short', parentId: 's1' },
      { id: 'c2', cwd: 'D:/main', shortId: 'c2short', parentId: 's1' },
    ];
    now.folders = new Set(['D:/main.worktrees/c-1']);
    scopes.update({ workItems: [] } as never);
    expect(scopes.scope('p1')).toMatchObject({ worktrees: ['D:/main', 'D:/main.worktrees/c-1'], childFolders: { 'D:/main.worktrees/c-1': 'c1short' } });
  });

  it('carries the pick while it is listed, and picked() moves every page on the work item without a new scope generation', () => {
    const { now, scopes } = page();

    now.stored = ['D:/wt/b', 'D:/wt/a'];
    now.folders = new Set(['D:/wt/a', 'D:/wt/b']);
    now.pick = 'd:/WT/a';
    scopes.update({ workItems: [] } as never);
    expect(scopes.scope('p1')).toMatchObject({ pick: 'D:/wt/a' });

    const gen = scopes.scope('p1')!.scopeGen;

    expect(scopes.picked(1, 'D:/wt/b')).toEqual(['p1']);
    expect(scopes.scope('p1')).toMatchObject({ pick: 'D:/wt/b', scopeGen: gen });
    expect(scopes.picked(2, 'D:/x')).toEqual([]);

    // A pick whose folder is gone is not carried, and comes back with its folder.
    now.folders.delete('D:/wt/b');
    expect(scopes.scope('p1')!.pick).toBeUndefined();
    now.folders.add('D:/wt/b');
    expect(scopes.scope('p1')!.pick).toBe('D:/wt/b');
    scopes.picked(1, null);
    expect(scopes.scope('p1')!.pick).toBeUndefined();
  });
});

describe('the target of a tabs read', () => {
  const scopeOf = (worktrees: string[], sessionFolder: string | undefined, listing = { worktrees }) => {
    const shown: PageScope = { kind: 'page', key: 'p', folder: null, title: 'T', scopeGen: 2, workItemId: 1, cwd: sessionFolder ?? null, worktrees, ...(sessionFolder === undefined ? {} : { sessionFolder }), sessionId: 's1' };
    const read: ScopeSource = { isPage: () => true, scope: () => ({ ...shown, ...listing }), storedSession: () => 'current' };
    const checked = checkScope(read, 'p', 'work-item', {});

    if (!('recheck' in checked)) {
      throw new Error('Expected the scope to hold.');
    }

    return checked;
  };

  it('names one of the listed worktrees in any spelling git or Windows gives it, refusing any other as gone', () => {
    const scope = scopeOf(['D:/wt/b', 'D:/main'], 'D:/main');

    expect(itemTarget(scope, 'd:\\WT\\B\\', 'win32')).toMatchObject({ kind: 'item', folder: 'D:/wt/b', workItemId: 1, scopeGen: 2, tickKey: 'D:/wt/b', pullFor: null });
    // The session's own folder keeps its ticks under ''.
    expect(itemTarget(scope, 'D:/main', 'win32')).toMatchObject({ folder: 'D:/main', tickKey: '' });
    expect(itemTarget(scope, 'D:/wt/c', 'win32')).toEqual({ status: 409, body: { error: "That worktree is no longer one of this work item's worktrees.", code: 'worktree-gone' } });
    // Elsewhere case counts.
    expect(itemTarget(scope, 'd:/wt/b', 'linux')).toMatchObject({ status: 409, body: { code: 'worktree-gone' } });
    // Only a work item with one worktree uses its linked pull request for the stack.
    expect(itemTarget(scopeOf(['D:/wt/b'], undefined), 'D:/wt/b', 'win32')).toMatchObject({ pullFor: 1 });
  });

  it('no longer holds once its worktree leaves the list while it reads', () => {
    const listing = { worktrees: ['D:/wt/b', 'D:/main'] };
    const target = itemTarget(scopeOf(listing.worktrees, 'D:/main', listing), 'D:/wt/b', 'win32');

    if (!('recheck' in target)) {
      throw new Error('Expected a target.');
    }

    expect(target.recheck()).toBeNull();
    listing.worktrees = ['D:/main'];
    expect(target.recheck()).toMatchObject({ status: 409, body: { code: 'worktree-gone' } });
    expect(target.follow()).toMatchObject({ status: 409, body: { code: 'worktree-gone' } });
  });
});
