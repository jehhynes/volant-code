import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { rendered } from '../../test/rendered.js';
import { FakeSource, repositoryFixtures, scope, session, STACK } from './repositoryFixtures.js';
import type { WorktreeRow } from '@volant/shared/routes/worktreeRoutes';

const row = (path: string, change: Partial<WorktreeRow> = {}): WorktreeRow => ({ path, name: path.split('/').at(-1)!, repo: 'orbit', branch: path.split('/').at(-1)!, head: 'c'.repeat(40), upstream: null, ahead: null, behind: null, changed: 2, fresh: false, session: false, stamp: `stamp ${path}`, ...change });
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

  it('collapses and expands REPOSITORIES from its heading', async () => {
    await start();

    const heading = () => fixture.tree().querySelector<HTMLElement>('[data-section="repos"] .tree-row')!;

    expect(heading().getAttribute('aria-expanded')).toBe('true');
    act(() => heading().click());
    await rendered();
    expect(heading().getAttribute('aria-expanded')).toBe('false');
    expect(repoRows()).toHaveLength(0);
    act(() => heading().click());
    await rendered();
    expect(repoRows()).toHaveLength(3);
  });

  it('shows no REPOSITORIES with one worktree, and names it in the bar’s chip with no dot, its path and branch in the tooltip', async () => {
    fixture.worktreeAnswers.push(answer([row('/wt', { session: true, branch: 'main' })]));
    await fixture.start(390);
    await fixture.openTab();

    expect(fixture.tree().querySelector('[data-section="repos"]')).toBeNull();
    expect(fixture.tree().querySelector('.tree-head')!.classList.contains('with-repositories')).toBe(false);

    const chip = fixture.root.querySelector<HTMLElement>('.changes-bar > .worktree-chip')!;

    expect(chip.querySelector('.worktree-chip-name')!.textContent).toBe('wt');
    expect(chip.querySelector('.worktree-dot')).toBeNull();
    expect(chip.getAttribute('aria-label')).toBe('Show the tree and worktrees, worktree wt');
    // A phone's tree never pins, so Ctrl+B shows and hides it.
    expect(chip.dataset['tip']).toBe('/wt\nmain\nShow or hide the tree (Ctrl+B)');
    act(() => chip.click());
    await rendered();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });

  it('names the folder the tab reads in the chip before the worktrees are read', async () => {
    // No answer to the list of worktrees: it stays unread.
    fixture.worktreeAnswers.push(new Promise(() => undefined) as never);
    await fixture.start(390);
    await fixture.openTab();

    const chip = fixture.root.querySelector<HTMLElement>('.changes-bar > .worktree-chip')!;

    // The session's folder, which the tabs read until the list says otherwise.
    expect(chip.querySelector('.worktree-chip-name')!.textContent).toBe('wt');
    expect(chip.dataset['tip']).toBe('/wt\nShow or hide the tree (Ctrl+B)');
    expect(chip.querySelector('.worktree-dot')).toBeNull();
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

  describe('choosing another worktree', () => {
    const held = () => {
      let release = (): void => {};
      const gate = new Promise<void>((resolve) => (release = resolve));

      // The chosen worktree's list and uncommitted changes, then its stack, wait for the gate.
      fixture.changesGates.push(gate, gate);
      fixture.stackGates.push(gate);
      return release;
    };
    const shown = () => ({
      repo: fixture.tree().querySelector('.tree-repo-name')?.textContent,
      worktree: fixture.tree().querySelector('.tree-worktree span')?.textContent,
      note: fixture.root.querySelector('.diff-view > .diff-host .empty')?.textContent ?? null,
      switching: fixture.root.querySelector('.diff-view')!.classList.contains('switching'),
      selected: repoRows().findIndex((one) => one.classList.contains('selected')),
      chip: fixture.root.querySelector('.changes-bar .worktree-chip-name')?.textContent,
    });

    it('moves the choice at once and keeps showing the worktree before until the chosen one is read, then shows it in one change', async () => {
      // Unpinned, so the bar has the chip.
      localStorage.setItem('volant.changesTreePinned', '0');
      await start();

      const before = shown();
      const release = held();
      const draws: Array<ReturnType<typeof shown>> = [];
      const watch = new MutationObserver(() => draws.push(shown()));

      fixture.stackAnswers.push({ ...STACK, repo: 'auth-repo', root: '/wt/auth' });
      act(() => repoRows()[1]!.querySelector<HTMLElement>('.tree-row')!.click());
      await rendered();
      await fixture.flush();

      // The choice moved; the pane still shows web, read again, under a busy cue.
      expect(shown()).toEqual({ ...before, switching: true, selected: 1 });
      watch.observe(fixture.root, { subtree: true, childList: true, characterData: true, attributes: true });
      release();
      await vi.waitFor(() => expect(shown()).toMatchObject({ repo: 'auth-repo', worktree: 'auth', switching: false, selected: 1, chip: 'auth' }));
      watch.disconnect();
      // The chip names what the pane shows: web until auth shows.
      expect(before.chip).toBe('web');
      expect(draws.filter((one) => (one.chip === 'auth') !== (one.repo === 'auth-repo'))).toEqual([]);
      // No draw between showed an empty or loading pane: each showed web, or auth.
      expect(draws.filter((one) => one.repo !== before.repo && one.repo !== 'auth-repo')).toEqual([]);
      expect(draws.filter((one) => one.note === 'Reading the changes…')).toEqual([]);
      expect(fixture.root.querySelector('.diff-view')).not.toBeNull();
    });

    it("says why the chosen worktree's list could not be read, as a read of it does", async () => {
      await start();

      const release = held();

      fixture.changesAnswers.push({ error: 'git did not answer.' });
      act(() => repoRows()[1]!.querySelector<HTMLElement>('.tree-row')!.click());
      await rendered();
      release();
      await vi.waitFor(() => expect(shown()).toMatchObject({ note: 'git did not answer.', switching: false, selected: 1 }));
    });

    it('reads the chosen worktree, not the one still shown, when a turn ends while it is read', async () => {
      await start();

      const release = held();

      act(() => repoRows()[1]!.querySelector<HTMLElement>('.tree-row')!.click());
      await rendered();
      // The server holds the pick, as its scope says.
      FakeSource.last!.emit('scope', { scope: { ...listed, pick: '/wt/auth' } });
      await rendered();

      const from = fixture.addresses.length;

      FakeSource.last!.emit('session', { session: { ...session, state: 'running' } });
      await rendered();
      FakeSource.last!.emit('session', { session: { ...session, state: 'idle' } });
      await rendered();
      await fixture.flush();
      release();
      await vi.waitFor(() => expect(shown()).toMatchObject({ switching: false, selected: 1 }));
      await fixture.flush();

      const after = fixture.addresses.slice(from).filter((one) => one.url.startsWith('/v1/conversation/changes?') || one.url.startsWith('/v1/conversation/stack?')).map((one) => wtOf(one.url));

      expect(after.length).toBeGreaterThan(0);
      expect(after.every((wt) => wt === '/wt/auth')).toBe(true);
    });

    it('goes back to the worktree shown, dropping the reads of the one chosen meanwhile', async () => {
      await start();

      const before = shown();
      const release = held();

      fixture.stackAnswers.push({ ...STACK, repo: 'auth-repo', root: '/wt/auth' });
      act(() => repoRows()[1]!.querySelector<HTMLElement>('.tree-row')!.click());
      await rendered();
      act(() => repoRows()[0]!.querySelector<HTMLElement>('.tree-row')!.click());
      await rendered();
      release();

      for (let turn = 0; turn < 4; turn++) {
        await fixture.flush();
      }

      expect(shown()).toEqual(before);
    });
  });

  it('reads a newly reported worktree once', async () => {
    const { source } = await start();
    const listReads = (wt: string) => reads('/v1/conversation/changes?').filter((url) => wtOf(url) === wt && !url.includes('from=HEAD')).length;

    const from = fixture.addresses.length;

    fixture.worktreeAnswers.push(answer([row('/wt/new'), ...ROWS]));
    source.emit('scope', { scope: { ...listed, worktrees: ['/wt/new', ...listed.worktrees] } });
    await rendered();
    await vi.waitFor(() => expect(listReads('/wt/new')).toBe(1));

    for (let turn = 0; turn < 5; turn++) {
      await fixture.flush();
    }

    expect(listReads('/wt/new')).toBe(1);
    // Neither the new worktree nor the one before is read again.
    expect(fixture.addresses.slice(from).filter((one) => one.url.startsWith('/v1/conversation/stack?')).map((one) => wtOf(one.url))).toEqual(['/wt/new']);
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

  it("puts the chip in the Changes bar, which shows and hides the flyout at REPOSITORIES, with the dot for another worktree's changes", async () => {
    fixture.worktreeAnswers.push(answer([row('/wt/web'), row('/wt/auth', { fresh: true }), row('/wt', { session: true })]));
    const { source } = await fixture.start(390);

    source.emit('scope', { scope: listed });
    await rendered();
    await fixture.openTab();

    const chip = fixture.root.querySelector<HTMLElement>('.changes-bar .worktree-chip')!;

    expect(chip.querySelector('.worktree-chip-name')!.textContent).toBe('web');
    expect(chip.querySelector('.worktree-dot')).not.toBeNull();
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    expect(fixture.root.querySelectorAll('.changes-bar [data-action="tree-flyout"]')).toHaveLength(1);

    // The flyout opens at its top, REPOSITORIES, wherever it was scrolled to before.
    const scroller = fixture.tree().querySelector<HTMLElement>('.tree-scroll')!;
    let scrolledTo: number | null = null;

    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => scrolledTo ?? 120, set: (top: number) => void (scrolledTo = top) });
    act(() => chip.click());
    await rendered();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    expect(scroller.firstElementChild!.matches('[data-section="repos"]')).toBe(true);
    expect(scrolledTo).toBe(0);
    // REPOSITORIES and the chip name the worktree, so a phone's tree drops its head (changes.css).
    expect(fixture.tree().querySelector('.tree-head')!.classList.contains('with-repositories')).toBe(true);

    // Choosing a worktree keeps the flyout open, scrolled to the rows under REPOSITORIES, the first of them focused.
    const start = scroller.querySelector<HTMLElement>(':scope > .repos-section')!.nextElementSibling as HTMLElement;

    // The rows start 160 px down the scrolled tree.
    start.getBoundingClientRect = () => new DOMRect(0, 260 - (scrolledTo ?? 0), 300, 24);
    scroller.getBoundingClientRect = () => new DOMRect(0, 100, 300, 500);
    act(() => fixture.tree().querySelector<HTMLElement>('.worktree-row .tree-row[data-path="/wt/auth"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
    expect(scrolledTo).toBe(160);
    expect(document.activeElement).toBe(fixture.tree().querySelector('.repos-section ~ .tree-section-head .tree-row'));
    expect(document.activeElement!.textContent).toContain('CHANGES');

    // A second click hides it.
    act(() => chip.click());
    await rendered();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(false);
    expect(chip.getAttribute('aria-pressed')).toBe('false');
  });

  it('has no chip in the bar while the tree is pinned, keeps the focus in the view as Ctrl+B unpins and pins it, and starts the Files tree with REPOSITORIES, whose rows choose a worktree', async () => {
    const { source } = await start();
    const view = () => fixture.root.querySelector<HTMLElement>('.diff-view')!;
    const chip = () => fixture.root.querySelector<HTMLElement>('.changes-bar .worktree-chip')!;

    expect(view().classList.contains('tree-pinned')).toBe(true);
    expect(chip()).toBeNull();

    const ctrlB = async () => {
      act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true })));
      await rendered();
    };

    // Unpinned from the tree, the chip takes the focus; pinned again, the chip goes and the view takes it.
    view().querySelector<HTMLElement>('[data-tree-search]')!.focus();
    await ctrlB();
    expect(view().classList.contains('tree-pinned')).toBe(false);
    expect(chip().dataset['tip']).toBe('/wt/web\nweb\nShow or hide the tree (Ctrl+B pins it)');
    expect(document.activeElement).toBe(chip());
    await ctrlB();
    expect(view().classList.contains('tree-pinned')).toBe(true);
    expect(chip()).toBeNull();
    expect(document.activeElement).toBe(view());

    act(() => view().querySelector<HTMLElement>('[data-action="tree-pin"]')!.click());
    await rendered();
    expect(localStorage.getItem('volant.changesTreePinned')).toBe('0');
    expect(view().classList.contains('tree-pinned')).toBe(false);
    expect(view().classList.contains('tree-open')).toBe(false);
    expect(chip().getAttribute('aria-pressed')).toBe('false');

    await fixture.openFilesTab();

    const files = () => fixture.root.querySelector<HTMLElement>('.diff-view.files-view')!;
    const filesChip = () => files().querySelector<HTMLElement>('.changes-bar .worktree-chip')!;

    // Files opens its tree with no file shown; its chip names the worktree and has the dot, with no menu of its own.
    expect(files().classList.contains('tree-open')).toBe(true);
    expect(filesChip().querySelector('.worktree-chip-name')!.textContent).toBe('web');
    expect(filesChip().hasAttribute('aria-expanded')).toBe(false);
    expect(files().querySelector('.changes-tree .tree-scroll')!.firstElementChild!.matches('[data-section="repos"]')).toBe(true);

    const rows = [...files().querySelectorAll<HTMLElement>('.changes-tree .worktree-row')];

    expect(rows.map((one) => one.querySelector('.worktree-name')!.textContent)).toEqual(['web', 'auth', 'wt']);
    act(() => rows[1]!.querySelector<HTMLElement>('.tree-row')!.click());
    await rendered();
    await vi.waitFor(() => expect(posted('/v1/conversation/worktree-pick')).toHaveLength(1));
    // Choosing one keeps the flyout open, its FILES focused, so a file can be chosen next; choosing a file closes it.
    expect(files().classList.contains('tree-open')).toBe(true);
    expect(document.activeElement).toBe(files().querySelector('.repos-section ~ .tree-section-head .tree-row'));
    expect(document.activeElement!.textContent).toContain('FILES');
    void source;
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
