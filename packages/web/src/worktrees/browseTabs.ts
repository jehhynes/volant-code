// The worktree browser's Changes and Files tabs: the same slices and panes a work item's tabs use, in a store of their own, so the work item's
// tabs keep their state, reading through the `browse/…` routes, which keep no Viewed ticks and need no work item.
import { changesSlice } from '../changes/changesSlice.js';
import { changesKind } from '../changes/changesTabs.js';
import { viewedTicks } from '../changes/viewedTicks.js';
import type { RequestDeps } from '../connection/request.js';
import type { DiffModule } from '../diff/types.js';
import { filesKind, filesSlice } from '../files/files.js';
import { repository } from '../files/repository.js';
import { ALL_CHANGES } from '../files/repositoryModel.js';
import type { PanePorts } from '../files/repositoryPane.js';
import { BROWSE_ROUTES } from '../files/repoTarget.js';
import type { Readable, Store } from '../shell/store.js';
import type { TabKind } from '../tabs/tabs.js';
import type { StackData } from '@volant/shared/routes/changeRoutes';
import type { WorktreeRow } from '@volant/shared/routes/worktreeRoutes';
import type { PageKey } from '../connection/environment.js';

export interface BrowseTabsPorts {
  requests: RequestDeps;
  key(): PageKey | null;
  local(): boolean;
  loadDiff(): Promise<DiffModule | null>;
  /** Which of the two tabs shows. */
  showing(): 'changes' | 'files';
  /** Shows one of the two tabs. */
  show(tab: 'changes' | 'files'): void;
  /** Whether the browser shows on a page the operator can see. */
  visible(): boolean;
}

/** The worktree the browser shows as a work item's worktree row: its folder's name, and its branch once its stack is read. */
function browsedRow(wt: string, stack: Pick<StackData, 'branch' | 'head'> | null): WorktreeRow {
  const name = wt.replaceAll('\\', '/').replace(/\/$/, '');

  return { path: wt, name: name.slice(name.lastIndexOf('/') + 1), repo: null, branch: stack?.branch ?? null, head: stack?.head ?? null, upstream: null, ahead: null, behind: null, changed: null, fresh: false, session: false, stamp: null };
}

/** The browser's two tabs over a worktree, their slices in `store`, the browser's own, and following the worktree chosen. */
export function browseTabs(store: Store, ports: BrowseTabsPorts) {
  const { requests, key } = ports;
  let module: Promise<DiffModule | null> | null = null;
  const loadDiff = (): Promise<DiffModule | null> => {
    module ??= ports.loadDiff();
    return module.then((loaded) => {
      if (loaded === null) {
        module = null;
      }

      return loaded;
    });
  };
  const repo = repository(store, {
    requests,
    routes: BROWSE_ROUTES,
    key,
    listRead: () => changes.listRead(),
    stale: () => changes.setRange(ALL_CHANGES),
    folderOpen: (dir) => files.folderOpen(dir),
    wants: () => ({ list: changes.get().open, tree: changes.get().open || files.get().open }),
    // Another worktree, likely of another repository, shows once read: the tabs drop their choices and the file the Files tab showed.
    switched: () => {
      changes.worktreeMoved(true);
      files.closeFile();
      files.folderMoved();
    },
  });
  const tab = { repository: repo, requests, key };
  const changes = changesSlice(store, {
    ...tab,
    local: ports.local,
    show: () => ports.show('changes'),
    openDiskFile: (path, line) => {
      ports.show('files');
      files.openDiskFile(path, line);
    },
    // The browser keeps the view's base in the page alone, until another worktree shows.
    setBase: (base) => {
      repo.rebased(base);

      if (changes.get().open) {
        void changes.refresh();
      } else if (files.get().open) {
        void repo.readTree();
      }
    },
  });
  // No ticks: the browser's rows carry none, and its routes take none.
  const ticks = viewedTicks({
    repository: repo,
    changes,
    scope: () => ({ pageKey: null, scopeGen: -1 }),
    markViewed: async () => ({ failed: { status: 409, body: { error: 'Tick files viewed in the work item.' } } }),
    workItemId: () => null,
    tickKey: () => null,
  });
  const files = filesSlice(store, {
    ...tab,
    show: () => ports.show('files'),
    inView: () => ports.visible() && ports.showing() === 'files',
    openDiff: (path, range) => {
      changes.setRange(range);
      changes.openChanges(path);
      ports.show('changes');
    },
    refresh: () => {
      void changes.refresh(true);
      files.refreshFile(false);
    },
  });
  const panePorts: PanePorts = {
    key,
    loadDiff,
    place: () => ({ key: key(), wt: repo.get().wt ?? '', route: BROWSE_ROUTES.fileRaw, base: repo.get().base }),
    // The worktree shown, its only row, so the bars name it as a work item's do its one worktree.
    worktrees: () => {
      const { wt, reads } = repo.get();

      return wt === null ? null : { rows: [browsedRow(wt, reads.stack)], selected: wt, choose: () => undefined };
    },
  };
  const changesTab: TabKind = changesKind(changes, ticks, () => undefined, () => changes.openChanges(null), panePorts);
  const filesTab: TabKind = filesKind(files, () => undefined, panePorts);

  let draws = 0;
  /** A change of any of the tabs' slices, which draws the browser's view again: the page's tree draws on the page's store alone. */
  const changed: Readable<number> = {
    get: () => draws,
    subscribe: (listener) => {
      const stops = [repo.subscribe, changes.subscribe, files.subscribe].map((subscribe) => subscribe(() => listener(++draws, draws - 1)));

      return () => stops.forEach((stop) => stop());
    },
  };

  return {
    changed,
    changesTab,
    filesTab,
    repository: repo,

    /**
     * Shows `wt`, or nothing. From nothing, the tabs start anew and open the tab shown; from another worktree, they keep showing it until `wt`
     * has been read (`switched`).
     */
    follow(wt: string | null): void {
      const moved = repo.follow(wt === null ? null : { kind: 'browse', wt });

      if (moved !== 'owner') {
        return;
      }

      changes.reset();
      files.reset();

      if (wt !== null) {
        if (ports.showing() === 'files') {
          files.openFiles();
        } else {
          changes.openChanges(null);
        }
      }
    },

    /** Shows one tab, reading it the first time. */
    open(tab: 'changes' | 'files'): void {
      if (tab === 'files') {
        files.openFiles();
      } else if (!changes.get().open) {
        changes.openChanges(null);
      }
    },

    refresh(): void {
      void changes.refresh(true);
      files.refreshFile(false);
    },

    /** A poll's turn: the file the Files tab shows is read again while it shows. */
    pollFile(): void {
      if (ports.visible() && ports.showing() === 'files') {
        files.refreshFile(true);
      }
    },
  };
}

export type BrowseTabs = ReturnType<typeof browseTabs>;
