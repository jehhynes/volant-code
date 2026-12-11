import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { rendered } from '../../test/rendered.js';
import { repositoryFixtures, scope } from '../../files/test/repositoryFixtures.js';
import { secondLine, shownBy } from '../worktreeBrowser.js';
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
  const open = async (width = 1440) => {
    fixture.browseRepos = REPOS;
    fixture.browseCounts = { 'D:/src/orbit.worktrees/billing-export': 2, 'D:/src/orbit.worktrees/spike-cache': 1 };

    const started = await fixture.start(width);
    const button = fixture.root.querySelector<HTMLElement>(width > 600 ? '[data-action="icon-strip-worktrees"]' : '[data-action="bottom-bar-worktrees"]')!;

    act(() => button.click());
    await rendered();
    await vi.waitFor(() => expect(fixture.root.querySelectorAll('.wt-item .worktree-count')).toHaveLength(2));
    return started;
  };
  const items = () => [...fixture.root.querySelectorAll<HTMLElement>('.wt-item')];
  const reads = (path: string) => fixture.addresses.filter((one) => one.url.startsWith(path)).map((one) => one.url);
  const wtOf = (url: string): string | null => new URLSearchParams(url.slice(url.indexOf('?'))).get('wt');

  it("lists Settings' repositories, each worktree with its icon, branch, work item and count, the counts read in batches", async () => {
    await open();

    expect([...fixture.root.querySelectorAll('.wt-repo-head .name')].map((one) => one.textContent)).toEqual(['acme/orbit', 'acme/lantern-docs']);
    expect(items().map((one) => [one.querySelector('.codicon')!.className.replace('codicon codicon-', ''), one.querySelector('.wt-name')!.textContent, one.querySelector('.wt-sub')!.textContent, one.querySelector('.worktree-count')?.textContent ?? '', one.querySelector('.codicon-lock') !== null])).toEqual([
      ['home', 'orbit', 'main · main worktree', '', false],
      ['git-branch', 'billing-export', 'billing-export · Export invoices as CSV', '2', false],
      ['git-commit', 'spike-cache', 'detached at 4be19d2 · no work item', '1', true],
      ['home', 'lantern-docs', 'main · main worktree', '', false],
    ]);
    expect(reads('/v1/conversation/browse/status').map((url) => new URLSearchParams(url.slice(url.indexOf('?'))).get('paths')!.split('\n').length)).toEqual([4]);
    expect(fixture.root.querySelector('[data-action="icon-strip-worktrees"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('filters the list as typed', async () => {
    await open();

    const box = fixture.root.querySelector<HTMLInputElement>('[data-action="worktrees-filter"]')!;

    box.value = 'spike';
    act(() => void box.dispatchEvent(new Event('input', { bubbles: true })));
    await rendered();
    expect(items().map((one) => one.querySelector('.wt-name')!.textContent)).toEqual(['spike-cache']);
  });

  it("shows a worktree's Changes through the browser's routes with no Viewed ticks, its Files, and goes to its work item on that worktree", async () => {
    const { source } = await open();

    act(() => items()[1]!.click());
    await rendered();
    await vi.waitFor(() => expect(reads('/v1/conversation/browse/changes?').map(wtOf)).toContain('D:/src/orbit.worktrees/billing-export'));
    await vi.waitFor(() => expect(fixture.root.querySelector('.wt-view .change-row, .wt-view .tree-item.file')).not.toBeNull());

    expect(fixture.root.querySelector('.wt-view-head .name')!.textContent).toBe('billing-export');
    expect(fixture.root.querySelector('.wt-view-head .sub')!.textContent).toBe('acme/orbit · branch billing-export · D:/src/orbit.worktrees/billing-export');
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

  it('opens a worktree in VS Code from this computer only', async () => {
    await open();
    act(() => items()[1]!.click());
    await rendered();

    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-open-code"]')!.click());
    await vi.waitFor(() => expect(fixture.addresses.filter((one) => one.url === '/v1/conversation/browse/open-code').map((one) => one.body?.['wt'])).toEqual(['D:/src/orbit.worktrees/billing-export']));
  });

  it('is the phone bar’s Worktrees: the list full screen, a worktree drilled into with a way back, and Work items closes it', async () => {
    await open(390);

    expect(fixture.root.querySelector('#root, .listing') ?? document.documentElement).not.toBeNull();
    expect(fixture.root.querySelector('[data-action="bottom-bar-worktrees"]')!.classList.contains('active')).toBe(true);
    act(() => items()[1]!.click());
    await rendered();
    expect(fixture.root.querySelector('[data-action="worktree-back"]')).not.toBeNull();
    // Its Go to this work item is a full-width button under the head.
    expect(fixture.root.querySelector('.wt-goto-row [data-action="worktree-go-to"]')).not.toBeNull();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-back"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.wt-view-head')).toBeNull();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="bottom-bar-work"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.wt-list')).toBeNull();
  });
});
