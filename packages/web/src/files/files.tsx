// The Files tab: the worktree's files as an explorer, modeled on VS Code's, with its text search,
// beside the file chosen, shown as it is on disk and read again while it shows, so a file the session changes shows its new version. It owns
// the `files` slice; the tab's component draws it and its controls run the commands below.
import { EmptyPane } from '../shell/emptyState.js';
import type { VNode } from 'preact';
import { useReducer } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { RepositoryTree, ExplorerHandlersContext } from './repositoryTree.js';
import { DiffButton, OpenTabButton, RepositoryFileHead } from './repositoryFileView.js';
import { RepositoryPane } from './repositoryPane.js';
import type { PanePorts } from './repositoryPane.js';
import { newTabView, tabCommands } from './repositoryTab.js';
import type { TabDeps, TabView } from './repositoryTab.js';
import { diskDiff } from './repository.js';
import { ignoredSet, isIgnored, onDisk, openOf, UNCOMMITTED } from './repositoryModel.js';
import type { ChangeRange } from './repositoryModel.js';
import { usePanePlace } from '../shell/panes.js';
import { useSlice } from '../shell/store.js';
import type { Store } from '../shell/store.js';
import { FIT_REST } from '../tabs/tabs.js';
import type { StripKind, TabKind } from '../tabs/tabs.js';
import { closableTab } from '../tabs/strip.js';
import { routeWith, whole } from '../shell/route.js';
import { ownerOfKey } from './repoTarget.js';

interface FilesView extends TabView {
  /** The folder the tree scrolls to and focuses once its row draws (`exploreFolder`). */
  readonly reveal: string | null;
}

export interface FilesDeps extends TabDeps {
  /** Shows the Files tab, in the side column on a wide screen and in the conversation's strip on a narrower one. */
  show(): void;
  /** Whether the Files tab is in view, on a page the operator can see; its file is read again only then. */
  inView(): boolean;
  /** Shows a file's diff in the Changes tab, in a range. */
  openDiff(path: string, range: ChangeRange): void;
  /** Opens a worktree file in its own file tab, at its line. */
  openTab?(path: string, line: number | null): void;
  /** Reads the list and the trees again, past the stack's caches, as Refresh does. */
  refresh(): void;
}

const trimSlash = (path: string): string => path.replaceAll('\\', '/').replace(/\/$/, '');

/** The worktree root of the worktree the tabs read: the stack's root while it is that worktree's or holds it, else the worktree's folder. */
function currentRoot(stack: { readonly root: string } | null, wt: string | null): string {
  const cwd = trimSlash(wt ?? '');
  const root = trimSlash(stack?.root ?? '');

  if (root !== '' && (cwd === '' || cwd.toLowerCase() === root.toLowerCase() || cwd.toLowerCase().startsWith(`${root.toLowerCase()}/`))) {
    return root;
  }

  return cwd;
}

