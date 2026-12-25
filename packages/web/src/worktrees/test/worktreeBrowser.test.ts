import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'preact/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rendered } from '../../test/rendered.js';
import { stylesheet } from '../../test/css.js';
import { repositoryFixtures, scope, STACK } from '../../files/test/repositoryFixtures.js';
import { secondLine, shownBy } from '../worktreeBrowser.js';
import { worktreesEntry } from '../../shell/route.js';
import type { BrowsedWorktree } from '@volant/shared/routes/worktreeRoutes';

const tree = (path: string, change: Partial<BrowsedWorktree> = {}): BrowsedWorktree => ({ path, name: path.split('/').at(-1)!, branch: path.split('/').at(-1)!, head: '4be19d2a1f0e6c8d9b7a5c3e1f2d4b6a8c0e2f41', main: false, locked: false, ...change });
const REPOS = {
  repos: [
    {
      name: 'acme/orbit',
      root: 'D:/src/orbit',
      worktrees: [
        tree('D:/src/orbit', { branch: 'main', main: true }),
        tree('D:/src/orbit.worktrees/billing-export', { workItem: { id: 2, title: 'Export invoices as CSV', status: 'review' } }),
        tree('D:/src/orbit.worktrees/spike-cache', { branch: null, locked: true }),
      ],
    },
    { name: 'acme/lantern-docs', root: 'D:/src/lantern-docs', worktrees: [tree('D:/src/lantern-docs', { branch: 'main', main: true })] },
  ],
  errors: [],
};

describe('a worktree row', () => {
  it('names its branch, or the detached HEAD, then its work item, or that it is the main worktree or has none', () => {
    expect(secondLine(REPOS.repos[0]!.worktrees[0]!)).toBe('main · main worktree');
    expect(secondLine(REPOS.repos[0]!.worktrees[1]!)).toBe('billing-export · Export invoices as CSV');
    expect(secondLine(REPOS.repos[0]!.worktrees[2]!)).toBe('detached at 4be19d2 · no work item');
  });

  it('shows under a filter of its folder, branch, HEAD or work item, in any case', () => {
    const billing = REPOS.repos[0]!.worktrees[1]!;

    expect(['', 'BILLING', 'invoices', 'orbit.worktrees'].map((filter) => shownBy(filter, billing))).toEqual([true, true, true, true]);
    expect(shownBy('lantern', billing)).toBe(false);
  });
});

