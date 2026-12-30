// The worktree browser: every worktree of the repositories in Settings, grouped by repository, each with the work item that used it last and
// its uncommitted files, and the chosen one's Changes and Files, read-only. On a wide page the list takes the work items list's column and the
// worktree the conversation's place, the list in the drawer while the work items list is unpinned; on a phone the list is a view of its own, and
// a worktree drills into its own view. Only this module writes its slice.
import { EmptyPane } from '../shell/emptyState.js';
import type { ComponentChild, VNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { call, read as readRoute } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import type { DiffModule } from '../diff/types.js';
import { errorOf } from '../files/repositoryModel.js';
import { aheadBehind } from '../files/worktreeRow.js';
import { GroupHead } from '../list/groupHead.js';
import { DelayedRead } from '../shell/readDelay.js';
import { device } from '../shell/deviceStorage.js';
import { MenuButton, MenuRow } from '../shell/menu.js';
import { useSlice } from '../shell/store.js';
import { WorkItemIcon } from '../shell/workItemIcon.js';
import type { Store } from '../shell/store.js';
import type { Toast } from '../shell/toast.js';
import { showWorking } from '../shell/working.js';
import { BROWSE_OPEN_CODE, BROWSE_REPOSITORIES, BROWSE_STATUS, STATUS_BATCH } from '@volant/shared/routes/worktreeRoutes';
import type { BrowsedRepository, BrowsedWorktree, BrowseStatusRow } from '@volant/shared/routes/worktreeRoutes';
import { browseTabs } from './browseTabs.js';
import type { PageKey } from '../connection/environment.js';

export interface WorktreeBrowserView {
  readonly open: boolean;
  /** The environment the listing and the worktree shown belong to, by the ID a route names it by; null for the page's own. */
  readonly environment: string | null;
  readonly repos: readonly BrowsedRepository[] | null;
  readonly errors: readonly { readonly root: string; readonly error: string }[];
  readonly loading: boolean;
  readonly error: string | null;
  /** The list's filter, by folder, branch or work item. */
  readonly filter: string;
  /** The worktree shown; null shows the list alone on a phone. */
  readonly selected: string | null;
  readonly tab: 'changes' | 'files';
  /** Each worktree's uncommitted files as last read; null when git did not answer in time. */
  readonly counts: ReadonlyMap<string, number | null>;
  /** Each worktree's upstream with its ahead and behind counts as last read (`browse/status`). */
  readonly upstreams: ReadonlyMap<string, Pick<BrowseStatusRow, 'upstream' | 'ahead' | 'behind'>>;
  /** The repositories whose groups are collapsed, by root; kept on this device. */
  readonly collapsed: ReadonlySet<string>;
}

export interface WorktreeBrowserPorts {
  requests: RequestDeps;
  /** The environment the browser reads, by its route ID (null for the page's own); its requests go there. */
  environment(): string | null;
  /** Shows the environment of route ID `id` (null for the page's own) in the browser; false when the page does not reach it. */
  choose(id: string | null): boolean;
  key(): PageKey | null;
  /** Whether this is this computer's page, which can open VS Code. */
  local(): boolean;
  post: Post<Answer>;
  loadDiff(): Promise<DiffModule | null>;
  signal: AbortSignal;
  /** Opens a work item of the environment of route ID `environment` with its Changes tab on `path`, picked, when it is one of its worktrees. */
  goTo(workItemId: number, path: string, environment: string | null): void;
  /** The browser opened: Server and Settings close. */
  opened(): void;
  /** A worktree was chosen from the list: a drawer showing the list closes. */
  chose(): void;
  /** Shows in the toast that an action runs. */
  working: Toast['working'];
  /** Opens Settings › Repositories, which this computer's page offers for its own environment. */
  addRepository(): void;
  /** How often the Files tab's file on disk is read again while it shows. */
  pollMs: number;
  /** The switcher of the environment the browser shows (dialogEnvironment.tsx), drawn in its head. */
  switcher?: () => ComponentChild;
}

/** Where the page keeps the operator's open or closed choice per repository group: `{<root>: open}`. */
export const WORKTREE_GROUPS_KEY = 'volant.worktreeGroups';

/** A repository group's icon. */
const REPO_ICON = { name: 'repo' } as const; // not UI text: an icon

/** The choices kept under `WORKTREE_GROUPS_KEY`; a kept value that does not read is ignored. */
const keptGroups = (): Record<string, unknown> => {
  const read = device.readJson(WORKTREE_GROUPS_KEY);

  return read !== null && typeof read === 'object' && !Array.isArray(read) ? (read as Record<string, unknown>) : {};
};

const closed = (collapsed: ReadonlySet<string>): WorktreeBrowserView => ({ open: false, environment: null, repos: null, errors: [], loading: false, error: null, filter: '', selected: null, tab: 'changes', counts: new Map(), upstreams: new Map(), collapsed });

/** Whether a worktree shows under the filter: by its folder, branch, HEAD or work item. */
export const shownBy = (filter: string, worktree: BrowsedWorktree): boolean => {
  const query = filter.trim().toLowerCase();

  return query === '' || [worktree.name, worktree.branch ?? '', worktree.head ?? '', worktree.workItem?.title ?? '', worktree.path].some((text) => text.toLowerCase().includes(query));
};

/** A row's second line: its branch, or the detached HEAD, how far it is ahead of and behind its upstream (`aheadBehind`), then its work item, or that it is the main worktree or has none. */
export const secondLine = (worktree: BrowsedWorktree, upstream?: Pick<BrowseStatusRow, 'upstream' | 'ahead' | 'behind'>): string =>
  `${branchLine(worktree, upstream)} · ${worktree.workItem?.title ?? (t(worktree.main ? 'worktrees.main.note' : 'worktrees.noWorkItem.note'))}`;

/** The second line's start: the branch, or the detached HEAD, and how far it is ahead of and behind its upstream. */
const branchLine = (worktree: BrowsedWorktree, upstream?: Pick<BrowseStatusRow, 'upstream' | 'ahead' | 'behind'>): string => {
  const counts = upstream === undefined ? '' : aheadBehind({ branch: worktree.branch, ...upstream });

  return `${worktree.branch ?? t('files.tree.detachedAt.label', { commit: (worktree.head ?? '').slice(0, 7) })}${counts === '' ? '' : ` · ${counts}`}`;
};

/** Adds the browser's slice to the page's store, and its tabs' slices to `tabsStore`, a store of their own, and gives its commands and components. */
export function worktreeBrowser(store: Store, tabsStore: Store, ports: WorktreeBrowserPorts) {
  const slice = store.own<'worktreeBrowser', WorktreeBrowserView>('worktreeBrowser', closed(new Set(Object.entries(keptGroups()).filter(([, open]) => open === false).map(([root]) => root))));
  const update = (change: Partial<WorktreeBrowserView>): void => slice.set({ ...slice.get(), ...change });
  let reads = 0;
  /** The worktree an address named (`show`), selected once the list holds it. */
  let restoring: string | null = null;
  const tabs = browseTabs(tabsStore, {
    requests: ports.requests,
    key: ports.key,
    local: ports.local,
    loadDiff: ports.loadDiff,
    showing: () => slice.get().tab,
    show: (tab) => update({ tab }),
    visible: () => document.visibilityState === 'visible' && slice.get().open,
  });

  /** Reads the uncommitted files of each listed worktree, a batch at a time, so a repository with dozens of worktrees fills in as they come. */
  const readCounts = async (repos: readonly BrowsedRepository[], order: number): Promise<void> => {
    const paths = repos.flatMap((repo) => repo.worktrees.map((worktree) => worktree.path));
    const key = ports.key();

    for (let start = 0; key !== null && start < paths.length; start += STATUS_BATCH) {
      const answered = await readRoute(ports.requests, BROWSE_STATUS, key, { paths: paths.slice(start, start + STATUS_BATCH).join('\n') });

      if (order !== reads || !slice.get().open) {
        return;
      }

      if ('value' in answered) {
        const counts = new Map(slice.get().counts);
        const upstreams = new Map(slice.get().upstreams);

        for (const row of answered.value.rows) {
          counts.set(row.path, row.changed);
          upstreams.set(row.path, row);
        }

        update({ counts, upstreams });
      }
    }
  };

  /** Reads the repositories in Settings and their worktrees, then their counts. */
  /**
   * Takes the environment the browser reads now as its own: the listing, counts, worktree shown and any read of another environment go, so
   * another computer's rows and tabs never show, nor act, while this one's are read, after its read failed, or after it was removed.
   */
  const reconcile = (): void => {
    const environment = ports.environment();

    if (environment !== slice.get().environment) {
      // A worktree asked for on the computer left is not looked for on this one.
      reads++;
      restoring = null;
      tabs.follow(null);
      update({ environment, repos: null, errors: [], error: null, loading: false, counts: new Map(), upstreams: new Map(), selected: null });
    }
  };

  const readList = async (): Promise<void> => {
    reconcile();

    const key = ports.key();
    const order = ++reads;

    if (key === null) {
      return;
    }

    update({ loading: true });

    const answered = await readRoute(ports.requests, BROWSE_REPOSITORIES, key, {});

    if (order !== reads || !slice.get().open) {
      return;
    }

    if ('value' in answered) {
      settleRestore(answered.value.repos);
      update({ loading: false, error: null, repos: answered.value.repos, errors: answered.value.errors });
      void readCounts(answered.value.repos, order);
    } else {
      // The worktree an address named stays asked for: a later read that lists it selects it.
      update({ loading: false, error: errorOf(answered) });
    }
  };

  /** Selects the worktree an address named once the list has been read, or none when it is no longer listed. */
  const settleRestore = (repos: readonly BrowsedRepository[]): void => {
    const path = restoring;

    restoring = null;

    if (path !== null) {
      select(repos.some((repo) => repo.worktrees.some((one) => one.path === path)) ? path : null);
    }
  };

  const select = (path: string | null): void => {
    restoring = null;
    update({ selected: path });
    tabs.follow(path);
  };

  const close = (): void => {
    if (slice.get().open) {
      reads++;
      restoring = null;
      slice.set({ ...closed(slice.get().collapsed), environment: slice.get().environment, selected: slice.get().selected, tab: slice.get().tab });
    }
  };

  // The Files tab's file on disk, read again while it shows.
  const filePoll = setInterval(() => tabs.pollFile(), ports.pollMs);

  ports.signal.addEventListener('abort', () => clearInterval(filePoll));
  // The page shows again: the list is read again, as on Refresh.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && slice.get().open && void readList(), { signal: ports.signal });

  /** The worktrees Open in VS Code was pressed for and not answered. */
  const codeOpening = new Set<string>();
  const commands = {
    get: slice.get,
    subscribe: slice.subscribe,
    isOpen: (): boolean => slice.get().open,

    /** Opens the browser, reading its list; the worktree shown before shows again on a wide page. */
    open(): void {
      if (!slice.get().open) {
        reconcile();

        // The worktree shown when it closed is looked for in the list read now, and its tabs follow it once listed.
        if (restoring === null && slice.get().selected !== null) {
          restoring = slice.get().selected;
        }

        update({ open: true });
        ports.opened();
        void readList();
      }
    },
    close,
    /**
     * Shows what an address names (route.ts): the browser of the environment of route ID `environment` (null for the page's own), and the
     * worktree `path`, or with null its list alone. A worktree not listed when the browser opens, or not in the list shown, is selected once the
     * list read holds it, and none is selected when it does not. An environment the page does not reach shows the page's own list alone.
     */
    show(path: string | null, environment: string | null = null): void {
      if (environment !== ports.environment() && !ports.choose(environment)) {
        ports.choose(null);
        path = null;
      }

      // The environment shows before the browser opens or selects, so a phone's entries name it.
      const moved = slice.get().environment !== ports.environment();

      reconcile();

      const view = slice.get();

      if (view.open && path === view.selected && !moved) {
        return;
      }

      const listed = path === null || (view.open && (view.repos ?? []).some((repo) => repo.worktrees.some((one) => one.path === path)));

      if (listed) {
        // Selected before it opens, so a phone adds no entry for the worktree it showed before.
        select(path);

        if (view.open && moved) {
          void readList();
        } else {
          commands.open();
        }

        return;
      }

      restoring = path;

      // The worktree shown before does not show in its place.
      if (view.selected !== path) {
        tabs.follow(null);
      }

      // Selected at once, so a phone shows the worktree's view and the address keeps it while the list is read; its tabs follow it once listed.
      update({ selected: path });

      if (view.open) {
        void readList();
      } else {
        commands.open();
      }
    },
    toggle(): void {
      if (slice.get().open) {
        close();
      } else {
        commands.open();
      }
    },
    refresh(): void {
      void readList();
      tabs.refresh();
    },
    /** The page key came: a browser opened before it, as at the start on its address, reads its list. */
    keyed(): void {
      const view = slice.get();

      // An environment removed while shown leaves the page's own: its listing is read instead.
      if (view.open && view.environment !== ports.environment()) {
        void readList();
      } else if (view.open && view.repos === null && view.error === null && !view.loading && ports.key() !== null) {
        void readList();
      }
    },
    select,
    /** Back to the list from a worktree, as a phone's back does. */
    back(): void {
      select(null);
    },
    setFilter(filter: string): void {
      update({ filter });
    },
    /** Opens or closes a repository's group, keeping the choice on this device; a page whose storage refuses keeps it until it reloads. */
    toggleGroup(root: string): void {
      const collapsed = new Set(slice.get().collapsed);
      const open = collapsed.delete(root);

      if (!open) {
        collapsed.add(root);
      }

      device.writeJson(WORKTREE_GROUPS_KEY, { ...keptGroups(), [root]: open });
      update({ collapsed });
    },
    showTab(tab: 'changes' | 'files'): void {
      update({ tab });
      tabs.open(tab);
    },
    async openCode(path: string): Promise<void> {
      // Only on the computer that listed it.
      if (slice.get().environment !== ports.environment()) {
        return;
      }

      if (codeOpening.has(path)) return;
      codeOpening.add(path);

      const card = ports.working(`${t('common.openInCode.label')} · ${path.split('/').at(-1)}`);
      const answered = await call(ports.post, BROWSE_OPEN_CODE, { wt: path });

      codeOpening.delete(path);
      if ('failed' in answered) card.failed(String(answered.failed.body['error'] ?? t('worktrees.codeFailed.error')));
      else card.done();
    },
    /** Opens the work item of a listed worktree in the environment that listed it. */
    goTo(workItemId: number, path: string): void {
      const { environment } = slice.get();

      close();
      ports.goTo(workItemId, path, environment);
    },
  };

  /** The worktree shown, as last listed: the one chosen once its tabs have read it, the one before until then. */
  const shownWorktree = (): { repo: BrowsedRepository; worktree: BrowsedWorktree } | null => {
    const { repos } = slice.get();
    const selected = slice.get().selected === null ? null : (tabs.repository.get().wt ?? slice.get().selected);

    for (const repo of repos ?? []) {
      const worktree = repo.worktrees.find((one) => one.path === selected);

      if (worktree !== undefined) {
        return { repo, worktree };
      }
    }

    return null;
  };

  /** The list column's head: its title and Refresh. It has no Back: the bottom bar's Work, or the icon strip outside a phone, leads back. */
  const SideHead = (): VNode => {
    const view = useSlice(slice);

    return (
      <div class="wt-list-head">
        <h2>{t('common.worktrees.label')}</h2>
        {ports.switcher?.() ?? null}
        <button class="icon" type="button" data-action="worktrees-refresh" data-tip={t('common.refresh.label')} aria-label={t('common.refresh.label')} disabled={view.loading} onClick={commands.refresh}>
          <span class={`codicon codicon-refresh${view.loading ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>
        </button>
      </div>
    );
  };

  /**
   * The list: the filter, then one collapsible group per repository, as the work items list's groups, its main worktree first, each row its
   * folder, branch, work item and count. A collapsed group shows only the worktree shown; a filter opens every group with matches.
   */
  const List = (): VNode => {
    const view = useSlice(slice);
    const filtering = view.filter.trim() !== '';

    return (
      <div class="wt-list">
        <label class="tree-search wt-filter">
          <span class="codicon codicon-search" aria-hidden="true"></span>
          <input type="search" data-action="worktrees-filter" placeholder={t('worktrees.filter.placeholder')} aria-label={t('worktrees.filter.placeholder')} value={view.filter} onInput={(event) => commands.setFilter((event.target as HTMLInputElement).value)} />
        </label>
        <div class="wt-scroll">
          {view.error !== null ? <p class="wt-note error">{view.error}</p> : null}
          {view.repos === null && view.error === null ? <DelayedRead class="wt-note">{t('worktrees.reading.status')}</DelayedRead> : null}
          {view.repos !== null && view.repos.length === 0 && view.errors.length === 0 ? <p class="wt-note">{t('worktrees.noRepositories.empty')} {ports.environment() === null && ports.local() ? <button type="button" class="dialog-button primary" data-action="worktrees-add-repository" onClick={ports.addRepository}>{t('list.folders.addRepository.label')}</button> : null}</p> : null}
          {(view.repos ?? []).map((repo) => {
            const shown = repo.worktrees.filter((one) => shownBy(view.filter, one));
            const open = filtering || !view.collapsed.has(repo.root);

            return shown.length === 0 ? null : (
              <section class="group" data-group={repo.root} key={repo.root} aria-label={repo.name}>
                <GroupHead group={repo.root} action="worktrees-group" open={open} icon={REPO_ICON} title={repo.name} count={shown.length} countLabel={t('worktrees.count.label', { count: shown.length })} tooltip={repo.root} toggle={() => commands.toggleGroup(repo.root)} />
                {(open ? shown : shown.filter((one) => one.path === view.selected)).map((worktree) => (
                  <WorktreeItem key={worktree.path} worktree={worktree} selected={worktree.path === view.selected} changed={view.counts.get(worktree.path)} upstream={view.upstreams.get(worktree.path)} />
                ))}
              </section>
            );
          })}
          {view.errors.map((one) => (
            <p class="wt-note error" key={one.root}>
              {one.error}
            </p>
          ))}
        </div>
      </div>
    );
  };

  function WorktreeItem({ worktree, selected, changed, upstream }: { worktree: BrowsedWorktree; selected: boolean; changed: number | null | undefined; upstream: Pick<BrowseStatusRow, 'upstream' | 'ahead' | 'behind'> | undefined }): VNode {
    const icon = worktree.main ? 'home' : worktree.branch === null ? 'git-commit' : 'git-branch';
    const choose = (): void => {
      select(worktree.path);
      ports.chose();
    };

    return (
      <button class={`wt-item${selected ? ' selected' : ''}`} type="button" data-action="worktree-open" data-path={worktree.path} aria-current={selected ? 'true' : undefined} data-tip={worktree.path} onClick={choose}>
        <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
        <span class="wt-name">{worktree.name}</span>
        <span class="wt-end">
          {worktree.locked ? <span class="codicon codicon-lock" data-tip={t('worktrees.locked.label')} aria-label={t('worktrees.locked.label')}></span> : null}
          {changed != null && changed > 0 ? (
            <span class="worktree-count" data-tip={t('files.repositories.uncommitted.tip')}>
              {changed}
            </span>
          ) : null}
        </span>
        <span class="wt-sub">
          {worktree.workItem === undefined ? (
            secondLine(worktree, upstream)
          ) : (
            <>
              {branchLine(worktree, upstream)} · <WorkItemIcon class="wt-sub-icon" />
              {worktree.workItem.title}
            </>
          )}
        </span>
      </button>
    );
  }

  /** Open in VS Code on this computer and Go to this work item, at the strip's end; on a phone, in a More menu there. */
  const Actions = ({ phone, worktree }: { phone: boolean; worktree: BrowsedWorktree }): VNode | null => {
    const item = worktree.workItem;
    const code = ports.local();

    if (!code && item === undefined) {
      return null;
    }

    if (phone) {
      return (
        <MenuButton as="span" anchor="tab-more wt-more" closeOn={worktree.path} class="tab tab-more-button" action="worktree-more" name={t('worktrees.actions.label')} title={t('worktrees.actions.label')} icon="ellipsis">
          {(close) => (
            <div class="menu glass tab-menu" role="menu" aria-label={t('worktrees.actions.label')} onClickCapture={(event) => (event.target as Element).closest('.menu-row') !== null && close()}>
              {code ? <MenuRow note="" action="worktree-open-code" icon="vscode" label={t('common.openInCode.label')} onClick={() => void commands.openCode(worktree.path)} /> : null}
              {item === undefined ? null : <MenuRow note="" action="worktree-go-to" icon={<WorkItemIcon />} label={t('worktrees.goToWorkItem.label')} onClick={() => commands.goTo(item.id, worktree.path)} />}
            </div>
          )}
        </MenuButton>
      );
    }

    return (
      <span class="wt-actions">
        {code ? (
          <button key={worktree.path} class="wt-icon-button" type="button" data-action="worktree-open-code" data-tip={t('common.openInCode.label')} aria-label={t('common.openInCode.label')} onClick={(event) => showWorking(event.currentTarget, () => commands.openCode(worktree.path))}>
            <span class="codicon codicon-vscode" aria-hidden="true"></span>
          </button>
        ) : null}
        {item === undefined ? null : (
          <button class="wt-icon-button" type="button" data-action="worktree-go-to" data-tip={t('worktrees.goToWorkItem.tip', { title: item.title })} aria-label={t('worktrees.goToWorkItem.label')} onClick={() => commands.goTo(item.id, worktree.path)}>
            <WorkItemIcon />
          </button>
        )}
      </span>
    );
  };

  /**
   * The worktree's Changes and Files, in their own strip with its actions, drawn again on their own store's changes. Where the list does not show
   * beside it, the strip starts with the way back to the list: on a phone Back, and where the list is a drawer (`openList`) the drawer showing it.
   */
  const MainBody = ({ phone, openList }: { phone: boolean; openList?: (() => void) | undefined }): VNode => {
    const view = useSlice(slice);

    useSlice(tabs.changed);

    const shown = shownWorktree();
    const ref = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
      if (shown !== null) {
        tabs.open(view.tab);
      }
    }, [shown?.worktree.path, view.tab]);

    const back =
      phone || openList !== undefined ? (
        <button class="wt-back" type="button" data-action="worktree-back" data-tip={t('worktrees.back.label')} aria-label={t('worktrees.back.label')} onClick={phone ? commands.back : openList}>
          <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
        </button>
      ) : null;

    if (shown === null) {
      const empty = <div class="wt-view empty">{view.error !== null ? <p class="wt-note error">{view.error}</p> : view.repos === null ? null : <EmptyPane><p class="empty">{t('worktrees.noneOpen.empty')}</p></EmptyPane>}</div>;

      // A worktree asked for but not listed, as one a refresh no longer lists or a failed read of its address, hides the list too: the strip keeps Back.
      return view.selected === null || back === null ? (
        empty
      ) : (
        <div class="wt-view">
          <div class="bar-frame">
            <div class="wt-tabs" aria-label={t('files.repositories.worktree.label')}>
              {back}
            </div>
          </div>
          {empty}
        </div>
      );
    }

    const kind = view.tab === 'files' ? tabs.filesTab : tabs.changesTab;
    const Pane = kind.pane.Pane;
    const tab = (id: 'changes' | 'files', label: string, icon: string): ComponentChild => (
      <button class={`tab wt-tab${view.tab === id ? ' selected' : ''}`} type="button" role="tab" data-action={`worktree-tab-${id}`} aria-selected={view.tab === id} onClick={() => commands.showTab(id)}>
        <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
        <span class="label">{label}</span>
      </button>
    );

    return (
      <div class="wt-view" ref={ref}>
        {/* The strip is the view's top bar, alone in its box so its sticky position has no room to move (shell.css). */}
        <div class="bar-frame">
          <div class="wt-tabs" role="tablist" aria-label={t('files.repositories.worktree.label')}>
            {back}
            {tab('changes', t('common.tab.changes.label'), 'diff-multiple')}
            {tab('files', t('files.tab.label'), 'files')}
            <Actions phone={phone} worktree={shown.worktree} />
          </div>
        </div>
        <div class={`wt-pane ${(kind.pane.classes?.() ?? []).join(' ')}`}>
          <Pane workItemId={null} />
        </div>
      </div>
    );
  };

  return { ...commands, tabs, SideHead, List, MainBody };
}

export type WorktreeBrowser = ReturnType<typeof worktreeBrowser>;
