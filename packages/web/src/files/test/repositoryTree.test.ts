import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { patchLines } from '../../changes/changes.js';
import { quoteText } from '../fileView.js';
import { treePinned, folderEntries, ignoredSet, isIgnored, newTree } from '../repositoryModel.js';
import type { ChangesList, StackData, StackLink } from '@volant/shared/routes/changeRoutes';
import { linkInfo } from '../../changes/changesTree.js';
import type { DiffModule } from '../../diff/types.js';
import { startPage } from '../../main.js';
import { reply, serverAnswer } from '../../test/pageFixtures.js';
import { fullTime } from '../../shell/formatTime.js';
import { setUseCommitterDate, usesCommitterDate } from '../../changes/commitDate.js';
import { rendered } from '../../test/rendered.js';

import { FakeSource, sha, BASE, C1, C2, C3, FORK, NOW, COMMITS, LIST, UNCOMMITTED, link, STACK, session, scope, repositoryFixtures } from './repositoryFixtures.js';
describe('the repository tree', () => {
  const fixture = repositoryFixtures();


  it('shows the whole worktree in the Files tab, folders opened one at a time, and opens a file on disk there', async () => {
    await fixture.start();
    await fixture.openTab();
    await fixture.openFilesTab();
    expect(fixture.rows().slice(1, 3)).toEqual([
      ['src', ''],
      ['README.md', ''],
    ]);
    expect(fixture.row('README.md').querySelector('.tree-status')!.textContent).toBe('U');

    fixture.row('src').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('match').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('hnsw.ts').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.gets.at(-1)).toBe('/v1/conversation/file?pageKey=pk&path=src%2Fmatch%2Fhnsw.ts&side=disk&from=HEAD&to=worktree');
    expect(fixture.root.querySelector('.file-overlay')).not.toBeNull();
  });

  it('filters loaded names and subjects as typed, and searches the text with the options chosen', async () => {
    await fixture.start();
    await fixture.openTab();

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    box.value = 'hnsw';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    expect(fixture.rows().map(([label]) => label)).toEqual(['CHANGES', 'INTENTS', 'COMMITS', '202-ui', '201-exact-scan', 'drop HNSW rebuild job', '200-match-table', 'main']);

    // Text search is the Files tab's, with its own box.
    act(() => fixture.tree().querySelector<HTMLElement>('[data-action="tree-options"]')!.click());
    await rendered();
    expect(fixture.tree().querySelector('[data-option="text"]')).toBeNull();
    await fixture.openFilesTab();

    const files = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    expect(files.value).toBe('');
    files.value = 'hnsw';
    files.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => fixture.tree().querySelector<HTMLElement>('[data-action="tree-options"]')!.click());
    await rendered();
    fixture.tree().querySelector<HTMLElement>('[data-option="matchCase"]')!.click();
    await rendered();
    fixture.tree().querySelector<HTMLElement>('[data-option="text"]')!.click();
    await rendered();
    vi.useRealTimers();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/search')).at(-1)).toMatch(/^\/v1\/conversation\/search\?pageKey=pk&gen=\d+&q=hnsw&case=1&word=0&regex=0$/);
    expect(fixture.rows()).toEqual([
      ['pool.ts', 'src/match'],
      ['const pool = exact();', '7'],
    ]);

    fixture.row('const pool = exact();').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/file?')).at(-1)).toBe('/v1/conversation/file?pageKey=pk&path=src%2Fmatch%2Fpool.ts&side=disk&from=HEAD&to=worktree');
  });

  describe("keeps the search options in one menu from a button at the box's right end, open while choosing, until Escape or a press outside", () => {
    const search = () => fixture.tree().querySelector<HTMLElement>('.tree-search')!;
    const button = () => search().querySelector<HTMLButtonElement>('[data-action="tree-options"]')!;
    const menu = () => search().querySelector<HTMLElement>('.tree-options-menu');
    const checked = () => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].map((item) => [item.dataset['option'], item.getAttribute('aria-checked')]);
    const key = async (name: string) => {
      act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
      await rendered();
    };
    /** The Files tab, its search options' menu opened from the button. */
    const opened = async () => {
      await fixture.start();
      await fixture.openFilesTab();
      act(() => button().click());
      await rendered();
      await fixture.flush();
    };
    /** Ticks options in the open menu. */
    const choose = async (...options: string[]) => {
      for (const option of options) {
        act(() => menu()!.querySelector<HTMLElement>(`[data-option="${option}"]`)!.click());
        await rendered();
        await fixture.flush();
      }
    };

    it('holds the field and the one button, last, and shows the options only in its menu, unticked', async () => {
      await fixture.start();
      await fixture.openFilesTab();
      expect([...search().children].map((one) => one.tagName.toLowerCase() + (one.className ? '.' + one.className.split(' ').join('.') : ''))).toEqual(['span.codicon.codicon-search', 'input', 'div.menu-anchor.tree-options']);
      expect(search().querySelector('[data-option]')).toBeNull();
      expect(button().getAttribute('aria-expanded')).toBe('false');
      expect(button().getAttribute('aria-label')).toBe('Search options');
      expect(button().querySelector('.menu-button-count')).toBeNull();

      act(() => button().click());
      await rendered();
      await fixture.flush();
      expect(button().getAttribute('aria-expanded')).toBe('true');
      expect(menu()!.getAttribute('role')).toBe('menu');
      expect([...menu()!.querySelectorAll('.title')].map((one) => one.textContent)).toEqual(['Match case', 'Whole word', 'Regular expression', 'Search the text of every file']);
      expect(checked()).toEqual([
        ['matchCase', 'false'],
        ['word', 'false'],
        ['regex', 'false'],
        ['text', 'false'],
      ]);
    });

    it('keeps the menu open while choosing, ticks each option, and counts them on the button without growing it', async () => {
      await opened();
      await choose('word', 'regex');
      expect(menu()).not.toBeNull();
      expect(checked()).toEqual([
        ['matchCase', 'false'],
        ['word', 'true'],
        ['regex', 'true'],
        ['text', 'false'],
      ]);
      expect(button().classList.contains('active')).toBe(true);
      expect(button().getAttribute('aria-label')).toBe('Search options, 2 on');
      expect(button().querySelector('.menu-button-count')?.textContent).toBe('2');
    });

    it('keeps the menu for a press inside it, and closes it on Escape, giving the focus back to the button, or on a press outside, keeping the options chosen', async () => {
      await opened();
      await choose('word', 'regex');
      act(() => void menu()!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      await rendered();
      await fixture.flush();
      expect(menu()).not.toBeNull();
      menu()!.querySelector<HTMLElement>('[data-option="word"]')!.focus();
      await rendered();
      act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      await rendered();
      await fixture.flush();
      expect(menu()).toBeNull();
      expect(document.activeElement).toBe(button());

      act(() => button().click());
      await rendered();
      await fixture.flush();
      expect(menu()).not.toBeNull();
      act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      await rendered();
      await fixture.flush();
      expect(menu()).toBeNull();
      expect(button().getAttribute('aria-label')).toBe('Search options, 2 on');
    });

    it("moves along the open menu's rows with Up and Down, from its button too", async () => {
      await opened();
      button().focus();
      await rendered();
      await key('ArrowDown');
      expect((document.activeElement as HTMLElement).dataset['option']).toBe('matchCase');
      await key('ArrowDown');
      await key('ArrowDown');
      expect((document.activeElement as HTMLElement).dataset['option']).toBe('regex');
      await key('ArrowUp');
      expect((document.activeElement as HTMLElement).dataset['option']).toBe('word');
    });

    it('closes the menu on Escape in the unpinned tree, as on a phone, leaving the tree open, and the tree on a second Escape', async () => {
      await fixture.start();
      await fixture.openFilesTab();
      document.querySelector<HTMLElement>('[data-action="tree-pin"]')!.click();
      await rendered();
      await fixture.flush();
      document.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
      await rendered();
      await fixture.flush();
      act(() => button().click());
      await rendered();
      await fixture.flush();
      menu()!.querySelector<HTMLElement>('[data-option="text"]')!.focus();
      await rendered();
      await key('Escape');
      await fixture.flush();
      expect(menu()).toBeNull();
      expect(document.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
      expect(document.activeElement).toBe(button());
      await key('Escape');
      await fixture.flush();
      expect(document.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(false);
    });

    it("does not bring back with the tree a menu open when a press on the bar's chip closed it", async () => {
      await fixture.start();
      await fixture.openFilesTab();
      document.querySelector<HTMLElement>('[data-action="tree-pin"]')!.click();
      await rendered();
      await fixture.flush();
      document.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
      await rendered();
      await fixture.flush();
      act(() => button().click());
      await rendered();
      await fixture.flush();
      act(() => {
        const flyout = document.querySelector<HTMLElement>('[data-action="tree-flyout"]')!;

        flyout.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        flyout.click();
      });
      await rendered();
      await fixture.flush();
      // The press on the chip closed the tree once, and did not reopen it.
      expect(document.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(false);
      document.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
      await rendered();
      await fixture.flush();
      expect(document.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
      expect(menu()).toBeNull();
    });
  });

  it('shows the ignored entries the server lists muted, reads an ignored folder only when it opens, and says why one cannot be read', async () => {
    fixture.ignoredTop = ['.wip/', 'out/', 'src/match/pool.log'];
    fixture.folderAnswers.set('.wip', { status: 200, body: { scopeGen: 3, dir: '.wip', paths: [], ignored: ['.wip/artifacts/', '.wip/notes.md'], more: false } });
    fixture.folderAnswers.set('.wip/artifacts', { status: 200, body: { scopeGen: 3, dir: '.wip/artifacts', paths: [], ignored: [], more: false } });
    fixture.folderAnswers.set('out', { status: 404, body: { error: 'out is not an ignored folder that "Explore" shows in this worktree.' } });
    await fixture.start();
    await fixture.openTab();
    await fixture.openFilesTab();

    const folderReads = () => fixture.gets.filter((url) => url.includes('&dir='));
    const muted = () => [...fixture.tree().querySelectorAll<HTMLElement>('.tree-item.ignored')].map((one) => one.querySelector('.tree-label')!.textContent);

    expect(fixture.rows().slice(1, 5).map(([label]) => label)).toEqual(['.wip', 'out', 'src', 'README.md']);
    expect(muted()).toEqual(['.wip', 'out']);
    expect(fixture.row('src').classList.contains('ignored')).toBe(false);
    expect(folderReads()).toEqual([]);

    fixture.row('.wip').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(folderReads()).toEqual(['/v1/conversation/tree?pageKey=pk&dir=.wip']);
    expect(muted()).toEqual(['.wip', 'artifacts', 'notes.md', 'out']);
    expect(fixture.row('notes.md').querySelector('.tree-row')!.getAttribute('data-action')).toBe('tree-disk');

    // Closing and opening again reads nothing more; an empty folder says so.
    fixture.row('.wip').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('.wip').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('artifacts').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(folderReads()).toEqual(['/v1/conversation/tree?pageKey=pk&dir=.wip', '/v1/conversation/tree?pageKey=pk&dir=.wip%2Fartifacts']);
    expect(fixture.tree().textContent).toContain('Empty folder.');

    fixture.row('out').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.tree().querySelector('.tree-note.error')!.textContent).toBe('out is not an ignored folder that "Explore" shows in this worktree.');

    // An ignored file in a listed folder is muted too; the name filter leaves out what git ignores, as VS Code's file search does.
    fixture.row('src').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('match').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    expect(fixture.row('pool.log').classList.contains('ignored')).toBe(true);
    expect(fixture.row('pool.ts').classList.contains('ignored')).toBe(false);

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    box.value = 'pool';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    expect(fixture.rows().slice(1).map(([label]) => label)).toEqual(['pool.ts', 'pool.bench.ts']);
  });

  it("keeps Refresh's read of an open ignored folder when an older read of it answers first", async () => {
    const releases: Array<() => void> = [];
    const gate = () => new Promise<void>((done) => releases.push(done));

    fixture.ignoredTop = ['.wip/'];
    fixture.folderAnswers.set('.wip', { status: 200, body: { scopeGen: 3, dir: '.wip', paths: [], ignored: ['.wip/old.md'], more: false } });
    fixture.folderGates.set('.wip', [gate(), gate()]);
    await fixture.start();
    await fixture.openTab();
    await fixture.openFilesTab();
    fixture.row('.wip').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();

    fixture.folderAnswers.set('.wip', { status: 200, body: { scopeGen: 3, dir: '.wip', paths: [], ignored: ['.wip/new.md'], more: false } });
    fixture.root.querySelector<HTMLElement>('.changes-tree [data-action="changes-refresh"]')!.click();
    await rendered();
    await vi.waitFor(() => expect(fixture.gets.filter((url) => url.includes('&dir=.wip'))).toHaveLength(2));

    // The first read answers first and is dropped; the folder waits for Refresh's.
    releases[0]!();
    await fixture.handled((url) => url.includes('&dir=.wip'));
    expect(fixture.row('old.md')).toBeUndefined();

    releases[1]!();
    await vi.waitFor(() => expect(fixture.row('new.md')).toBeDefined());
    expect(fixture.row('old.md')).toBeUndefined();
  });

  it('still shows the file when the Changes range changes during its disk read', async () => {
    let release: () => void = () => {};

    await fixture.start();
    await fixture.openTab();
    await fixture.openFilesTab();
    fixture.fileGate = new Promise<void>((done) => (release = done));
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.openTab();
    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    release();
    await fixture.handled((url) => url.startsWith('/v1/conversation/file?'));
    await fixture.openFilesTab();
    expect(fixture.root.querySelector('.files-view .file-overlay')).not.toBeNull();
    expect(fixture.root.querySelector('.files-view .file-overlay')!.textContent).not.toContain('Reading the file');
  });

  it('fills the Files tree when a text search answers after the Changes tab shows', async () => {
    await fixture.start();
    await fixture.openFilesTab();
    act(() => fixture.tree().querySelector<HTMLElement>('[data-action="tree-options"]')!.click());
    await rendered();
    fixture.tree().querySelector<HTMLElement>('[data-option="text"]')!.click();
    await rendered();
    await fixture.flush();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    box.value = 'pool';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    fixture.root.querySelector<HTMLElement>('.changes-tab')!.click();
    await rendered();
    vi.advanceTimersByTime(300);
    vi.useRealTimers();
    await fixture.handled((url) => url.startsWith('/v1/conversation/search'));
    // The Changes tree took none of it.
    expect(fixture.rows().map(([label]) => label)).not.toContain('const pool = exact();');
    await fixture.openFilesTab();
    expect(fixture.rows().map(([label]) => label)).toContain('const pool = exact();');
  });

  it('opens Changes and Files from each other in a window of their own in a tab window, which has no strip to come back by', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const asked = () => new URLSearchParams(new URL(String(opened.mock.calls.at(-1)![0])).hash.slice(1));

    onTestFinished(() => (opened.mockRestore(), history.replaceState(null, '', '/#')));
    history.replaceState(null, '', '/#w=1');
    await fixture.start();
    await fixture.openTab();
    history.replaceState(null, '', `/page/?tab-window${location.hash}`);
    fixture.viewer!.onLine!('README.md', 'new', 3);
    await rendered();
    expect([asked().get('t'), asked().get('p'), asked().get('l')]).toEqual(['files', 'README.md', '3']);
    expect(fixture.root.querySelector('[data-id="changes"]')!.classList.contains('selected')).toBe(true);
    history.replaceState(null, '', `/${location.hash}`);
    await fixture.openFilesTab();
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    history.replaceState(null, '', `/page/?tab-window${location.hash}`);
    fixture.root.querySelector<HTMLElement>('.changes-bar [data-action="file-diff"]')!.click();
    await rendered();
    expect([asked().get('t'), asked().get('f'), asked().get('r')]).toEqual(['changes', 'README.md', 'HEAD']);
    expect(fixture.root.querySelector('[data-id="files"]')!.classList.contains('selected')).toBe(true);
  });

  it('shows a file\'s diff in the uncommitted changes when the shown range lacks it', async () => {
    await fixture.start();
    await fixture.openTab();
    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    await fixture.openFilesTab();
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    fixture.root.querySelector<HTMLElement>('.changes-bar [data-action="file-diff"]')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('Uncommitted');
    // A file no list changes offers no Diff.
    await fixture.openFilesTab();
    fixture.row('src').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('match').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('hnsw.ts').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.root.querySelector('.changes-bar [data-action="file-diff"]')).toBeNull();
  });

  it('reads each folder on the way to a linked ignored folder and focuses it', async () => {
    fixture.ignoredTop = ['.wip/'];
    fixture.folderAnswers.set('.wip', { status: 200, body: { scopeGen: 3, dir: '.wip', paths: [], ignored: ['.wip/artifacts/', '.wip/notes.md'], more: false } });
    fixture.folderAnswers.set('.wip/artifacts', { status: 200, body: { scopeGen: 3, dir: '.wip/artifacts', paths: [], ignored: ['.wip/artifacts/plan.md'], more: false } });
    // The Changes tab's tree read is still on its way when the link opens the folder; the Files tab's newer read replaces it.
    fixture.treeGates.push(new Promise<void>(() => {}));
    (await fixture.start()).source.emit('reply', { reply: reply('r1', 1, { opening: 'See [artifacts](.wip/artifacts/).' }) });
    await rendered();
    fixture.root.querySelector<HTMLElement>('#panel a.path-link[data-target=".wip/artifacts/"]')!.click();
    await rendered();
    await vi.waitFor(() => expect((document.activeElement as HTMLElement | null)?.dataset['key']).toBe('dir:.wip/artifacts'));
    expect(fixture.gets.filter((url) => url.includes('&dir='))).toEqual(['/v1/conversation/tree?pageKey=pk&dir=.wip', '/v1/conversation/tree?pageKey=pk&dir=.wip%2Fartifacts']);
    expect(fixture.row('plan.md')).toBeDefined();
  });

  it('opens the tree as a flyout at the folder a link names on a narrow page', async () => {
    (await fixture.start(900)).source.emit('reply', { reply: reply('r1', 1, { opening: 'See [match](src/match/).' }) });
    await rendered();
    fixture.root.querySelector<HTMLElement>('#panel a.path-link[data-target="src/match/"]')!.click();
    await rendered();
    await vi.waitFor(() => expect((document.activeElement as HTMLElement | null)?.dataset['key']).toBe('dir:src/match'));
    expect(document.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
  });

  it('opens the Files tree as a flyout when the tab shows no file, and leaves the pinned tree as it is', async () => {
    await fixture.start(900);
    await fixture.openFilesTab();

    const view = () => fixture.root.querySelector<HTMLElement>('.diff-view.files-view')!;

    expect(view().classList.contains('tree-open')).toBe(true);
    // The bar does not repeat the pane's note.
    expect([...view().querySelector('.changes-bar')!.childNodes].filter((one) => !(one instanceof Element && one.matches('.worktree-chip'))).map((one) => one.textContent).join('')).toBe('');
    expect(view().querySelector('.diff-host')!.textContent).toBe('No file open.');

    // Closed by hand, the flyout leaves the pane's note; the tab shown again with no file opens it again.
    view().querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
    await rendered();
    expect(view().classList.contains('tree-open')).toBe(false);
    expect(view().querySelector('.diff-host')!.textContent).toBe('No file open.');
    await fixture.openTab();
    await fixture.openFilesTab();
    expect(view().classList.contains('tree-open')).toBe(true);

    // Choosing a file closes the flyout; the tab shown again with that file keeps it closed.
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(view().classList.contains('tree-open')).toBe(false);
    await fixture.openTab();
    await fixture.openFilesTab();
    expect(view().classList.contains('tree-open')).toBe(false);
  });

  it("on a phone, names the one worktree in the Files bar's chip, opens the tree with no file, and keeps a file's tools in ⋯", async () => {
    await fixture.start(390);
    await fixture.openFilesTab();

    const view = () => fixture.root.querySelector<HTMLElement>('.diff-view.files-view')!;
    const bar = () => view().querySelector<HTMLElement>('.changes-bar')!;

    expect(document.documentElement.classList.contains('phone')).toBe(true);
    expect(view().classList.contains('tree-open')).toBe(true);
    expect(view().querySelector('.diff-host')!.textContent).toBe('No file open.');
    // The one worktree's chip has no dot, and shows pressed while the tree is open.
    expect(bar().querySelector('.worktree-chip-name')!.textContent).toBe('wt');
    expect(bar().querySelector('.worktree-chip .worktree-dot')).toBeNull();
    expect(bar().querySelector('.worktree-chip')!.getAttribute('aria-pressed')).toBe('true');

    // A tap on the dimmed view beside the flyout closes it, and closed by hand it stays closed.
    view().querySelector<HTMLElement>('.tree-scrim')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await rendered();
    expect(view().classList.contains('tree-open')).toBe(true);
    act(() => view().querySelector<HTMLElement>('.tree-scrim')!.click());
    await rendered();
    expect(view().classList.contains('tree-open')).toBe(false);
    expect(view().querySelector('.tree-scrim')).toBeNull();

    act(() => bar().querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click());
    await rendered();
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(view().classList.contains('tree-open')).toBe(false);

    // The bar's ⋯ holds the file's tools: the changed file's diff, its own tab, its source, its path and its window.
    act(() => bar().querySelector<HTMLElement>('[data-action="file-more"]')!.click());
    await rendered();
    expect([...bar().querySelectorAll<HTMLElement>('.file-more-menu .menu-row')].map((one) => [one.dataset['action'], one.textContent])).toEqual([
      ['file-diff', 'Show diff'],
      ['file-open-tab', 'Open in tab'],
      ['file-source', 'Show the source'],
      ['viewer-copy-path', 'Copy path'],
      ['artifact-window', 'Open in new window'],
    ]);
    act(() => bar().querySelector<HTMLElement>('.file-more-menu [data-action="file-source"]')!.click());
    await rendered();
    expect(bar().querySelector('.file-more-menu')).toBeNull();
    expect(bar().querySelector('.file-tools [data-action="file-source"]')!.getAttribute('aria-pressed')).toBe('true');

    // Its code wraps from there too, and the row says whether it does.
    const wrapRow = () => bar().querySelector<HTMLElement>('.file-more-menu [data-action="changes-wrap"]')!;
    act(() => bar().querySelector<HTMLElement>('[data-action="file-more"]')!.click());
    await rendered();
    const before = wrapRow().getAttribute('aria-checked');

    act(() => wrapRow().click());
    await rendered();
    // Toggling a check row leaves the menu open.
    expect(wrapRow().getAttribute('aria-checked')).toBe(before === 'true' ? 'false' : 'true');
  });

  it('shows the pinned Files tree with no flyout on a wide page', async () => {
    await fixture.start();
    await fixture.openFilesTab();

    const view = fixture.root.querySelector<HTMLElement>('.diff-view.files-view')!;

    expect(view.classList.contains('tree-pinned')).toBe(true);
    expect(view.classList.contains('tree-open')).toBe(false);
    // The pinned tree names the worktree, so the bar has no chip.
    expect(view.querySelector('[data-action="tree-flyout"]')).toBeNull();

    // A file chosen there leaves no flyout to open over it once the page narrows and the tree unpins.
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    window.innerWidth = 900;
    window.dispatchEvent(new Event('resize'));
    await fixture.openTab();
    await fixture.openFilesTab();

    const narrowed = fixture.root.querySelector<HTMLElement>('.diff-view.files-view')!;

    expect(narrowed.classList.contains('tree-pinned')).toBe(false);
    expect(narrowed.classList.contains('tree-open')).toBe(false);
    expect(narrowed.querySelector('.file-overlay')).not.toBeNull();
  });

  it('closes the flyout, not the file shown, on Escape from the chip that opened it', async () => {
    await fixture.start(900);
    await fixture.openFilesTab();
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();

    const view = () => fixture.root.querySelector<HTMLElement>('.diff-view.files-view')!;
    const chip = () => view().querySelector<HTMLElement>('.changes-bar .worktree-chip')!;

    expect(view().classList.contains('tree-open')).toBe(false);
    chip().focus();
    act(() => chip().click());
    await rendered();
    expect(view().classList.contains('tree-open')).toBe(true);
    chip().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await rendered();
    expect(view().classList.contains('tree-open')).toBe(false);
    expect(view().querySelector('.file-overlay')).not.toBeNull();
    expect(document.activeElement).toBe(chip());
  });

  it('focuses the folder a link names though the page draws while a folder on the way is read', async () => {
    let release: () => void = () => {};

    fixture.ignoredTop = ['.wip/'];
    fixture.folderAnswers.set('.wip', { status: 200, body: { scopeGen: 3, dir: '.wip', paths: [], ignored: ['.wip/notes/'], more: false } });
    fixture.folderAnswers.set('.wip/notes', { status: 200, body: { scopeGen: 3, dir: '.wip/notes', paths: [], ignored: ['.wip/notes/a.md'], more: false } });
    fixture.folderGates.set('.wip', [new Promise<void>((done) => (release = done))]);

    const { source } = await fixture.start();

    source.emit('reply', { reply: reply('r1', 1, { opening: 'See [notes](.wip/notes/).' }) });
    await rendered();
    fixture.root.querySelector<HTMLElement>('#panel a.path-link[data-target=".wip/notes/"]')!.click();
    await rendered();
    await vi.waitFor(() => expect(fixture.gets).toContain('/v1/conversation/tree?pageKey=pk&dir=.wip'));
    // The page draws again while .wip is read.
    source.emit('session', { session: { ...session, state: 'running' } });
    await rendered();
    release();
    await vi.waitFor(() => expect((document.activeElement as HTMLElement | null)?.dataset['key']).toBe('dir:.wip/notes'));
  });

  it('says only the first matches show when a text search has more', async () => {
    fixture.searchAnswers.push({ body: { scopeGen: 3, files: [{ path: 'src/match/pool.ts', matches: [{ line: 7, text: 'const pool = exact();' }] }], more: true } });
    await fixture.start();
    await fixture.openFilesTab();
    act(() => fixture.tree().querySelector<HTMLElement>('[data-action="tree-options"]')!.click());
    await rendered();
    fixture.tree().querySelector<HTMLElement>('[data-option="text"]')!.click();
    await rendered();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    box.value = 'pool';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    vi.advanceTimersByTime(1000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(fixture.tree().querySelector('.tree-scroll')!.textContent).toContain('First matches only.'));
  });

  it("runs a text search again in the linked worktree when the session links one, so no result from the session's folder stays", async () => {
    fixture.searchAnswers.push({ body: { scopeGen: 3, files: [{ path: 'notes/case.md', matches: [{ line: 1, text: 'pool notes' }] }], more: false } });
    fixture.searchAnswers.push({ body: { scopeGen: 3, files: [{ path: 'src/match/pool.ts', matches: [{ line: 7, text: 'const pool = exact();' }] }], more: false } });

    const { source } = await fixture.start();

    await fixture.openFilesTab();
    act(() => fixture.tree().querySelector<HTMLElement>('[data-action="tree-options"]')!.click());
    await rendered();
    fixture.tree().querySelector<HTMLElement>('[data-option="text"]')!.click();
    await rendered();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    box.value = 'pool';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    vi.advanceTimersByTime(1000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(fixture.tree().querySelector('.tree-scroll')!.textContent).toContain('case.md'));

    source.emit('scope', { scope: { ...scope(), worktrees: ['/wt-linked', ...scope().worktrees] } });
    await rendered();
    await vi.waitFor(() => expect(fixture.tree().querySelector('.tree-scroll')!.textContent).toContain('pool.ts'));
    expect(fixture.tree().querySelector('.tree-scroll')!.textContent).not.toContain('case.md');
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/search'))).toHaveLength(2);
  });

  it("keeps the Changes tab's bar and diffs when its pane resizes after the Files tab showed a file in it", async () => {
    const observers: Array<{ callback: (entries: Array<{ target: Element }>) => void; targets: Set<Element> }> = [];

    vi.stubGlobal('ResizeObserver', class {
      readonly targets = new Set<Element>();

      constructor(readonly callback: (entries: Array<{ target: Element }>) => void) {
        observers.push(this);
      }

      observe(target: Element): void {
        this.targets.add(target);
      }

      disconnect(): void {}
    });
    await fixture.start();
    await fixture.openTab();
    await fixture.openFilesTab();
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.handled((url) => url.startsWith('/v1/conversation/file?'));
    await fixture.openTab();

    const pane = fixture.root.querySelector<HTMLElement>('.diff-view')!.parentElement!;

    for (const observer of observers.filter((one) => one.targets.has(pane))) {
      observer.callback([{ target: pane }]);
    }

    expect(pane.querySelector('.changes-bar .changes-more')).not.toBeNull();
    expect(pane.querySelector('.file-overlay')).toBeNull();
  });

  it("reads the Files tab's file again only while the Files tab shows", async () => {
    const reads = () => fixture.gets.filter((url) => url.startsWith('/v1/conversation/file?')).length;

    await fixture.start();
    await fixture.openFilesTab();
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.handled((url) => url.startsWith('/v1/conversation/file?'));
    await fixture.openTab();
    document.dispatchEvent(new Event('visibilitychange'));
    await rendered();
    await fixture.flush();
    expect(reads()).toBe(1);
    await fixture.openFilesTab();
    document.dispatchEvent(new Event('visibilitychange'));
    await rendered();
    await vi.waitFor(() => expect(reads()).toBe(2));
  });

  it("opens the Changes tab of the work item the page follows to, as the column's tab, and reads its list once", async () => {
    const { source } = await fixture.start();

    await fixture.openTab();

    const before = fixture.listGets().filter((url) => url === '/v1/conversation/changes?pageKey=pk').length;

    source.emit('scope', { scope: { ...scope(), scopeGen: 4, workItemId: 2, workItem: { ...scope().workItem!, workItemId: 2 } } });
    await rendered();
    await fixture.handled((url) => url === '/v1/conversation/changes?pageKey=pk', before + 1);
    expect(fixture.listGets().filter((url) => url === '/v1/conversation/changes?pageKey=pk')).toHaveLength(before + 1);
    expect(fixture.root.querySelector('.diff-view .changes-bar')).not.toBeNull();
  });

  it("closes the Changes tab's search options with their tab, and leaves the focus where it was when Escape is pressed while the Files tab shows", async () => {
    await fixture.start();
    await fixture.openTab();
    act(() => fixture.tree().querySelector<HTMLElement>('[data-action="tree-options"]')!.click());
    await rendered();
    await fixture.openFilesTab();

    const filesTab = fixture.root.querySelector<HTMLElement>('[data-side="files"], [data-tab="files"]')!;

    filesTab.focus();
    await rendered();
    filesTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await rendered();
    await fixture.flush();
    expect(document.activeElement).toBe(filesTab);
    await fixture.openTab();
    expect(fixture.root.querySelector('.diff-view:not(.files-view) .tree-options-menu')).toBeNull();
    expect(fixture.tree().querySelector('[data-action="tree-options"]')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('highlights the open file in the Files tree, filtered list, and search results, moves it when another opens, and clears when closed', async () => {
    await fixture.start();
    await fixture.openTab();
    await fixture.openFilesTab();

    const selected = () => [...fixture.tree().querySelectorAll<HTMLElement>('.tree-item.selected')].map((one) => one.querySelector('.tree-label')!.textContent);
    const current = () => [...fixture.tree().querySelectorAll<HTMLElement>('.tree-row[aria-current="true"]')].map((one) => one.querySelector('.tree-label')!.textContent);

    // No file is open yet.
    expect(selected()).toEqual([]);
    expect(current()).toEqual([]);

    // Opening a nested file marks only that row selected and aria-current.
    fixture.row('src').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('match').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('hnsw.ts').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(selected()).toEqual(['hnsw.ts']);
    expect(current()).toEqual(['hnsw.ts']);

    // Opening another file moves the highlight.
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(selected()).toEqual(['README.md']);
    expect(current()).toEqual(['README.md']);
    expect(fixture.row('hnsw.ts').classList.contains('selected')).toBe(false);
    expect(fixture.row('hnsw.ts').querySelector('.tree-row')!.getAttribute('aria-current')).toBeNull();

    // Name filter keeps the open file highlighted in the flat list.
    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    box.value = 'README';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    expect(selected()).toEqual(['README.md']);
    expect(current()).toEqual(['README.md']);

    // Text search highlights the opened match line, or the file row when opened without a line.
    box.value = 'pool';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => fixture.tree().querySelector<HTMLElement>('[data-action="tree-options"]')!.click());
    await rendered();
    fixture.tree().querySelector<HTMLElement>('[data-option="text"]')!.click();
    await rendered();
    vi.useRealTimers();
    await fixture.flush();
    await fixture.flush();
    fixture.row('const pool = exact();').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(selected()).toEqual(['const pool = exact();']);
    expect(current()).toEqual(['const pool = exact();']);

    fixture.row('pool.ts').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(selected()).toEqual(['pool.ts']);
    expect(current()).toEqual(['pool.ts']);

    // Closing the file with Escape clears the highlight.
    const view = fixture.root.querySelector<HTMLElement>('.diff-view.files-view')!;

    view.focus();
    view.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await rendered();
    expect(selected()).toEqual([]);
    expect(current()).toEqual([]);
  });

  it("keeps the Changes tab's tree flyout open when the operator presses in the Files tab", async () => {
    await fixture.start(900);
    await fixture.openTab();
    fixture.root.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
    await fixture.openFilesTab();
    fixture.root.querySelector<HTMLElement>('.diff-view.files-view .diff-host')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await rendered();
    await fixture.flush();
    await fixture.openTab();
    expect(fixture.root.querySelector('.diff-view:not(.files-view)')!.classList.contains('tree-open')).toBe(true);
  });
});
