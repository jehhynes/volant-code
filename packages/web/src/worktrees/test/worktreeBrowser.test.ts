import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { rendered } from '../../test/rendered.js';
import { stylesheet } from '../../test/css.js';
import { repositoryFixtures, scope, STACK } from '../../files/test/repositoryFixtures.js';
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

  it("lists Settings' repositories, each worktree with its icon, branch, work item and count, the counts read in batches", async () => {
    await open();

    expect(heads().map((one) => [one.querySelector('.group-title')!.textContent, one.querySelector('.group-count')!.textContent, one.title, one.getAttribute('aria-expanded')])).toEqual([
      ['acme/orbit', '3', 'D:/src/orbit', 'true'],
      ['acme/lantern-docs', '1', 'D:/src/lantern-docs', 'true'],
    ]);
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

  it('opens a worktree in VS Code from this computer only', async () => {
    await open();
    // A worktree no work item used has no Go to this work item.
    act(() => items()[2]!.click());
    await rendered();
    expect([...fixture.root.querySelectorAll('.wt-actions > [data-action]')].map((one) => one.getAttribute('data-action'))).toEqual(['worktree-open-code']);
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
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="worktree-back"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.wt-tabs')).toBeNull();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="bottom-bar-work"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.wt-list')).toBeNull();
  });
});
