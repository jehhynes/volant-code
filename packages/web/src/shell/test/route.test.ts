import { describe, expect, it } from 'vitest';
import { parseRoute, parseScrolls, routeHash, routeWith, SCROLLS_KEPT, startRoute, whole, viewEntry, withScroll, workHash, worktreesEntry } from '../route.js';

describe('the route', () => {
  it("names another environment's work item by that environment's ID, and the page's own by its ID alone", () => {
    expect(workHash(12, null)).toBe('#w=12');
    expect(workHash(12, 'env-b')).toBe('#w=12&e=env-b');
    expect(parseRoute('#w=12&e=env-b&t=changes&f=a.ts')).toEqual({ w: 12, e: 'env-b', t: 'changes', with: { f: 'a.ts' } });
    expect(routeHash(parseRoute('#w=12&e=env-b&t=changes&f=a.ts'))).toBe('#w=12&e=env-b&t=changes&f=a.ts');
    // An environment named with no work item names nothing.
    expect(parseRoute('#e=env-b')).toEqual({ w: null, t: null, with: {} });
  });

  it('reads and writes the work item, its tab and what the tab shows in the hash, and nothing for anything else', () => {
    expect(parseRoute('#w=12')).toEqual({ w: 12, t: null, with: {} });
    expect(parseRoute('#w=12&t=artifact%3Achat%2Freport.md')).toMatchObject({ w: 12, t: 'artifact:chat/report.md' });
    expect(routeHash({ w: 12, t: 'artifact:chat/report.md' })).toBe('#w=12&t=artifact%3Achat%2Freport.md');
    expect(routeHash({ w: 12, t: null })).toBe('#w=12');
    expect(routeHash({ w: null, t: 'status' })).toBe('#');

    const changes = routeHash({ w: 3, t: 'changes', with: { f: 'src/a b.ts' } });

    expect(changes).toBe('#w=3&t=changes&f=src%2Fa%20b.ts');
    expect(parseRoute(changes)).toMatchObject({ w: 3, t: 'changes', with: { f: 'src/a b.ts' } });

    // What the tab shows, in the order given.
    const local = routeHash({ w: 3, t: 'file', with: { p: 'D:/w/README.md', l: '40' } });

    expect(local).toBe('#w=3&t=file&p=D%3A%2Fw%2FREADME.md&l=40');
    expect(parseRoute(local)).toEqual({ w: 3, t: 'file', with: { p: 'D:/w/README.md', l: '40' } });
    // A parameter given twice counts the first time; an empty one, and the route's own names, are not what a tab shows.
    expect(parseRoute('#w=3&t=files&p=a&p=b&l=&w=4').with).toEqual({ p: 'a' });
    expect(parseRoute('#w=3&t=files&p=&p=a&l=&l=7&u=&u=https%3A%2F%2Fexample.com%2F').with).toEqual({});
    expect(routeHash({ w: 3, t: 'files', with: { w: '9', t: 'x', p: 'a' } })).toBe('#w=3&t=files&p=a');
    // Nothing a tab shows without a tab.
    expect(routeHash({ w: 3, t: null, with: { f: 'x' } })).toBe('#w=3');
    // An address from before History was a tab names no work item.
    expect(parseRoute('#h=9&hk=gh%209')).toEqual({ w: null, t: null, with: {} });

    for (const hash of ['', '#', '#w=', '#w=0', '#w=-3', '#w=1.5', '#w=abc', '#t=status', '#t=file&p=a']) {
      expect(parseRoute(hash)).toEqual({ w: null, t: null, with: {} });
    }
  });

  it("reads #list as the phone's list, kept over the device's route, and a URL as what a tab shows", () => {
    expect(parseRoute('#list')).toMatchObject({ w: null, t: null, list: true });
    expect(routeHash({ w: 3, t: 'status', list: true })).toBe('#list');
    expect(startRoute('#list', '#w=9&t=status')).toMatchObject({ w: null, list: true });
    // Only the whole hash is the list.
    expect(parseRoute('#w=3&list').list).toBeUndefined();
    expect(parseRoute('#list=1').list).toBeUndefined();

    const link = routeHash({ w: 3, t: 'link', with: { u: 'https://github.com/o/r/pull/5?x=1#y' } });

    expect(link).toBe('#w=3&t=link&u=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fpull%2F5%3Fx%3D1%23y');
    expect(parseRoute(link)).toMatchObject({ w: 3, t: 'link', with: { u: 'https://github.com/o/r/pull/5?x=1#y' } });
  });

  it('reads #worktrees as the worktree browser, with the worktree p shows, kept over the device\'s route', () => {
    expect(parseRoute('#worktrees')).toEqual({ w: null, t: null, with: {}, worktrees: { path: null } });
    expect(routeHash({ w: null, t: null, worktrees: { path: null } })).toBe('#worktrees');

    const shown = routeHash({ w: null, t: null, worktrees: { path: 'D:/src/orbit.worktrees/a b&c' } });

    expect(shown).toBe('#worktrees&p=D%3A%2Fsrc%2Forbit.worktrees%2Fa%20b%26c');
    expect(parseRoute(shown).worktrees).toEqual({ path: 'D:/src/orbit.worktrees/a b&c' });
    expect(parseRoute('#worktrees&p=').worktrees).toEqual({ path: null });
    // Another environment's browser names it by its ID; a bare address is the page's own.
    expect(routeHash({ w: null, t: null, worktrees: { path: 'D:/w', environment: 'env-b' } })).toBe('#worktrees&p=D%3A%2Fw&e=env-b');
    expect(routeHash({ w: null, t: null, worktrees: { path: null, environment: 'env-b' } })).toBe('#worktrees&e=env-b');
    expect(parseRoute('#worktrees&p=D%3A%2Fw&e=env-b').worktrees).toEqual({ path: 'D:/w', environment: 'env-b' });
    expect(startRoute('#worktrees&p=D%3A%2Fw', '#w=9')).toMatchObject({ w: null, worktrees: { path: 'D:/w' } });
    // Only the whole name is the browser.
    expect(parseRoute('#worktreesx').worktrees).toBeUndefined();
    expect(parseRoute('#w=3&worktrees').worktrees).toBeUndefined();
    // A history entry's mark: the list's, a worktree's, or none.
    expect([worktreesEntry({ volantView: 'worktrees', path: null }), worktreesEntry({ volantView: 'worktrees', path: 'D:/w', environment: 'e1' }), worktreesEntry({ volantView: 'worktrees' }), worktreesEntry({ volantView: 'settings', path: null }), worktreesEntry(null)]).toEqual([{ path: null }, { path: 'D:/w', environment: 'e1' }, null, null, null]);
    expect([viewEntry({ volantView: 'settings' }), viewEntry({ volantView: 'task-manager' }), viewEntry({ volantView: 'other' }), viewEntry(null)]).toEqual(['settings', 'task-manager', null, null]);
  });

  it('gives what a tab shows as text, without the values it lacks, and reads a whole number', () => {
    expect(routeWith({ p: 'src/a.ts', l: 7, f: null, u: undefined, e: '' })).toEqual({ p: 'src/a.ts', l: '7' });
    expect([whole('7'), whole('0'), whole('-2'), whole('1.5'), whole('x'), whole(''), whole(null), whole(undefined)]).toEqual([7, null, null, null, null, null, null, null]);
  });

  it("starts on the address's route, or with none in it on the one this device kept, as an installed app started again at its start URL", () => {
    expect(startRoute('#w=3', '#w=9&t=status')).toMatchObject({ w: 3, t: null });
    expect(startRoute('', '#w=9&t=status')).toMatchObject({ w: 9, t: 'status' });
    expect(startRoute('#h=4&hk=k', '#w=9')).toMatchObject({ w: 9, t: null });
    expect(startRoute('', null)).toMatchObject({ w: null, t: null });
    expect(startRoute('', '#')).toMatchObject({ w: null, t: null });
  });

  it('keeps a scroll place per work item and tab, the latest few, and nothing from a malformed value', () => {
    const one = { id: 'r1', offset: -12, pinned: false, top: 0 };

    expect(parseScrolls(JSON.stringify({ '3 conversation': one, '3 status': { id: null, offset: 0, pinned: false, top: 240 }, bad: { id: 1 } }))).toEqual({ '3 conversation': one, '3 status': { id: null, offset: 0, pinned: false, top: 240 } });

    for (const raw of [null, '', '{', '[]', 'null']) {
      expect(parseScrolls(raw)).toEqual({});
    }

    let places = {};

    for (let at = 0; at < SCROLLS_KEPT + 5; at++) {
      places = withScroll(places, `${at} status`, { ...one, top: at });
    }

    places = withScroll(places, '10 status', { ...one, top: 99 });
    expect(Object.keys(places)).toHaveLength(SCROLLS_KEPT);
    expect(Object.keys(places).at(-1)).toBe('10 status');
    expect(Object.keys(places)[0]).toBe('5 status');
  });

  it("names a plugin's app and the environment it shows, and starts on it", () => {
    expect([routeHash({ w: null, t: null, app: { id: 'week-log' } }), routeHash({ w: null, t: null, app: { id: 'week-log', environment: 'env-2' } })]).toEqual(['#app=week-log', '#app=week-log&e=env-2']);
    expect([parseRoute('#app=week-log').app, parseRoute('#app=week-log&e=env-2').app, parseRoute('#app=Bad%20Id').app]).toEqual([{ id: 'week-log' }, { id: 'week-log', environment: 'env-2' }, undefined]);
    expect(startRoute('#app=week-log', '#w=3').app).toEqual({ id: 'week-log' });
    expect([viewEntry({ volantView: 'app:week-log' }), viewEntry({ volantView: 'app:' })]).toEqual(['app:week-log', null]);
  });
});