/** Adds the Files tab's slice to the store and gives its selectors and commands. */
export function filesSlice(store: Store, deps: FilesDeps) {
  const slice = store.own<'files', FilesView>('files', { ...newTabView(), reveal: null });
  const update = (change: Partial<FilesView>): void => slice.set({ ...slice.get(), ...change });
  const commands = tabCommands(slice.get, update, deps);

  /**
   * Shows the Files tab: its first showing in a conversation reads the tree, which the Changes tab shares. The file it showed stays; with no
   * file, the tree opens as a flyout where it is not pinned, so a file can be chosen straight away.
   */
  const openFiles = (): void => {
    if (!slice.get().open || deps.repository.get().reads.tree === null) {
      void deps.repository.readTree();
    }

    update(slice.get().file === null ? { open: true, flyout: true } : { open: true });
    deps.show();
  };

  /**
   * Shows a file of the worktree as it is on disk, at a line, from its tree, a search result, a Markdown link, or a diff's line or File; Diff
   * offers its diff while it is a changed file, of the list the diffs show or else of the uncommitted changes.
   */
  const openDiskFile = (path: string, line: number | null): void => {
    // At a line, as from a search result, a Markdown file shows its source there; otherwise its preview.
    commands.openFile(openOf({ path, rowPath: null, side: 'disk', range: UNCOMMITTED, line, source: line !== null }));
    // The flyout closes, and is cleared under a pinned tree too, so the tree does not open over the file once the tree unpins.
    update({ flyout: false });
    openFiles();
  };

  /** Reads the next ignored folder on the way to `dir` the tree has not read; whether one is read or being read, so the reveal waits for it. */
  const readOnTheWay = (dir: string): boolean => {
    const parts = dir.split('/');
    const reads = deps.repository.get().reads;
    const ignored = ignoredSet(reads);

    for (let at = 1; at <= parts.length; at++) {
      const folder = parts.slice(0, at).join('/');
      const read = reads.ignored.get(folder);

      if (read === 'loading') {
        return true;
      }

      if (read === undefined && isIgnored(ignored, folder)) {
        void deps.repository.readIgnored(folder);
        return true;
      }
    }

    return false;
  };

  return {
    ...commands,
    get: slice.get,
    subscribe: slice.subscribe,
    openFiles,
    openDiskFile,

    /** The conversation changed: the tree's choices, the flyout, the file shown and the selection go. */
    reset(): void {
      slice.set({ ...newTabView(), reveal: null });
    },

    /** The folder whose row the view brings into view once it draws, while the tree is read; null for none. */
    revealing: (): string | null => (deps.repository.get().reads.tree === null ? null : slice.get().reveal),

    /**
     * The view drew with the folder's row (`found`) or without it: the reveal ends, unless the row waits for an ignored folder on the way, which
     * is read too, so the folder opens with its entries. True when it ended, so the view brings the row into view.
     */
    revealed(found: boolean): boolean {
      const reveal = slice.get().reveal;

      if (reveal === null || (readOnTheWay(reveal) && !found)) {
        return false;
      }

      update({ reveal: null });
      return true;
    },

    /**
     * Opens the explorer at a folder of the worktree (`dir`, worktree-relative), as a link to that folder does: every file as folders, the folder
     * and those above it open, the tree shown, pinned or as a flyout, and the folder's row scrolled to and focused once it draws.
     */
    exploreFolder(dir: string): void {
      const parts = dir.split('/').filter((part) => part !== '' && part !== '.');
      const tree = slice.get().tree;
      const closed = new Set(tree.closed);
      const open = new Set(tree.open);

      closed.delete('files');

      for (let at = 1; at <= parts.length; at++) {
        open.add(`dir:${parts.slice(0, at).join('/')}`);
      }

      update({ tree: { ...tree, open, closed }, reveal: parts.join('/'), flyout: true });
      openFiles();
    },

    /**
     * Reads the file again while the tab shows it and is in view, so a file the session changes shows its new version: after a turn ends, on a
     * reconnect and when the page shows, and on every `poll`, which leaves a read on its way to answer rather than asking for a newer one, so a
     * slow server still answers.
     */
    refreshFile(poll = false): void {
      const open = slice.get().file;

      if (open !== null && onDisk(open) && open.entry.state !== 'loading' && deps.inView()) {
        void commands.readFile(open, true, !poll);
      }
    },

    /** A folder opened in the tree that git ignores is read. */
    rowToggled(key: string, open: boolean): void {
      const dir = key.startsWith('dir:') ? key.slice('dir:'.length) : null;
      const reads = deps.repository.get().reads;

      if (open && dir !== null && !reads.ignored.has(dir) && isIgnored(ignoredSet(reads), dir)) {
        void deps.repository.readIgnored(dir);
      }
    },

    /** Whether an ignored folder is open in the tree, so a read of the tree reads it again. */
    folderOpen: (dir: string): boolean => slice.get().tree.open.has(`dir:${dir}`),

    /** Shows the changed file shown in the Changes tab, at its diff; the file stays in the Files tab for the way back. */
    openDiff(): void {
      const path = slice.get().file?.path ?? '';
      const range = diskDiff(deps.repository.get(), path);

      if (range !== null) {
        deps.openDiff(path, range);
      }
    },

    /** Opens the file shown in its own file tab, at its line, and switches to it. */
    openInTab(): void {
      const file = slice.get().file;

      if (file === null) {
        return;
      }

      const root = currentRoot(deps.repository.get().reads.stack, deps.repository.get().wt);

      deps.openTab?.(root === '' ? file.path : `${root}/${file.path}`, file.line);
    },

    refresh: deps.refresh,
    /** Whether a file opens in a tab of its own: in a work item, not in the browser. */
    opensTabs: deps.openTab !== undefined,
  };
}

export type FilesTab = ReturnType<typeof filesSlice>;

