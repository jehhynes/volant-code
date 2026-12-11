import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { rendered } from '../../test/rendered.js';
import { repositoryFixtures, scope } from './repositoryFixtures.js';
import type { WorktreeRow } from '@volant/shared/routes/worktreeRoutes';

const row = (path: string, change: Partial<WorktreeRow> = {}): WorktreeRow => ({ path, name: path.split('/').at(-1)!, repo: 'orbit', branch: path.split('/').at(-1)!, head: 'c'.repeat(40), changed: 2, fresh: false, session: false, stamp: `stamp ${path}`, ...change });
/** A work item with two worktrees its session reported, newest first, then the session's folder. */
const listed = { ...scope(), worktrees: ['/wt/web', '/wt/auth', '/wt'] };
const answer = (rows: WorktreeRow[], pick: string | null = null) => ({ scopeGen: 3, pick, rows });
const ROWS = [row('/wt/web', { fresh: true, changed: 7 }), row('/wt/auth', { changed: 4 }), row('/wt', { session: true, branch: 'main', changed: 0 })];

describe("a work item's worktrees", () => {
  const fixture = repositoryFixtures();
  const wtOf = (url: string): string | null => new URLSearchParams(url.slice(url.indexOf('?'))).get('wt');
  const reads = (path: string) => fixture.addresses.filter((one) => one.url.startsWith(path)).map((one) => one.url);
  const posted = (path: string) => fixture.addresses.filter((one) => one.url === path).map((one) => one.body);
  const start = async () => {
    fixture.worktreeAnswers.push(answer(ROWS));
    const { source } = await fixture.start();

    source.emit('scope', { scope: listed });
    await rendered();
    await fixture.openTab();
    return { source };
  };
  const repoRows = () => [...fixture.tree().querySelectorAll<HTMLElement>('.worktree-row')];

  it('lists them under REPOSITORIES newest report first with branch, count, dot and session, and reads the newest', async () => {
    await start();

    expect(fixture.tree().querySelector('[data-section="repos"] .tree-label')!.textContent).toBe('REPOSITORIES');
    expect(fixture.tree().querySelector('[data-section="repos"] .tree-sub')!.textContent).toBe('3');
    expect(repoRows().map((one) => [one.querySelector('.worktree-name')!.textContent, one.querySelector('.worktree-branch')!.textContent, one.querySelector('.worktree-count, .worktree-tag')?.textContent ?? '', one.querySelector('.worktree-dot') !== null, one.classList.contains('selected')])).toEqual([
      ['web', 'web', '7', false, true],
      ['auth', 'auth', '4', false, false],
      ['wt', 'main', 'session', false, false],
    ]);
    // The newest is read in both tabs' reads, and its dot clears for every device once shown.
    await vi.waitFor(() => expect(reads('/v1/conversation/changes?').map(wtOf).at(-1)).toBe('/wt/web'));
    expect(posted('/v1/conversation/worktree-seen')[0]).toEqual(expect.objectContaining({ pageKey: 'pk', scopeGen: 3, workItemId: 1, path: '/wt/web', stamp: 'stamp /wt/web' }));
  });

  it('shows no REPOSITORIES with one worktree', async () => {
    fixture.worktreeAnswers.push(answer([row('/wt', { session: true })]));
    await fixture.start();
    await fixture.openTab();

    expect(fixture.tree().querySelector('[data-section="repos"]')).toBeNull();
    expect(fixture.root.querySelector('.worktree-chip')).toBeNull();
  });

  it('picks a worktree for every device, the tab staying open and reading there, and follows another device’s pick', async () => {
    const { source } = await start();

    act(() => repoRows()[1]!.querySelector<HTMLElement>('.tree-row')!.click());
    await rendered();
    await vi.waitFor(() => expect(posted('/v1/conversation/worktree-pick')).toHaveLength(1));
    expect(posted('/v1/conversation/worktree-pick')[0]).toMatchObject({ scopeGen: 3, workItemId: 1, path: '/wt/auth' });
    await vi.waitFor(() => expect(reads('/v1/conversation/changes?').map(wtOf).at(-1)).toBe('/wt/auth'));
    expect(fixture.root.querySelector('.diff-view')).not.toBeNull();
    expect(repoRows()[1]!.classList.contains('selected')).toBe(true);

    // Another device picks the session's folder: this page follows.
    source.emit('worktree-pick', { workItemId: 1, pick: '/wt' });
    await rendered();
    await vi.waitFor(() => expect(reads('/v1/conversation/changes?').map(wtOf).at(-1)).toBe('/wt'));
    expect(repoRows()[2]!.classList.contains('selected')).toBe(true);
    // Another work item's pick changes nothing here.
    source.emit('worktree-pick', { workItemId: 2, pick: '/wt/web' });
    await rendered();
    expect(repoRows()[2]!.classList.contains('selected')).toBe(true);
  });

  it('follows a new report to the top until the operator picks, and a pick whose folder is gone falls back to the newest', async () => {
    const { source } = await start();

    fixture.worktreeAnswers.push(answer([row('/wt/new'), ...ROWS]));
    source.emit('scope', { scope: { ...listed, worktrees: ['/wt/new', ...listed.worktrees] } });
    await rendered();
    await vi.waitFor(() => expect(reads('/v1/conversation/changes?').map(wtOf).at(-1)).toBe('/wt/new'));

    // A pick stays put through a newer report, and once its folder leaves the list the newest shows.
    fixture.worktreeAnswers.push(answer(ROWS, '/wt/auth'));
    source.emit('scope', { scope: { ...listed, pick: '/wt/auth' } });
    await rendered();
    await vi.waitFor(() => expect(reads('/v1/conversation/changes?').map(wtOf).at(-1)).toBe('/wt/auth'));
    source.emit('scope', { scope: { ...listed, worktrees: ['/wt/newer', '/wt/web', '/wt/auth', '/wt'], pick: '/wt/auth' } });
    await rendered();
    expect(reads('/v1/conversation/changes?').map(wtOf).at(-1)).toBe('/wt/auth');
    source.emit('scope', { scope: { ...listed, worktrees: ['/wt/newer', '/wt'], pick: '/wt/auth' } });
    await rendered();
    await vi.waitFor(() => expect(reads('/v1/conversation/changes?').map(wtOf).at(-1)).toBe('/wt/newer'));
  });

  it('keeps the page responsive while the worktree shown is read again after it changed on disk', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await start();
    await vi.waitFor(() => expect(posted('/v1/conversation/worktree-seen').length).toBeGreaterThan(0));

    let release = (): void => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const native = globalThis.queueMicrotask;
    let queued = 0;

    // A loop of microtasks never lets the page take a timer, an event or an answer; past a bound the test fails rather than hang.
    vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((task) => {
      if (++queued > 5_000) {
        throw new Error('The page queued microtasks without end.');
      }

      native(task);
    });
    // The shown worktree changed on disk: its new state is fresh, and the tabs read it again, held.
    fixture.changesGates.push(gate, gate);
    fixture.worktreeAnswers.push(answer([{ ...ROWS[0]!, stamp: 'stamp 2', fresh: true }, ROWS[1]!, ROWS[2]!]));
    await act(async () => void vi.advanceTimersByTime(10_000));
    vi.useRealTimers();

    for (let turn = 0; turn < 5; turn++) {
      await fixture.flush();
    }

    expect(queued).toBeLessThan(5_000);
    // Once the tabs show the change, its dot clears for every device.
    release();
    await vi.waitFor(() => expect(posted('/v1/conversation/worktree-seen').at(-1)).toMatchObject({ path: '/wt/web', stamp: 'stamp 2' }));
  });

  it('reads a newly reported worktree once', async () => {
    const { source } = await start();
    const listReads = (wt: string) => reads('/v1/conversation/changes?').filter((url) => wtOf(url) === wt && !url.includes('from=HEAD')).length;

    fixture.worktreeAnswers.push(answer([row('/wt/new'), ...ROWS]));
    source.emit('scope', { scope: { ...listed, worktrees: ['/wt/new', ...listed.worktrees] } });
    await rendered();
    await vi.waitFor(() => expect(listReads('/wt/new')).toBe(1));

    for (let turn = 0; turn < 5; turn++) {
      await fixture.flush();
    }

    expect(listReads('/wt/new')).toBe(1);
    expect(reads('/v1/conversation/stack?').filter((url) => wtOf(url) === '/wt/new')).toHaveLength(1);
  });

  it('reads the list every 10 s only while the tab shows on a visible page', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await start();

    const polls = () => reads('/v1/conversation/worktrees').length;
    const before = polls();

    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(polls()).toBe(before + 1);

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });

    try {
      await act(async () => void vi.advanceTimersByTime(30_000));
      expect(polls()).toBe(before + 1);
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    }
  });

  it("puts a chip in the Changes bar while the tree is not pinned, which opens the flyout at REPOSITORIES, with the dot for another worktree's changes", async () => {
    fixture.worktreeAnswers.push(answer([row('/wt/web'), row('/wt/auth', { fresh: true }), row('/wt', { session: true })]));
    const { source } = await fixture.start(390);

    source.emit('scope', { scope: listed });
    await rendered();
    await fixture.openTab();

    const chip = fixture.root.querySelector<HTMLElement>('.changes-bar .worktree-chip')!;

    expect(chip.querySelector('.worktree-chip-name')!.textContent).toBe('web');
    expect(chip.querySelector('.worktree-dot')).not.toBeNull();
    act(() => chip.click());
    await rendered();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
    expect(fixture.tree().querySelector('[data-section="repos"]')).not.toBeNull();
  });

  it('moves off a worktree whose folder went, once a read of the list leaves it out, with no new scope', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { source } = await start();

    source.emit('scope', { scope: { ...listed, pick: '/wt/auth' } });
    await rendered();
    await vi.waitFor(() => expect(reads('/v1/conversation/changes?').map(wtOf).at(-1)).toBe('/wt/auth'));

    // auth's folder is removed: the next read lists web and the session's folder, and the tabs follow the newest.
    fixture.worktreeAnswers.push(answer([ROWS[0]!, ROWS[2]!], '/wt/auth'));
    await act(async () => void vi.advanceTimersByTime(10_000));
    vi.useRealTimers();
    await vi.waitFor(() => expect(reads('/v1/conversation/changes?').map(wtOf).at(-1)).toBe('/wt/web'));
  });

  it("keeps a pick another device made while a read of the list was on its way", async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { source } = await start();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const polls = reads('/v1/conversation/worktrees').length;

    // A poll starts, held, with the list as it was before the pick.
    fixture.worktreeAnswers.push(gate.then(() => answer(ROWS, null)) as never);
    await act(async () => void vi.advanceTimersByTime(10_000));
    vi.useRealTimers();
    await vi.waitFor(() => expect(reads('/v1/conversation/worktrees').length).toBe(polls + 1));
    source.emit('worktree-pick', { workItemId: 1, pick: '/wt/auth' });
    await rendered();
    release();
    await vi.waitFor(() => expect(reads('/v1/conversation/changes?').map(wtOf).at(-1)).toBe('/wt/auth'));
    await rendered();
    expect(repoRows()[1]!.classList.contains('selected')).toBe(true);
  });

  it('reads the list again when the scope lists another worktree while a read of it was on its way', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { source } = await start();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => (release = resolve));

    fixture.worktreeAnswers.push(gate.then(() => answer(ROWS)) as never);
    await act(async () => void vi.advanceTimersByTime(10_000));
    vi.useRealTimers();
    source.emit('scope', { scope: { ...listed, worktrees: ['/wt/new', ...listed.worktrees] } });
    await rendered();
    release();
    await vi.waitFor(() => expect(repoRows().map((one) => one.querySelector('.worktree-name')!.textContent)).toEqual(['new', 'web', 'auth', 'wt']));
  });

  it('clears no dot and reads no list while the worktree browser covers the work item', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    fixture.worktreeAnswers.push(answer([row('/wt', { session: true })]), answer(ROWS));
    const { source } = await fixture.start();

    act(() => fixture.root.querySelector<HTMLElement>('[data-action="icon-strip-worktrees"]')!.click());
    await rendered();

    const before = reads('/v1/conversation/worktrees').length;

    source.emit('scope', { scope: listed });
    await rendered();
    await act(async () => void vi.advanceTimersByTime(30_000));
    vi.useRealTimers();
    expect(posted('/v1/conversation/worktree-seen')).toEqual([]);
    expect(reads('/v1/conversation/worktrees').length).toBe(before);
  });
});
