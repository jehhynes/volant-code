import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'preact/test-utils';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import { startPage } from '../main.js';
import { ARTIFACTS_OPENED, ARTIFACTS_SEEN } from '../files/artifactState.js';
import { rendered } from './rendered.js';
import { message, reply, session, scope, listRow, listGroup, FakeSource, serverAnswer } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';

const HOUR = 60 * 60 * 1000;
const NOW = 10 * 24 * HOUR;
/** Twelve artifacts written an hour apart, the newest an hour ago. */
const twelve: ArtifactView[] = Array.from({ length: 12 }, (_, index) => ({ path: `@${index + 1}/a${index}.md`, owner: 'chat', kind: 'note', title: `Note ${index}`, ext: 'md', type: 'markdown', updatedAt: NOW - (12 - index) * HOUR, announcedAt: NOW - (12 - index) * HOUR }));

describe('the archived artifacts on the page', () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const click = async (selector: string) => {
    act(() => root.querySelector<HTMLElement>(selector)!.click());
    await rendered();
  };
  const tabPaths = () => [...root.querySelectorAll<HTMLElement>('#detail .artifact-tab[data-path]')].map((tab) => tab.dataset['path']);
  const menuRows = () => [...root.querySelectorAll<HTMLElement>('#detail .tab-menu .menu-row')].map((row) => row.dataset['path'] ?? row.dataset['action'] ?? row.dataset['side']);

  /** The page on a wide screen with History open, the work item's artifacts as given, this device having seen it with `seen`. */
  const start = async (artifacts: readonly ArtifactView[], seen: Record<string, number>) => {
    window.innerWidth = 1920;
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    localStorage.setItem(ARTIFACTS_SEEN, JSON.stringify({ [String(scope.workItemId)]: seen }));

    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);

    startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => NOW });
    FakeSource.last!.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [message('m1', 1), reply('r1', 2)], more: false, state: null, artifacts, unread: 0 });
    await rendered();
    await click('[data-action="actions"]');
    await click('.actions-menu [data-action="row-history"]');
    return { source: FakeSource.last! };
  };

  it('keeps a chosen artifact tab in its place, with its focus, so the arrows go on from it', async () => {
    await start(twelve, Object.fromEntries(twelve.map((one) => [one.path, one.updatedAt])));
    const before = tabPaths();
    const tab = () => root.querySelector<HTMLElement>('#detail .artifact-tab[data-path="@6/a5.md"] [role="tab"]')!;

    tab().focus();
    await click('#detail .artifact-tab[data-path="@6/a5.md"] [role="tab"]');
    expect(tabPaths()).toEqual(before);
    expect(document.activeElement).toBe(tab());
    act(() => void tab().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    await rendered();
    expect((document.activeElement as HTMLElement).closest<HTMLElement>('.artifact-tab')!.dataset['path']).toBe('@5/a4.md');
  });

  it('keeps the focus on an artifact tab that a new announcement moves to the front, so the arrows go on from it', async () => {
    const { source } = await start(twelve, Object.fromEntries(twelve.map((one) => [one.path, one.updatedAt])));
    const tab = () => root.querySelector<HTMLElement>('#detail .artifact-tab[data-path="@6/a5.md"] [role="tab"]')!;

    tab().focus();
    act(() => source.emit('artifact', { artifact: { ...twelve[5]!, announcedAt: NOW } }));
    await rendered();
    expect(tabPaths()[0]).toBe('@6/a5.md');
    expect(document.activeElement).toBe(tab());
    act(() => void tab().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    await rendered();
    expect((document.activeElement as HTMLElement).closest<HTMLElement>('.artifact-tab')!.dataset['path']).toBe('@12/a11.md');
  });

  it('gives tabs to the newest ten and every unread artifact, keeps the rest under More\'s Show more row, and brings one back when chosen', async () => {
    // a11 is unread, a0 too; a1 was read under the name it had in the artifact folder.
    const moved = { ...twelve[1]!, was: 'chat/a1.md' };
    const seen = { ...Object.fromEntries(twelve.slice(2, 11).map((one) => [one.path, one.updatedAt])), 'chat/a1.md': moved.updatedAt };

    await start([twelve[0]!, moved, ...twelve.slice(2)], seen);
    expect(tabPaths()).toEqual(['@12/a11.md', '@11/a10.md', '@10/a9.md', '@9/a8.md', '@8/a7.md', '@7/a6.md', '@6/a5.md', '@5/a4.md', '@4/a3.md', '@3/a2.md', '@1/a0.md']);

    // More repeats every artifact kept, those with tabs too.
    await click('#detail [data-action="tab-menu"]');
    expect(menuRows()).toEqual([...tabPaths(), 'archived-artifacts']);
    // Showing the archived rows keeps the menu open.
    await click('#detail .tab-menu [data-action="archived-artifacts"]');
    expect(menuRows()).toEqual([...tabPaths(), 'archived-artifacts', '@2/a1.md']);

    await click('#detail .tab-menu [data-path="@2/a1.md"]');
    expect(root.querySelector('#detail .tab-menu')).toBeNull();
    expect(tabPaths()).toContain('@2/a1.md');
    expect(JSON.parse(localStorage.getItem(ARTIFACTS_OPENED)!)).toEqual({ [String(scope.workItemId)]: { '@2/a1.md': NOW } });

    // Opened now, it is among the ten with the latest activity once another tab shows, yet its tab keeps its place by its change; a2, now
    // eleventh and read, is archived, and a0 stays while unread.
    await click('#detail [data-action="artifact"][data-path="@12/a11.md"]');
    expect(tabPaths()).toEqual(['@12/a11.md', '@11/a10.md', '@10/a9.md', '@9/a8.md', '@8/a7.md', '@7/a6.md', '@6/a5.md', '@5/a4.md', '@4/a3.md', '@2/a1.md', '@1/a0.md']);
    // More lists the same, the chosen a11 marked, and a2 under Show more.
    await click('#detail [data-action="tab-menu"]');
    expect(menuRows()).toEqual([...tabPaths(), 'archived-artifacts']);
    expect([...root.querySelectorAll<HTMLElement>('#detail .tab-menu .menu-row.selected')].map((row) => row.dataset['path'])).toEqual(['@12/a11.md']);
  });
});
