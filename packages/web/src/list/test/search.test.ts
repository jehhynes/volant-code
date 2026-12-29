import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageGroup, PageHeader, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { Store } from '../../shell/store.js';
import { rowKey } from '../listState.js';
import { listSearch, SEARCH_DELAY_MS } from '../search.js';
import { listGroup, listRow } from '../../test/pageFixtures.js';

describe("the list's search", () => {
  const groups: PageGroup[] = [listGroup('progress', [listRow(1, { search: 'Fix the inbox · gh 1' }), listRow(2, { search: 'Quotes · gh 2' })]), listGroup('done', [listRow(3, { search: 'Old inbox fix · gh 3' })])];
  const shown = (search: ReturnType<typeof listSearch>) => search.filtered(groups).groups.map((group) => [group.key, group.rows.map((row) => row.workItemId)]);
  let page: AbortController;
  let asked: Array<Record<string, unknown>>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    page = new AbortController();
    asked = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const search = () =>
    listSearch(
      new Store(),
      { get: () => ({ groups, header: null }), subscribe: () => () => {}, checked: () => [], lookOf: (key: string) => ({ key, name: key }) },
      async (_name, body) => {
        asked.push(body);
        return { status: 200, body: { rows: [listRow(9, { search: 'Older inbox · gh 9' })], more: false } };
      },
      () => new Date(2026, 10, 21, 12).getTime(),
      page.signal,
    );

  it('filters the list from its slice, adds the Done rows the server found for a range past two weeks, and shows every row again once cleared', async () => {
    const one = search();

    one.type('inbox');
    expect(shown(one)).toEqual([['progress', [1, 2]], ['done', [3]]]);
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    expect(shown(one)).toEqual([['progress', [1]], ['done', [3]]]);
    expect(asked).toEqual([]);
    one.setRange(1);
    await vi.waitFor(() => expect(shown(one)).toEqual([['progress', [1]], ['done', [3, 9]]]));
    expect(asked).toEqual([{ text: 'inbox', since: new Date(2026, 9, 21, 12).getTime(), limit: 100 }]);
    // The range applies without text too, to Done alone, until the first range.
    one.clear();
    expect(one.get()).toMatchObject({ query: '', filter: '', range: 1, older: [] });
    await vi.waitFor(() => expect(shown(one)).toEqual([['progress', [1, 2]], ['done', [3, 9]]]));
    expect(one.filtered(groups).filtering).toBe(false);
    expect(asked.at(-1)).toMatchObject({ text: '' });
    one.setRange(0);
    expect(shown(one)).toEqual([['progress', [1, 2]], ['done', [3]]]);
  });

  /** A search whose environments answer with what `answers` holds as they are asked. */
  const answering = (answers: Array<() => Record<string, unknown>>, listed: PageGroup[] = groups) =>
    listSearch(new Store(), { get: () => ({ groups: listed, header: null }), subscribe: () => () => {}, checked: () => [], lookOf: (key: string) => ({ key, name: key }) }, async () => ({ status: 200, body: {} }), () => new Date(2026, 10, 21, 12).getTime(), page.signal, () =>
      answers.map((answer, at) => ({ own: at === 0, address: `http://env-${at}`, id: `env-${at}`, name: `Computer ${at}`, local: at === 0, post: async (_name: string, body: Record<string, unknown>) => (asked.push(body), { status: 200, body: answer() }) })),
    );
  const older = (id: number, doneAt: number) => listRow(id, { search: 'inbox', order: [-doneAt] });

  it('leaves out an older row that a group lists, as reopened work', async () => {
    const one = answering([() => ({ rows: [older(1, 500), older(9, 400)], more: false, through: 0 })]);

    one.setRange(3);
    await vi.waitFor(() => expect(shown(one)).toEqual([['progress', [1, 2]], ['done', [3, 9]]]));
  });

  it('asks for more rows on Show more, a wider range and a refresh, keeps the rows shown meanwhile, and starts over for another range', async () => {
    let answer: Record<string, unknown> = { rows: [older(9, 500)], more: true, through: 500 };
    const one = answering([() => answer]);

    one.setRange(1);
    await vi.waitFor(() => expect(one.get()).toMatchObject({ more: true, through: 500, pending: false }));
    answer = { rows: [older(9, 500), older(8, 400)], more: false, through: 300 };
    one.showMore();
    expect(one.get()).toMatchObject({ pending: true, older: [{ workItemId: 9 }] });
    await vi.waitFor(() => expect(one.get()).toMatchObject({ more: false, through: 300, older: [{ workItemId: 9 }, { workItemId: 8 }] }));
    one.setRange(2, true);
    expect(one.get().older).toHaveLength(2);
    await vi.waitFor(() => expect(one.get().pending).toBe(false));
    // A deleted row goes, with as many rows asked for as before.
    answer = { rows: [older(8, 400)], more: false, through: 300 };
    one.refresh();
    await vi.waitFor(() => expect(shown(one)).toEqual([['progress', [1, 2]], ['done', [3, 8]]]));
    one.setRange(3);
    expect(one.get().older).toEqual([]);
    expect(asked.map((body) => body['limit'])).toEqual([100, 200, 200, 200, 100]);
  });

  it('shows the rows of several environments back to where each has answered, and names one of an older build', async () => {
    let second: Record<string, unknown> = { rows: [older(7, 450), older(6, 100)], more: false, through: 0 };
    const one = answering([() => ({ rows: [older(9, 500), older(8, 400)], more: true, through: 400 }), () => second]);

    one.setRange(3);
    // Row 6 waits, as the first environment may have rows between.
    await vi.waitFor(() => expect(one.get().older.map((row) => row.workItemId)).toEqual([9, 7, 8]));
    expect(one.get()).toMatchObject({ through: 400, more: true, error: null });
    second = { rows: [], more: false };
    one.showMore();
    await vi.waitFor(() => expect(one.get()).toMatchObject({ through: null, more: true, error: 'Could not load older work from Computer 1. Update Volant Code on Computer 1.' }));
  });

  it('asks again for the rows found further back once the repositories change, dropping an answer asked before', async () => {
    const header = (folder: string) => ({ notices: [], sources: [], repos: [{ name: 'acme/app', folder }], autoStart: true, harnesses: [] }) as PageHeader;
    let listed = { groups, header: header('D:/git/app') };
    const listeners: Array<() => void> = [];
    const answers: Array<(rows: number) => void> = [];
    const one = listSearch(
      new Store(),
      { get: () => listed, subscribe: (listener) => (listeners.push(listener as () => void), () => {}), checked: () => [], lookOf: (key: string) => ({ key, name: key }) },
      (_name, body) => {
        asked.push(body);
        return new Promise((done) => answers.push((id) => done({ status: 200, body: { rows: [listRow(id, { search: `Older inbox · gh ${id}` })], more: false } })));
      },
      () => new Date(2026, 10, 21, 12).getTime(),
      page.signal,
    );
    const change = (next: typeof listed) => {
      listed = next;
      for (const listener of listeners) listener();
    };

    one.type('inbox');
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    one.setRange(1);
    answers[0]!(9);
    await vi.waitFor(() => expect(shown(one)).toEqual([['progress', [1]], ['done', [3, 9]]]));

    // A list change that leaves the repositories as they were asks nothing.
    change({ groups: [...groups], header: header('D:/git/app') });
    expect(asked).toHaveLength(1);

    change({ groups, header: header('D:/git/app2') });
    expect(asked).toHaveLength(2);
    change({ groups, header: header('D:/git/app') });
    expect(asked).toHaveLength(3);
    // The answer to the second ask comes last and is dropped; the third's shows.
    answers[2]!(11);
    await vi.waitFor(() => expect(shown(one)).toEqual([['progress', [1]], ['done', [3, 11]]]));
    answers[1]!(10);
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    expect(shown(one)).toEqual([['progress', [1]], ['done', [3, 11]]]);
  });

  it('hides the sources unchecked, found older rows included, keeps one checked, and keeps the choice and the range on the device', async () => {
    const kept = new Map<string, string>();
    const storage = { read: (key: string) => kept.get(key) ?? null, write: (key: string, value: string) => (kept.set(key, value), true) };
    const mixed: PageGroup[] = [listGroup('progress', [listRow(1, { search: 'inbox', project: 'p', source: 'app' }), listRow(2, { search: 'inbox', project: 'q', source: 'app' })]), listGroup('review', [listRow(3, { search: 'inbox', project: 'p', source: 'adhoc' })])];
    let listed = mixed;
    const one = listSearch(
      new Store(),
      { get: () => ({ groups: listed, header: null }), subscribe: () => () => {}, checked: () => [], lookOf: (key: string) => ({ key, name: key }) },
      async () => ({ status: 200, body: { rows: [listRow(9, { search: 'inbox', project: 'p', source: 'desk' })], more: false } }),
      () => new Date(2026, 10, 21, 12).getTime(),
      page.signal,
      undefined,
      storage,
    );
    const ids = () => one.filtered(listed).groups.map((group) => [group.key, group.rows.map((row) => row.workItemId)]);

    // Sources of one name in two projects are two, and the filter alone is no search.
    one.toggleSource('p app');
    expect(ids()).toEqual([['progress', [2]], ['review', [3]]]);
    expect(one.filtered(listed).filtering).toBe(false);
    one.toggleSource('p adhoc');
    expect(ids()).toEqual([['progress', [2]], ['review', []]]);
    // The last checked source stays checked.
    one.toggleSource('q app');
    expect(one.hiddenSources()).toEqual(['p app', 'p adhoc']);
    // While only hidden sources have rows, every row shows.
    listed = [mixed[1]!];
    expect(one.hiddenSources()).toEqual([]);
    expect(ids()).toEqual([['review', [3]]]);
    listed = mixed;
    one.toggleSource('p adhoc');
    expect(ids()).toEqual([['progress', [2]], ['review', [3]]]);
    one.clear();
    expect(ids()).toEqual([['progress', [2]], ['review', [3]]]);
    one.toggleSource('p app');

    // A source that only the rows found further back have is offered and hidden too.
    listed = [...mixed, listGroup('done', [])];
    one.type('inbox');
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    one.setRange(1);
    await vi.waitFor(() => expect(ids().at(-1)).toEqual(['done', [9]]));
    expect(one.rows().map((row) => row.workItemId)).toEqual([1, 2, 3, 9]);
    one.toggleSource('p desk');
    expect(ids()).toEqual([['progress', [1, 2]], ['review', [3]], ['done', []]]);
    one.clear();
    expect(one.get()).toMatchObject({ query: '', filter: '', range: 1, hiddenSources: ['p desk'] });

    // A page loaded later on the device has both.
    const later = listSearch(new Store(), { get: () => ({ groups: listed, header: null }), subscribe: () => () => {}, checked: () => [], lookOf: (key: string) => ({ key, name: key }) }, async () => ({ status: 200, body: {} }), () => 0, page.signal, undefined, storage);

    expect(later.get()).toMatchObject({ query: '', range: 1, hiddenSources: ['p desk'] });
  });

  it("keeps a hidden source of a project that is not shown while another project's source changes", () => {
    const rowsOf = (project: string): PageGroup[] => [listGroup('progress', [listRow(1, { project, source: 'app' }), listRow(2, { project, source: 'desk' })])];
    let listed = rowsOf('p');
    const one = listSearch(new Store(), { get: () => ({ groups: listed, header: null }), subscribe: () => () => {}, checked: () => [], lookOf: (key: string) => ({ key, name: key }) }, async () => ({ status: 200, body: {} }), () => 0, page.signal);

    one.toggleSource('p desk');
    listed = rowsOf('q');
    expect(one.hiddenSources()).toEqual([]);
    one.toggleSource('q app');
    expect(one.hiddenSources()).toEqual(['q app']);
    listed = rowsOf('p');
    expect(one.hiddenSources()).toEqual(['p desk']);
  });

  it("hides Ad-hoc in one project only, and checks the sources given", () => {
    const listed: PageGroup[] = [listGroup('progress', [listRow(1, { project: 'p', source: 'adhoc' }), listRow(2, { project: 'p', source: 'app' }), listRow(3, { project: 'q', source: 'adhoc' }), listRow(4, { project: 'q', source: 'app' })])];
    const one = listSearch(new Store(), { get: () => ({ groups: listed, header: null }), subscribe: () => () => {}, checked: () => [], lookOf: (key: string) => ({ key, name: key }) }, async () => ({ status: 200, body: {} }), () => 0, page.signal);
    const ids = () => one.shown(listed)[0]!.rows.map((row) => row.workItemId);

    one.toggleSource('p adhoc');
    expect(ids()).toEqual([2, 3, 4]);
    one.toggleSource('q app');
    expect(ids()).toEqual([2, 3]);
    one.showSources(['p adhoc', 'p app']);
    expect(ids()).toEqual([1, 2, 3]);
    one.showSources();
    expect(ids()).toEqual([1, 2, 3, 4]);
  });

  it('leaves out Blocked on you and Snoozed once a hidden source empties them, and names the sources with work waiting', () => {
    const waiting: PageGroup[] = [listGroup('review', [listRow(1, { source: 'app' })]), listGroup('blocked', [listRow(2, { source: 'adhoc', stripe: 'warning' })]), listGroup('snoozed', [listRow(3, { source: 'adhoc' })])];
    const one = listSearch(new Store(), { get: () => ({ groups: waiting, header: null }), subscribe: () => () => {}, checked: () => [], lookOf: (key: string) => ({ key, name: key }) }, async () => ({ status: 200, body: {} }), () => 0, page.signal);

    expect([...one.waitingSources()]).toEqual([' adhoc']);
    one.toggleSource(' adhoc');
    expect(one.shown(waiting).map((group) => group.key)).toEqual(['review']);
  });

  it('applies no text typed before the page closed', () => {
    const one = search();

    one.type('inbox');
    page.abort();
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    expect(one.get().filter).toBe('');
    expect(shown(one)).toEqual([['progress', [1, 2]], ['done', [3]]]);
  });

  it("searches further back in every environment of the open project, keeps equal IDs apart and names each row's environment", async () => {
    const answer = (rows: PageRow[]) => async () => ({ status: 200, body: { rows, more: false } });
    const one = listSearch(new Store(), { get: () => ({ groups, header: null }), subscribe: () => () => {}, checked: () => [], lookOf: (key: string) => ({ key, name: key }) }, answer([]), () => new Date(2026, 10, 21, 12).getTime(), page.signal, () => [
      { own: true, address: 'http://127.0.0.1:47600', id: 'env-a', name: 'This computer', local: true, post: answer([listRow(9, { search: 'inbox', order: [-500] })]) },
      { own: false, address: 'https://laptop.example.ts.net', id: 'env-b', name: 'laptop', local: false, post: answer([listRow(9, { search: 'inbox', order: [-900], opens: [{ label: 'VS Code' }] as never })]) },
    ]);

    one.type('inbox');
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    one.setRange(1);
    await vi.waitFor(() => expect(one.get().older).toHaveLength(2));
    // VS Code opens only from the environment's own computer.
    expect(one.get().older.flatMap((row) => row.opens)).toEqual([]);
    expect(one.get().older.map((row) => [rowKey(row), row.environmentName])).toEqual([
      ['item:env-b/9', 'laptop'],
      ['item:9', 'This computer'],
    ]);
  });
});