describe('the worktree browser', () => {
  const fixture = repositoryFixtures();

  // The address the test before left would open the browser at the start.
  beforeEach(() => history.replaceState(null, '', '#'));
  const open = async (width = 1440) => {
    fixture.browseRepos = REPOS;
    fixture.browseCounts = { 'D:/src/orbit.worktrees/billing-export': 2, 'D:/src/orbit.worktrees/spike-cache': 1 };
    fixture.browseUpstreams = { 'D:/src/orbit.worktrees/billing-export': { upstream: 'origin/billing-export', ahead: 2, behind: 1 }, 'D:/src/lantern-docs': { upstream: null, ahead: null, behind: null } };

    const started = await fixture.start(width);
    const button = fixture.root.querySelector<HTMLElement>(width > 600 ? '[data-action="icon-strip-worktrees"]' : '[data-action="bottom-bar-worktrees"]')!;

    act(() => button.click());
    await rendered();
    await vi.waitFor(() => expect(fixture.root.querySelectorAll('.wt-item .worktree-count')).toHaveLength(2));
    // The count shows the number; its tooltip says what it counts.
    expect([...fixture.root.querySelectorAll('.wt-item .worktree-count')].map((one) => one.getAttribute('data-tip'))).toEqual(['Uncommitted changes', 'Uncommitted changes']);
    return started;
  };
  const items = () => [...fixture.root.querySelectorAll<HTMLElement>('.wt-item')];
  const names = () => items().map((one) => one.querySelector('.wt-name')!.textContent);
  const heads = () => [...fixture.root.querySelectorAll<HTMLElement>('.wt-list .group-head')];
  const typeFilter = async (text: string) => {
    const box = fixture.root.querySelector<HTMLInputElement>('[data-action="worktrees-filter"]')!;

    box.value = text;
    act(() => void box.dispatchEvent(new Event('input', { bubbles: true })));
    await rendered();
  };
  const reads = (path: string) => fixture.addresses.filter((one) => one.url.startsWith(path)).map((one) => one.url);
  const wtOf = (url: string): string | null => new URLSearchParams(url.slice(url.indexOf('?'))).get('wt');

  it("lists Settings' repositories, each worktree with its icon, branch, how far it is ahead of and behind its upstream, work item and count, the counts read in batches", async () => {
    await open();

    expect(heads().map((one) => [one.querySelector('.group-title')!.textContent, one.querySelector('.group-count')!.textContent, one.dataset['tip'], one.getAttribute('aria-expanded')])).toEqual([
      ['acme/orbit', '3', 'D:/src/orbit', 'true'],
      ['acme/lantern-docs', '1', 'D:/src/lantern-docs', 'true'],
    ]);
    expect(items().map((one) => [one.querySelector('.codicon')!.className.replace('codicon codicon-', ''), one.querySelector('.wt-name')!.textContent, one.querySelector('.wt-sub')!.textContent, one.querySelector('.worktree-count')?.textContent ?? '', one.querySelector('.codicon-lock') !== null])).toEqual([
      ['home', 'orbit', 'main · main worktree', '', false],
      ['git-branch', 'billing-export', 'billing-export · ↑2 ↓1 · Export invoices as CSV', '2', false],
      ['git-commit', 'spike-cache', 'detached at 4be19d2 · no work item', '1', true],
      ['home', 'lantern-docs', 'main · no upstream · main worktree', '', false],
    ]);
    // A worktree's work item follows the work item's briefcase; a row with none has no briefcase.
    expect(items().map((one) => [...one.querySelectorAll('.wt-sub .codicon')].map((icon) => [icon.className, icon.nextSibling?.textContent]))).toEqual([[], [['codicon codicon-briefcase wt-sub-icon', 'Export invoices as CSV']], [], []]);
    expect(reads('/v1/conversation/browse/status').map((url) => new URLSearchParams(url.slice(url.indexOf('?'))).get('paths')!.split('\n').length)).toEqual([4]);
    expect(fixture.root.querySelector('[data-action="icon-strip-worktrees"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('says there are no repositories, with Add repository… opening Settings › Repositories', async () => {
    fixture.browseRepos = { repos: [], errors: [] };
    await fixture.start(1440);
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="icon-strip-worktrees"]')!.click());
    await vi.waitFor(() => expect(fixture.root.querySelector('.wt-scroll .wt-note')?.textContent).toBe('No repositories. Add repository…'));
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktrees-add-repository"]')!.click());
    await vi.waitFor(() => expect(fixture.root.querySelector('.settings-main-head .settings-title')?.textContent).toBe('Repositories'));
  });

  it('filters the list as typed', async () => {
    await open();
    await typeFilter('spike');
    expect(names()).toEqual(['spike-cache']);
    expect(heads().map((one) => [one.querySelector('.group-count')!.textContent, one.querySelector('.group-count')!.getAttribute('aria-label')])).toEqual([['1', '1 worktree']]);
  });

  it("collapses and expands a repository's group from its head, keeping the worktree shown, and keeps the choice on this device", async () => {
    await open();
    act(() => items()[1]!.click());
    await rendered();

    act(() => heads()[0]!.click());
    await rendered();
    expect(heads()[0]!.getAttribute('aria-expanded')).toBe('false');
    expect(heads()[0]!.querySelector('.codicon-chevron-right')).not.toBeNull();
    // As in the work items list, a collapsed group still shows the row that is open.
    expect(names()).toEqual(['billing-export', 'lantern-docs']);
    expect(JSON.parse(localStorage.getItem('volant.worktreeGroups')!)).toEqual({ 'D:/src/orbit': false });

    // Closing and opening the browser keeps it collapsed.
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="icon-strip-worktrees"]')!.click());
    await rendered();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="icon-strip-worktrees"]')!.click());
    await rendered();
    await vi.waitFor(() => expect(heads()).toHaveLength(2));
    expect(heads()[0]!.getAttribute('aria-expanded')).toBe('false');

    act(() => heads()[0]!.click());
    await rendered();
    expect(heads()[0]!.getAttribute('aria-expanded')).toBe('true');
    expect(names()).toEqual(['orbit', 'billing-export', 'spike-cache', 'lantern-docs']);
    expect(JSON.parse(localStorage.getItem('volant.worktreeGroups')!)).toEqual({ 'D:/src/orbit': true });
  });

  it('starts with the groups this device collapsed on an earlier load', async () => {
    localStorage.setItem('volant.worktreeGroups', JSON.stringify({ 'D:/src/lantern-docs': false, 'D:/src/orbit': true }));
    await open();

    expect(heads().map((one) => one.getAttribute('aria-expanded'))).toEqual(['true', 'false']);
    expect(names()).toEqual(['orbit', 'billing-export', 'spike-cache']);
  });

  it('shows the matches of a collapsed group while filtering, and leaves out a group with none', async () => {
    await open();
    act(() => heads()[0]!.click());
    await rendered();
    await typeFilter('spike');

    expect(heads().map((one) => [one.querySelector('.group-title')!.textContent, one.getAttribute('aria-expanded')])).toEqual([['acme/orbit', 'true']]);
    expect(names()).toEqual(['spike-cache']);

    await typeFilter('');
    expect(heads()[0]!.getAttribute('aria-expanded')).toBe('false');
  });

  it("keeps every repository's head a Tab stop: the work items list's single Tab stop leaves them alone", async () => {
    await open();
    act(() => heads()[1]!.focus());
    await rendered();

    expect(heads().map((one) => one.tabIndex)).toEqual([0, 0]);
    expect(heads().every((one) => one.tagName === 'BUTTON')).toBe(true);
  });

  it("draws the worktree's pane flush with its edges, as a work item's panes", () => {
    const css = stylesheet(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../worktrees.css'), 'utf8'));

    expect(css).toMatch(/#panel\.worktrees-pane \{[^}]*padding: 0 0 var\(--vc-end\);/);
    // A row focused under its group's pinned head scrolls to below it.
    expect(css).toMatch(/\.wt-item \{[^}]*scroll-margin-top: var\(--group-head-height\);/);
  });

  it("shows a worktree's Changes through the browser's routes with no Viewed ticks, its Files, and goes to its work item on that worktree", async () => {
    const { source } = await open();

    act(() => items()[1]!.click());
    await rendered();
    await vi.waitFor(() => expect(reads('/v1/conversation/browse/changes?').map(wtOf)).toContain('D:/src/orbit.worktrees/billing-export'));
    await vi.waitFor(() => expect(fixture.root.querySelector('.wt-view .change-row, .wt-view .tree-item.file')).not.toBeNull());

    // No head line over the strip: the pane's own header names the repository, worktree, branch and path. Its actions end the strip.
    expect(fixture.root.querySelector('#head')!.textContent).toBe('');
    expect(fixture.root.querySelector('.wt-view .tree-worktree .tree-branch')?.textContent).toBe(STACK.branch);
    expect([...fixture.root.querySelectorAll('.wt-tabs > .wt-actions > [data-action]')].map((one) => one.getAttribute('data-action'))).toEqual(['worktree-open-code', 'worktree-go-to']);
    // Go to this work item shows the work item's briefcase, its name the action.
    expect(fixture.root.querySelector('.wt-actions [data-action="worktree-go-to"] .codicon')?.className).toBe('codicon codicon-briefcase');
    expect(fixture.root.querySelector('.wt-actions [data-action="worktree-go-to"]')?.getAttribute('aria-label')).toBe('Go to this work item');
    expect(fixture.root.querySelector('[data-action="worktree-back"]')).toBeNull();
    expect(fixture.root.querySelector('.wt-view input[type="checkbox"]')).toBeNull();
    // The work item's own routes never read it.
    expect(reads('/v1/conversation/changes?').map(wtOf)).not.toContain('D:/src/orbit.worktrees/billing-export');

    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-tab-files"]')!.click());
    await rendered();
    await vi.waitFor(() => expect(reads('/v1/conversation/browse/tree?').map(wtOf)).toContain('D:/src/orbit.worktrees/billing-export'));

    // Go to this work item: the browser closes, the page selects the work item, and picks the worktree once its scope lists it.
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-go-to"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.wt-list')).toBeNull();
    await vi.waitFor(() => expect(fixture.addresses.some((one) => one.url === '/v1/conversation/select' && one.body?.['workItemId'] === 2)).toBe(true));
    source.emit('scope', { scope: { ...scope(), scopeGen: 4, workItemId: 2, workItem: { ...scope().workItem, workItemId: 2 }, worktrees: ['D:/src/orbit.worktrees/billing-export', '/wt'] } });
    await rendered();
    await vi.waitFor(() => expect(fixture.addresses.filter((one) => one.url === '/v1/conversation/worktree-pick').map((one) => one.body?.['path'])).toEqual(['D:/src/orbit.worktrees/billing-export']));
  });

  it('keeps showing the worktree before, the chosen row selected at once, until the chosen one is read', async () => {
    await open();
    act(() => items()[1]!.click());
    await rendered();
    await vi.waitFor(() => expect(fixture.root.querySelector('.wt-view .changes-tree .tree-repo-name')?.textContent).toBe('jessy'));

    let release = (): void => {};
    const gate = new Promise<void>((resolve) => (release = resolve));

    fixture.changesGates.push(gate, gate);
    fixture.stackGates.push(gate);
    fixture.stackAnswers.push({ ...STACK, repo: 'spike', root: 'D:/src/orbit.worktrees/spike-cache' });
    act(() => items()[2]!.click());
    await rendered();
    await fixture.flush();

    expect(items().map((one) => one.classList.contains('selected'))).toEqual([false, false, true, false]);
    // Go to this work item is billing-export's, which has one; spike-cache has none.
    expect(fixture.root.querySelector('[data-action="worktree-go-to"]')).not.toBeNull();
    expect(fixture.root.querySelector('.wt-view .changes-tree .tree-repo-name')!.textContent).toBe('jessy');
    expect(fixture.root.querySelector('.wt-view .diff-view')!.classList.contains('switching')).toBe(true);

    release();
    await vi.waitFor(() => expect(fixture.root.querySelector('[data-action="worktree-go-to"]')).toBeNull());
    expect(fixture.root.querySelector('.wt-view .changes-tree .tree-repo-name')!.textContent).toBe('spike');
    expect(fixture.root.querySelector('.wt-view .diff-view')!.classList.contains('switching')).toBe(false);
  });

  it('reads a worktree anew when it is chosen again after Back on a phone', async () => {
    await open(390);

    const changesOf = () => reads('/v1/conversation/browse/changes?').filter((url) => wtOf(url) === 'D:/src/orbit.worktrees/billing-export' && !url.includes('from=HEAD')).length;

    act(() => items()[1]!.click());
    await rendered();
    await vi.waitFor(() => expect(changesOf()).toBe(1));
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-back"]')!.click());
    await rendered();
    act(() => items()[1]!.click());
    await rendered();
    await vi.waitFor(() => expect(changesOf()).toBe(2));
  });

  it("names the worktree in the chip of a phone's Changes and Files bars, and opens Files' tree again for another worktree, which shows no file", async () => {
    await open(390);
    act(() => items()[1]!.click());
    await rendered();

    const label = () => fixture.root.querySelector<HTMLElement>('.wt-view .changes-bar > .worktree-chip');

    await vi.waitFor(() => expect(label()?.dataset['tip']).toBe(`D:/src/orbit.worktrees/billing-export\n${STACK.branch}\nShow or hide the tree (Ctrl+B)`));
    expect(label()!.querySelector('.worktree-dot')).toBeNull();
    expect(label()!.textContent).toBe('billing-export');

    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-tab-files"]')!.click());
    await rendered();
    await vi.waitFor(() => expect(fixture.root.querySelector('.wt-view .tree-item.file, .wt-view .tree-item')).not.toBeNull());

    const view = () => fixture.root.querySelector<HTMLElement>('.wt-view .diff-view.files-view')!;

    expect(label()!.textContent).toBe('billing-export');
    expect(view().classList.contains('tree-open')).toBe(true);
    await vi.waitFor(() => expect(fixture.row('README.md')).toBeDefined());
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(view().classList.contains('tree-open')).toBe(false);
    // The browser has no file tabs to open it in.
    expect(view().querySelector('[data-action="viewer-copy-path"]')).not.toBeNull();
    expect(view().querySelector('[data-action="file-open-tab"]')).toBeNull();

    // Another worktree starts Files anew: no file, and the tree open over the empty view.
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-back"]')!.click());
    await rendered();
    act(() => items()[2]!.click());
    await rendered();
    await vi.waitFor(() => expect(view().querySelector('.diff-host > .empty')?.textContent).toBe('No file open.'));
    expect(view().classList.contains('tree-open')).toBe(true);
    expect(label()!.textContent).toBe('spike-cache');
  });

  it('opens a worktree in VS Code from this computer only', async () => {
    await open();
    // A worktree no work item used has no Go to this work item.
    act(() => items()[2]!.click());
    await rendered();
    expect([...fixture.root.querySelectorAll('.wt-actions > [data-action]')].map((one) => one.getAttribute('data-action'))).toEqual(['worktree-open-code']);

    const left = fixture.root.querySelector('[data-action="worktree-open-code"]');

    act(() => items()[1]!.click());
    await rendered();
    // Another worktree's button is its own, so one still working for the worktree left does not show here.
    expect(fixture.root.querySelector('[data-action="worktree-open-code"]')).not.toBe(left);

    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-open-code"]')!.click());
    await vi.waitFor(() => expect(fixture.addresses.filter((one) => one.url === '/v1/conversation/browse/open-code').map((one) => one.body?.['wt'])).toEqual(['D:/src/orbit.worktrees/billing-export']));
    await vi.waitFor(() => expect(fixture.root.querySelector('.toast .codicon-check')?.nextElementSibling?.textContent).toBe('Open in VS Code · billing-export'));
  });

  it('is the phone bar’s Worktrees: the list full screen, a worktree drilled into with a way back, and Work closes it', async () => {
    await open(390);

    expect(fixture.root.querySelector('#root, .listing') ?? document.documentElement).not.toBeNull();
    expect(fixture.root.querySelector('[data-action="bottom-bar-worktrees"]')!.classList.contains('active')).toBe(true);
    act(() => items()[1]!.click());
    await rendered();
    // The strip starts with the way back and ends with More, which holds Open in VS Code and Go to this work item.
    expect(fixture.root.querySelector('.wt-tabs > [data-action="worktree-back"]:first-child')).not.toBeNull();
    expect(fixture.root.querySelector('.wt-view > .bar-frame:first-child > .wt-tabs:only-child')).not.toBeNull();
    expect(fixture.root.querySelector('.wt-actions')).toBeNull();
    act(() => fixture.root.querySelector<HTMLElement>('.wt-tabs [data-action="worktree-more"]')!.click());
    await rendered();
    expect([...fixture.root.querySelectorAll('.wt-tabs [role="menu"] .menu-row')].map((one) => [one.getAttribute('data-action'), one.textContent])).toEqual([
      ['worktree-open-code', 'Open in VS Code'],
      ['worktree-go-to', 'Go to this work item'],
    ]);
    expect(fixture.root.querySelector('.wt-tabs [role="menu"] [data-action="worktree-go-to"] .menu-gutter .codicon')?.className).toBe('codicon codicon-briefcase');
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-back"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.wt-tabs')).toBeNull();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="bottom-bar-work"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.wt-list')).toBeNull();
  });
  it("opens the drawer on the list from the worktree's strip where the work items list is unpinned, and closes it on a worktree chosen there", async () => {
    // A tablet's width outside the phone's layout, the list unpinned into the drawer.
    localStorage.setItem('volant.listUnpinned', '1');
    await open(912);

    const root = fixture.root;
    const back = () => fixture.root.querySelector<HTMLElement>('.wt-tabs > [data-action="worktree-back"]:first-child');

    // With no worktree shown the list is the page's column, with no way back to it.
    expect(root.classList.contains('drawers')).toBe(true);
    expect(root.classList.contains('listing')).toBe(true);
    act(() => items()[1]!.click());
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);
    expect(root.classList.contains('drawer-open')).toBe(false);

    // The strip's Back opens the drawer on the worktree list, the worktree shown focused there once the drawer shows, and leaves the worktree shown.
    let shownAtFocus = false;

    items()[1]!.addEventListener('focus', () => (shownAtFocus = root.classList.contains('drawer-open')), { once: true });
    act(() => back()!.click());
    await rendered();
    expect(root.classList.contains('drawer-open')).toBe(true);
    expect(fixture.root.querySelector('.side .wt-list')).not.toBeNull();
    expect(document.activeElement).toBe(items()[1]);
    expect(shownAtFocus).toBe(true);
    expect(fixture.root.querySelector('.wt-tabs')).not.toBeNull();

    // Another worktree chosen in the drawer shows, and the drawer closes.
    act(() => items()[2]!.click());
    await rendered();
    expect(root.classList.contains('drawer-open')).toBe(false);
    expect(items()[2]!.getAttribute('aria-current')).toBe('true');

    // The list in the drawer has no Back; the icon strip's Worktrees closes the browser, and the drawer with it.
    act(() => back()!.click());
    await rendered();
    expect(fixture.root.querySelector('.wt-list-head button.icon:not([data-action="worktrees-refresh"])')).toBeNull();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="icon-strip-worktrees"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.wt-list')).toBeNull();
    expect(root.classList.contains('drawer-open')).toBe(false);
  });

  it('keeps the way back to the unpinned list while the worktree shown is no longer listed, focuses the filter in a drawer with no row, and gives Back the focus when the drawer goes for a phone', async () => {
    localStorage.setItem('volant.listUnpinned', '1');
    await open(912);

    const root = fixture.root;
    const back = () => fixture.root.querySelector<HTMLElement>('.wt-tabs > [data-action="worktree-back"]');

    act(() => items()[1]!.click());
    await rendered();

    // A refresh that no longer lists the worktree shown keeps Back, which still opens the drawer on the list.
    fixture.browseRepos = { repos: [{ ...REPOS.repos[0]!, worktrees: [REPOS.repos[0]!.worktrees[0]!] }], errors: [] };
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktrees-refresh"]')!.click());
    await vi.waitFor(() => expect(items()).toHaveLength(1));
    expect(fixture.root.querySelector('.wt-view.empty')).not.toBeNull();
    act(() => back()!.click());
    await rendered();
    expect(root.classList.contains('drawer-open')).toBe(true);

    // With no row under the filter, the drawer opened again focuses the filter.
    await typeFilter('nothing-matches');
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    expect(root.classList.contains('drawer-open')).toBe(false);
    act(() => back()!.click());
    await rendered();
    expect(document.activeElement).toBe(fixture.root.querySelector('[data-action="worktrees-filter"]'));

    // Narrowed to a phone, which hides the list (list.css), the drawer goes and the focus leaves it for the strip's Back.
    const side = root.querySelector('.side')!;

    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => ({ display: element === side ? 'none' : 'block' }) as CSSStyleDeclaration);
    window.innerWidth = 390;
    act(() => void window.dispatchEvent(new Event('resize')));
    await rendered();
    expect(root.classList.contains('drawer-open')).toBe(false);
    expect(document.activeElement).toBe(back());
  });

  it('keeps the list a column beside the worktree, with no way back in its strip, where the list is pinned at a tablet width', async () => {
    await open(912);
    act(() => items()[1]!.click());
    await rendered();
    expect(fixture.root.classList.contains('drawers')).toBe(false);
    expect(fixture.root.querySelector('[data-action="worktree-back"]')).toBeNull();
  });

  describe('and the address', () => {
    const BILLING = 'D:/src/orbit.worktrees/billing-export';
    const BILLING_HASH = `#worktrees&p=${encodeURIComponent(BILLING)}`;
    /** Starts the page on `hash` at `width`, as a reload of that address does. */
    const reload = async (hash: string, width: number) => {
      fixture.browseRepos = REPOS;
      fixture.browseCounts = {};
      history.replaceState(history.state, '', hash);
      window.innerWidth = width;
      await fixture.start(width);
      await rendered();
    };
    const back = async () => {
      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      history.back();
      await popped;
      await rendered();
    };
    const selected = () => items().filter((one) => one.classList.contains('selected')).map((one) => one.dataset['path']);

    it('follows the browser and its worktree on a wide page, adding no history entry, and gives the work item its address again once closed', async () => {
      const before = history.length;

      await open();
      // The page started on no work item's address.
      const started = '';

      expect(location.hash).toBe('#worktrees');
      act(() => items()[1]!.click());
      await rendered();
      expect(location.hash).toBe(BILLING_HASH);
      expect(history.length).toBe(before);
      expect(worktreesEntry(history.state)).toBeNull();

      act(() => fixture.root.querySelector<HTMLElement>('[data-action="icon-strip-worktrees"]')!.click());
      await rendered();
      expect(fixture.root.querySelector('.wt-list')).toBeNull();
      expect(location.hash).toBe(started);
    });

    it('opens the browser on its worktree after a reload, once the list holds it', async () => {
      await reload(BILLING_HASH, 1440);

      await vi.waitFor(() => expect(selected()).toEqual([BILLING]));
      await vi.waitFor(() => expect(reads('/v1/conversation/browse/changes?').map(wtOf)).toContain(BILLING));
      expect(location.hash).toBe(BILLING_HASH);
    });

    it('shows the list alone after a reload of a worktree no longer listed, and reads nothing of it', async () => {
      const gone = 'D:/src/orbit.worktrees/removed';

      await reload(`#worktrees&p=${encodeURIComponent(gone)}`, 1440);

      await vi.waitFor(() => expect(items()).toHaveLength(4));
      await vi.waitFor(() => expect(location.hash).toBe('#worktrees'));
      expect(selected()).toEqual([]);
      expect(fixture.addresses.some((one) => one.url.includes('/browse/') && wtOf(one.url) === gone)).toBe(false);
    });

    it("steps out of the worktree, then closes the browser, with a phone's Back", async () => {
      await open(390);
      expect(worktreesEntry(history.state)).toEqual({ path: null });
      act(() => items()[1]!.click());
      await rendered();
      expect(worktreesEntry(history.state)).toEqual({ path: BILLING });
      expect(location.hash).toBe(BILLING_HASH);

      await back();
      expect(fixture.root.querySelector('.wt-list')).not.toBeNull();
      expect(fixture.root.querySelector('.wt-tabs')).toBeNull();
      expect(location.hash).toBe('#worktrees');

      await back();
      expect(fixture.root.querySelector('.wt-list')).toBeNull();
      expect(fixture.root.querySelector('[data-action="bottom-bar-work"]')!.classList.contains('active')).toBe(true);
      // The entry the browser opened over, with the list's address.
      expect(worktreesEntry(history.state)).toBeNull();
      expect(location.hash).toBe('#list');
    });

    it("takes the worktree's entry away with the page's own back arrow, and the browser's with Work", async () => {
      await open(390);
      act(() => items()[1]!.click());
      await rendered();

      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-back"]')!.click());
      await popped;
      await rendered();
      expect(worktreesEntry(history.state)).toEqual({ path: null });
      expect(location.hash).toBe('#worktrees');

      act(() => items()[2]!.click());
      await rendered();

      const left = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      act(() => fixture.root.querySelector<HTMLElement>('[data-action="bottom-bar-work"]')!.click());
      await left;
      await vi.waitFor(() => expect(worktreesEntry(history.state)).toBeNull());
      await rendered();
      expect(fixture.root.querySelector('.wt-list')).toBeNull();
      expect(location.hash).toBe('#list');
    });

    it("has no Back in its list's head on a phone, where the browser's back closes it and takes its entry", async () => {
      await open(390);
      expect(worktreesEntry(history.state)).toEqual({ path: null });
      expect(fixture.root.querySelector('.wt-list-head > h2:first-child')).not.toBeNull();
      expect(fixture.root.querySelector('.wt-list-head [data-action="worktrees-back"]')).toBeNull();

      const left = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      history.back();
      await left;
      await rendered();
      expect(fixture.root.querySelector('.wt-list')).toBeNull();
      expect(worktreesEntry(history.state)).toBeNull();
      expect(fixture.root.querySelector('[data-action="bottom-bar-work"]')!.classList.contains('active')).toBe(true);
    });

    it("has no Back in its list's head on a wide page, where the icon strip's Worktrees closes it, back to the work item", async () => {
      await open();
      act(() => items()[1]!.click());
      await rendered();
      expect(fixture.root.querySelector('.wt-list-head > h2:first-child')).not.toBeNull();
      expect(fixture.root.querySelector('[data-action="worktrees-back"]')).toBeNull();
      act(() => fixture.root.querySelector<HTMLElement>('[data-action="icon-strip-worktrees"]')!.click());
      await rendered();
      expect(fixture.root.querySelector('.wt-list')).toBeNull();
      expect(fixture.root.querySelector('[data-action="icon-strip-worktrees"]')!.getAttribute('aria-pressed')).toBe('false');
    });

    it('keeps the worktree an address named through a failed list read, and selects it once a later read lists it', async () => {
      fixture.browseRefusals.push('git did not answer.');
      await reload(BILLING_HASH, 1440);

      await vi.waitFor(() => expect(fixture.root.querySelector('.wt-list .wt-note.error')?.textContent).toBe('git did not answer.'));
      expect(location.hash).toBe(BILLING_HASH);
      act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktrees-refresh"]')!.click());
      await vi.waitFor(() => expect(selected()).toEqual([BILLING]));
      await vi.waitFor(() => expect(reads('/v1/conversation/browse/changes?').map(wtOf)).toContain(BILLING));
    });

    it('closes the browser on a wide page when the address leaves it, as by Back to an address edited by hand', async () => {
      await open();

      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      location.hash = '#list';
      await popped;
      await rendered();
      expect(fixture.root.querySelector('.wt-list')).toBeNull();
    });

    it("opens the browser and its worktree again with a phone's forward after Back closed it", async () => {
      await open(390);
      act(() => items()[1]!.click());
      await rendered();
      await back();
      await back();
      expect(fixture.root.querySelector('.wt-list')).toBeNull();

      const forward = async () => {
        const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

        history.forward();
        await popped;
        await rendered();
      };

      await forward();
      expect(fixture.root.querySelector('.wt-list')).not.toBeNull();
      expect(worktreesEntry(history.state)).toEqual({ path: null });
      await forward();
      await vi.waitFor(() => expect(fixture.root.querySelector('.wt-tabs')).not.toBeNull());
      expect(location.hash).toBe(BILLING_HASH);
    });

    it("gives Server, opened from a phone's worktree, the address under the browser, and returns to the browser with Back", async () => {
      await open(390);
      act(() => items()[1]!.click());
      await rendered();
      act(() => fixture.root.querySelector<HTMLElement>('[data-action="bottom-bar-task-manager"]')!.click());
      await rendered();
      expect((history.state as Record<string, unknown>)['volantView']).toBe('task-manager');
      expect(location.hash).not.toContain('worktrees');

      // From a Server page, Back shows Server's navigation before it returns to the browser.
      act(() => fixture.root.querySelector<HTMLElement>('.side .settings-nav-entry[data-page="log"]')!.click());
      await rendered();
      expect(fixture.root.classList.contains('listing')).toBe(false);
      await back();
      expect(fixture.root.querySelector('nav[aria-label="Server pages"]')).not.toBeNull();
      expect(fixture.root.classList.contains('listing')).toBe(true);
      expect(fixture.root.querySelector('.wt-list')).toBeNull();
      expect((history.state as Record<string, unknown>)['volantView']).toBe('task-manager');
      expect(location.hash).not.toContain('worktrees');

      await back();
      expect(fixture.root.querySelector('nav[aria-label="Server pages"]')).toBeNull();
      expect(fixture.root.querySelector('.wt-list')).not.toBeNull();
      expect(worktreesEntry(history.state)).toEqual({ path: null });
    });

    it("opens the conversation under the browser with a phone's Back after a reload on the browser's entry", async () => {
      history.replaceState(null, '', '#list');
      history.pushState({ volantConversation: true }, '', '#w=1');
      history.pushState({ volantView: 'worktrees', path: null }, '', '#worktrees');
      await reload('#worktrees', 390);
      await vi.waitFor(() => expect(items()).toHaveLength(4));

      await back();
      expect(fixture.root.querySelector('.wt-list')).toBeNull();
      await vi.waitFor(() => expect(fixture.root.classList.contains('work-item-open')).toBe(true));
      expect(location.hash).toBe('#w=1');
    });

    it("rebuilds a phone's entries after a reload of a worktree's address, so Back steps out of it, then to the list", async () => {
      await reload(BILLING_HASH, 390);

      await vi.waitFor(() => expect(worktreesEntry(history.state)).toEqual({ path: BILLING }));
      await vi.waitFor(() => expect(fixture.root.querySelector('.wt-tabs')).not.toBeNull());

      await back();
      expect(worktreesEntry(history.state)).toEqual({ path: null });
      expect(fixture.root.querySelector('.wt-tabs')).toBeNull();

      await back();
      expect(fixture.root.querySelector('.wt-list')).toBeNull();
      expect(location.hash).toBe('#list');
    });
  });
});