/** The Files tab's view in its pane: the explorer and its search, the bar with the file shown, and the file. */
export function FilesPane({ files, ports }: { files: FilesTab; ports: PanePorts }): VNode {
  const { host } = usePanePlace();
  const view = useSlice(files);
  const repository = useSlice(files.repository);
  // The Wrap choice this device keeps, which no slice holds: a change draws the pane again.
  const [, redraw] = useReducer((count: number) => count + 1, 0);

  /** A folder asked for is revealed once its row draws: scrolled to and focused. */
  const reveal = (drawn: HTMLElement | null): void => {
    const dir = files.revealing();

    if (drawn === null || dir === null) {
      return;
    }

    const row = [...drawn.querySelectorAll<HTMLElement>('.changes-tree .tree-row')].find((one) => one.dataset['key'] === `dir:${dir}`) ?? null;

    if (files.revealed(row !== null)) {
      row?.scrollIntoView?.({ block: 'center' });
      row?.focus({ preventScroll: true });
    }
  };

  return (
    <RepositoryPane
      pane={host}
      mode="files"
      view={view}
      commands={files}
      ports={ports}
      bar={(shown, chip) => [
        chip,
        view.file === null ? null : (
          <RepositoryFileHead
            file={view.file}
            list={repository.list}
            rootPath={repository.reads.stack?.root ?? ''}
            quoteSelected={view.selection?.in === 'file'}
            extra={
              <>
                {diskDiff(repository, view.file.path) === null ? null : <DiffButton onDiff={files.openDiff} />}
                {files.opensTabs ? <OpenTabButton onOpen={files.openInTab} /> : null}
              </>
            }
            menu={[
              ...(diskDiff(repository, view.file.path) === null ? [] : [{ action: 'file-diff', icon: 'diff', label: t('changes.showDiff.label'), phone: true, run: files.openDiff }]),
              ...(files.opensTabs ? [{ action: 'file-open-tab', icon: 'go-to-file', label: t('conversation.pictures.openTab.label'), run: files.openInTab }] : []),
            ]}
            wrapped={shown.wrap}
            place={ports.place()}
            handlers={{ quote: files.quoteFile, source: files.toggleSource, wrap: () => {
                  files.wrap(shown);
                  redraw(undefined);
                },
              }}
          />
        ),
      ]}
      tree={(pinned, canPin) => (
        <ExplorerHandlersContext.Provider
          value={{
            refresh: files.refresh,
            // Choosing a file closes the flyout (openDiskFile).
            disk: files.openDiskFile,
          }}
        >
          <RepositoryTree state={{ ...repository.reads, ...view.tree }} pinned={pinned} canPin={canPin} mode="files" loading={repository.loading || repository.switching !== null} selectedFile={view.file === null ? null : { path: view.file.path, line: view.file.line }} changes={() => null} />
        </ExplorerHandlersContext.Provider>
      )}
      rowToggled={files.rowToggled}
      drawn={reveal}
      host={() => (
        <div class="diff-host">
          <EmptyPane>
            <p class="empty">{t('files.noneOpen.empty')}</p>
          </EmptyPane>
        </div>
      )}
    />
  );
}

/** Files, beside Changes. */
export const filesStrip: StripKind = {
  tabs: (context) => [closableTab('files', t('files.tab.label'), 'files', context, FIT_REST)],
};

/**
 * The Files kind, whose tab shows only while there is a worktree to read: the worktree file shown and its line in the address (`p`, `l`);
 * `follow` runs before it opens or answers whether it shows, so both are of the work item the page shows. Its pane is drawn anew for each
 * conversation.
 */
export function filesKind(files: FilesTab, follow: () => void, ports: PanePorts): TabKind {
  const hasWorktree = (): boolean => files.repository.get().wt !== null;

  return {
    tabs: (context) => (hasWorktree() ? filesStrip.tabs(context) : []),
    id: 'files',
    shows: () => {
      follow();
      return hasWorktree() && files.get().open;
    },
    pane: { Pane: () => <FilesPane key={ownerOfKey(files.repository.get().for) ?? ''} files={files} ports={ports} />, classes: () => ['diff-pane'] },
    // Opened through its slice's command, which reads its tree the first time.
    select: () => files.openFiles(),
    showLast: () => files.openFiles(),
    open: (route) => {
      if (route.t !== 'files') return false;

      const path = route.with?.['p'];

      follow();

      if (path !== undefined) {
        files.openDiskFile(path, whole(route.with?.['l']));
      } else {
        files.openFiles();
      }

      return true;
    },
    // The worktree file shown, at its line.
    route: () => {
      const file = files.get().file;

      return { t: 'files', with: file === null ? {} : routeWith({ p: file.path, l: file.line }) };
    },
  };
}
