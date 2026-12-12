// The repository slice: the conversation's repository, which the Changes and Files tabs share,
// and the reads that fill it: what the list compares and the list read for it, and what the trees read once for both, the stack, the
// worktree's files, its ignored folders, the uncommitted changes and the commits read open. It follows the page's work item; another one drops
// all of it. Only this module writes the slice.
import { read as readRoute } from '../connection/call.js';
import type { RequestDeps } from '../connection/request.js';
import type { ChangesList, SearchData } from '@volant/shared/routes/changeRoutes';
import type { Store } from '../shell/store.js';
import { ALL_CHANGES, AUTO, UNCOMMITTED, PEEKS_KEPT, errorOf, newReads, rangeOf, rangeQuery, sameRange } from './repositoryModel.js';
import type { ChangeRange, TreeChoices, TreeReads } from './repositoryModel.js';
import { ownerKey, targetKey } from './repoTarget.js';
import type { RepoRoutes, RepoTarget } from './repoTarget.js';
import type { PageKey } from '../connection/environment.js';

export interface Repository {
  /** The target followed (`targetKey`): the work item shown and its chosen worktree, or a worktree in the browser. */
  readonly for: string | null;
  /** The worktree read, which every read names; null with none. */
  readonly wt: string | null;
  /** Bumped when the page leaves the conversation or the range changes, so a diff or file read for another range is dropped. */
  readonly rangeGen: number;
  /**
   * What the list compares: while `auto`, the range the server chose for the list (Outgoing while the branch has commits its upstream lacks,
   * else every change since the base), until the Changes tab picks another, which lasts until the page leaves the conversation.
   */
  readonly range: ChangeRange;
  readonly auto: boolean;
  /** The base the browser's view compares against in place of the repository's, kept in the page alone; null for the repository's, and always in a work item, whose server keeps it. */
  readonly base: string | null;
  /** The list as last read, whether a read is on its way, and why the last one failed. */
  readonly list: ChangesList | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly reads: TreeReads;
  /** Another worktree of the same owner being read, whose reads replace these at once when they have answered; null for none. */
  readonly switching: string | null;
}

/** What a move to another worktree reads before it shows: the list the Changes tab shows, and the trees both tabs share. */
export interface SwitchReads {
  readonly list: boolean;
  readonly tree: boolean;
}

export interface RepositoryDeps {
  requests: RequestDeps;
  /** The routes read through: the work item's or the browser's. */
  routes: RepoRoutes;
  /** The page key, null before the stream's hello. */
  key(): PageKey | null;
  /** A list was read: the Changes tab gives its viewer the rows. */
  listRead(): void;
  /** The range's commit is no longer on the branch, as after a rebase: the Changes tab goes back to every change since the base. */
  stale(): void;
  /** Whether a tab's tree has an ignored folder open, which a read of the tree reads again. */
  folderOpen(dir: string): boolean;
  /** A read found its worktree no longer listed (409 `worktree-gone`): the list is read again, which moves the selection. */
  gone?(): void;
  /** What a move to another worktree of the same owner reads before it shows, by the tabs open now. */
  wants(): SwitchReads;
  /** The reads of another worktree replaced the ones before: the tabs drop what they held of the one before. */
  switched(): void;
}

/** How a file's Viewed tick shows in a list: its rows at `path` and `hash` ticked or not. */
function ticked(list: ChangesList, path: string, hash: string, viewed: boolean): ChangesList {
  return list.rows.some((row) => row.path === path && row.hash === hash && row.viewed !== viewed) ? { ...list, rows: list.rows.map((row) => (row.path === path && row.hash === hash ? { ...row, viewed } : row)) } : list;
}

/**
 * Where a file on disk has a diff, for the Files tab's Diff: the range the diffs show when it ends on disk and changes the file, else the
 * uncommitted changes when they do; null for a file with no change. Read from the lists as they are now, so a list read later offers it.
 */
export function diskDiff(repository: Repository, path: string): ChangeRange | null {
  const changes = (list: ChangesList | null): boolean => list?.rows.some((one) => one.path === path && one.status !== 'D') === true;
  const { list, range } = repository;

  if (list !== null && list.to === 'worktree' && changes(list)) {
    return range;
  }

  // An uncommitted change is in every range to disk too, so before the Changes tab reads its list its range to disk is kept.
  return !changes(repository.reads.uncommitted) ? null : list === null && range.to === 'worktree' ? range : UNCOMMITTED;
}

/** What a tree search answered: the results, why it failed, or nothing, for a newer search on the server, whose answer comes. */
export type SearchAnswer = { readonly found: SearchData } | { readonly error: string } | null;

/** Adds the repository slice to the store and gives its selector and the reads that fill it. */
export function repository(store: Store, deps: RepositoryDeps) {
  const slice = store.own<'repository', Repository>('repository', { for: null, wt: null, rangeGen: 0, range: ALL_CHANGES, auto: true, base: null, list: null, loading: false, error: null, reads: newReads(), switching: null });
  /** The browser's base, as each read sends it; nothing in a work item. */
  const based = (): { base?: string } => (slice.get().base === null ? {} : { base: slice.get().base! });
  const { routes } = deps;
  /** The page key and the worktree a read names, or null when there is no read to make. */
  const where = (): { key: PageKey; wt: string } | null => {
    const key = deps.key();
    const wt = slice.get().wt;

    return key === null || wt === null ? null : { key, wt };
  };
  const update = (change: Partial<Repository>): void => slice.set({ ...slice.get(), ...change });
  const reads = (change: Partial<TreeReads>): void => update({ reads: { ...slice.get().reads, ...change } });
  /** Bumped when the page leaves the conversation, so a tree read for the one it left is dropped. */
  let generation = 0;
  let listReads = 0;
  /** Bumped by each tree read, so an older read answering after a newer one is dropped. */
  let treeReads = 0;
  /** The latest read of each ignored folder, by its path, so an older answer is dropped. */
  const ignoredReads = new Map<string, number>();
  let stackRetry: ReturnType<typeof setTimeout> | null = null;
  /** The work item followed, or the browser (`ownerKey`). */
  let followedOwner: string | null = null;
  /** The worktree being read before it shows (`targetKey`), and each move's number, so a newer move or a move back drops an older one's reads. */
  let heading: { id: string; wt: string; done: Promise<void>; end: () => void } | null = null;
  let switches = 0;

  /** Reads the list for the range; an answer for a range or conversation the page has left since is dropped. */
  const readList = async (): Promise<void> => {
    // While another worktree is read, a read asked for is of it: its reads start again, with what the tabs want now.
    if (heading !== null) {
      return switchTo(heading.id, heading.wt);
    }

    const at = where();

    if (at === null) {
      return;
    }

    const reading = ++listReads;

    update({ loading: true });

    const answered = await readRoute(deps.requests, routes.changes, at.key, { wt: at.wt, ...rangeQuery(slice.get().auto ? AUTO : slice.get().range, slice.get().base) });

    if (reading !== listReads) {
      return;
    }

    update({ loading: false });

    // The chosen commit is no longer on the branch, as after a rebase: the list falls back to every change since the base.
    if ('failed' in answered && answered.failed.body['stale'] === true && !sameRange(slice.get().range, ALL_CHANGES)) {
      deps.stale();
      return;
    }

    if ('failed' in answered && answered.failed.body['code'] === 'worktree-gone') {
      deps.gone?.();
    }

    if ('value' in answered) {
      const list = answered.value;
      // An automatic list shows the range the server chose for it, which a push or a commit can change.
      const moved = slice.get().auto && !sameRange(rangeOf(list), slice.get().range) ? { range: rangeOf(list), rangeGen: slice.get().rangeGen + 1 } : {};

      update({ error: null, list, ...moved, ...(sameRange(rangeOf(list), UNCOMMITTED) ? { reads: { ...slice.get().reads, uncommitted: list } } : {}) });
      deps.listRead();
    } else {
      update({ error: errorOf(answered) });
    }

  };

  /**
   * Reads the tree's answers: the stack, the worktree's files and the uncommitted changes, each kept apart from the list the diffs show, so
   * choosing a commit changes only that list. `force`, from Refresh, reads the stack past its caches. A stack whose GitHub phase had not ended
   * is read once more after the deadline.
   */
  /** Reads the stack again once its GitHub phase's deadline passes. */
  const retryStack = (): void => {
    stackRetry = setTimeout(() => {
      stackRetry = null;
      void readTree(false, true);
    }, 3_500);
  };

  /** Drops what the tabs read and their reads on the way, for another target. */
  const dropReads = (): void => {
    generation++;
    listReads++;
    treeReads++;

    if (stackRetry !== null) {
      clearTimeout(stackRetry);
      stackRetry = null;
    }
  };

  /** Ends a move to another worktree that has not shown yet. */
  const stopSwitch = (): void => {
    if (heading !== null) {
      heading.end();
      heading = null;
      switches++;
      update({ switching: null });
    }
  };

  /**
   * Moves to another worktree of the same owner: the list and trees the open tabs show are read there first, while the ones before stay, and
   * then replace them in one change of the slice, an error with them.
   */
  const switchTo = (id: string, wt: string): Promise<void> => {
    const turn = ++switches;

    // Reads asked for while it is read wait for it to show, however often its reads start again.
    if (heading?.id !== id) {
      heading?.end();

      let end = (): void => {};
      const done = new Promise<void>((resolve) => (end = resolve));

      heading = { id, wt, done, end };
    }

    const { done } = heading!;

    update({ switching: wt });
    void readSwitch(turn, id, wt);
    return done;
  };

  const readSwitch = async (turn: number, id: string, wt: string): Promise<void> => {
    const key = deps.key();
    const wants = deps.wants();

    const [list, stack, tree, uncommitted] =
      key === null
        ? [null, null, null, null]
        : await Promise.all([
            wants.list ? readRoute(deps.requests, routes.changes, key, { wt, ...rangeQuery(AUTO, null) }) : null,
            wants.tree ? readRoute(deps.requests, routes.stack, key, { wt }) : null,
            wants.tree ? readRoute(deps.requests, routes.tree, key, { wt }) : null,
            wants.tree ? readRoute(deps.requests, routes.changes, key, { wt, from: UNCOMMITTED.from, to: UNCOMMITTED.to }) : null,
          ]);

    if (turn !== switches) {
      return;
    }

    const ended = heading;

    heading = null;
    dropReads();

    const listed = list !== null && 'value' in list ? list.value : null;

    slice.set({
      for: id,
      wt,
      rangeGen: slice.get().rangeGen + 1,
      range: listed === null ? ALL_CHANGES : rangeOf(listed),
      auto: true,
      base: null,
      list: listed,
      loading: false,
      error: list === null || 'value' in list ? null : errorOf(list),
      switching: null,
      reads: {
        ...newReads(),
        ...(stack === null ? {} : 'value' in stack ? { stack: stack.value } : { stackError: errorOf(stack) }),
        ...(tree !== null && 'value' in tree ? { tree: tree.value } : {}),
        ...(uncommitted !== null && 'value' in uncommitted ? { uncommitted: uncommitted.value } : {}),
      },
    });
    deps.switched();

    if (listed !== null) {
      deps.listRead();
    }

    if (stack !== null && 'value' in stack && stack.value.pending) {
      retryStack();
    }

    if ([list, stack, tree, uncommitted].some((one) => one !== null && 'failed' in one && one.failed.body['code'] === 'worktree-gone')) {
      deps.gone?.();
    }

    // A tab opened while the reads were on their way reads what they left out.
    const now = deps.wants();

    if (now.list && !wants.list) {
      void readList();
    }

    if (now.tree && !wants.tree) {
      void readTree();
    }
    ended?.end();
  };

  const readTree = async (force = false, retry = false): Promise<void> => {
    if (heading !== null && !retry) {
      return switchTo(heading.id, heading.wt);
    }

    const at = where();
    const gen = generation;
    // A retry of the stack alone does not make an earlier full read stale.
    const order = retry ? treeReads : ++treeReads;

    if (at === null) {
      return;
    }

    const { key, wt } = at;

    // The list shown is the uncommitted one, which its own read keeps as the tree's.
    const shown = slice.get().list;
    const uncommittedShown = shown !== null && sameRange(rangeOf(shown), UNCOMMITTED);
    const [stack, tree, uncommitted] = await Promise.all([
      readRoute(deps.requests, routes.stack, key, { wt, ...(force ? { refresh: '1' } : {}), ...based() }),
      retry ? null : readRoute(deps.requests, routes.tree, key, { wt }),
      retry || uncommittedShown ? null : readRoute(deps.requests, routes.changes, key, { wt, from: UNCOMMITTED.from, to: UNCOMMITTED.to }),
    ]);

    // An answer for a conversation the page has left, or one a newer read overtook, is dropped.
    if (gen !== generation || order !== treeReads) {
      return;
    }

    if ('value' in stack) {
      reads({ stack: stack.value, stackError: null });

      if (stack.value.pending && !retry) {
        retryStack();
      }
    } else {
      reads({ stackError: errorOf(stack) });
    }

    if (tree !== null && 'value' in tree) {
      // The ignored folders read so far are read again, as the worktree's files were; a closed one is read when it opens.
      const again = [...slice.get().reads.ignored.keys()];

      reads({ tree: tree.value, ignored: new Map() });

      for (const dir of again.filter((one) => deps.folderOpen(one))) {
        void readIgnored(dir);
      }
    }

    if (uncommitted !== null && 'value' in uncommitted) {
      reads({ uncommitted: uncommitted.value });
    }

  };

  /** Reads an ignored folder's entries when it is opened in the tree, as VS Code's Explorer reads a folder only when it is opened. */
  const readIgnored = async (dir: string): Promise<void> => {
    const at = where();
    const gen = generation;

    if (at === null) {
      return;
    }

    // Only the newest read of a folder is kept, so an older answer arriving after Refresh's read does not replace it.
    const read = (ignoredReads.get(dir) ?? 0) + 1;
    const folders = (change: (map: Map<string, readonly string[] | { readonly error: string } | 'loading'>) => void): void => {
      const next = new Map(slice.get().reads.ignored);

      change(next);
      reads({ ignored: next });
    };

    ignoredReads.set(dir, read);
    folders((map) => map.set(dir, 'loading'));

    const answered = await readRoute(deps.requests, routes.tree, at.key, { wt: at.wt, dir });
    const answer: readonly string[] | { error: string } = 'value' in answered ? answered.value.ignored : { error: errorOf(answered) };

    if (gen === generation && ignoredReads.get(dir) === read && slice.get().reads.ignored.get(dir) === 'loading') {
      folders((map) => map.set(dir, answer));
    }
  };

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    readList,
    readTree,
    readIgnored,

    routes,

    /**
     * Follows the target: another work item (or the browser) drops the list, the range and the trees' reads at once; another worktree of the
     * same one keeps them until its own have answered (`switchTo`). Says what moved: `owner`, `worktree`, or nothing.
     */
    follow(target: RepoTarget | null): 'owner' | 'worktree' | null {
      const id = targetKey(target);
      const before = slice.get().for;

      if (id === before) {
        // Back to the worktree shown before another's reads answered.
        stopSwitch();
        return null;
      }

      if (heading !== null && id === heading.id) {
        return null;
      }

      const owner = ownerKey(target);
      const moved = before !== null && id !== null && owner === followedOwner ? 'worktree' : 'owner';

      followedOwner = owner;

      if (moved === 'worktree') {
        void switchTo(id!, target!.wt);
        return moved;
      }

      stopSwitch();
      dropReads();
      slice.set({ for: id, wt: target?.wt ?? null, rangeGen: slice.get().rangeGen + 1, range: ALL_CHANGES, auto: true, base: null, list: null, loading: false, error: null, reads: newReads(), switching: null });
      return moved;
    },

    /** Compares another range, the operator's choice from now on: the list read for the one before is dropped, and so are the diff and file reads on their way. */
    setRange(range: ChangeRange): void {
      listReads++;
      update({ range, auto: false, rangeGen: slice.get().rangeGen + 1, list: null, error: null });
    },

    /**
     * The operator chose `range`: it stays when the server would choose another. When it is the range shown, an automatic list read on its
     * way is dropped and the range read instead, since its answer could be another range; another range is read as it is set.
     */
    keepRange(range: ChangeRange): void {
      if (!slice.get().auto) {
        return;
      }

      update({ auto: false });

      if (slice.get().loading && sameRange(range, slice.get().range)) {
        void readList();
      }
    },

    /**
     * The view's base changed (the browser's, `base`, which only the page keeps; a work item's, null, which the server keeps): the lists and
     * the trees' reads made against the base before are dropped and read again, the range kept.
     */
    rebased(base: string | null): void {
      dropReads();
      update({ base, rangeGen: slice.get().rangeGen + 1, list: null, error: null, reads: newReads() });
    },

    /** Says why something the tabs asked of the server failed, where the list's error shows. */
    fail(error: string): void {
      update({ error });
    },

    /**
     * Shows a file ticked viewed at `hash`, or its tick cleared: in the list the diffs show, and in the uncommitted changes the tree shows,
     * as `where` says. The list to disk keeps its ticks with the uncommitted list's, so both show a tick of either.
     */
    tick(path: string, hash: string, viewed: boolean, where: { list: boolean; uncommitted: boolean }): void {
      const now = slice.get();
      const tickIn = (list: ChangesList | null, here: boolean): ChangesList | null => (list === null || !here ? list : ticked(list, path, hash, viewed));

      // The uncommitted changes shown are the tree's too: one list, ticked once.
      if (now.list !== null && now.list === now.reads.uncommitted) {
        const both = tickIn(now.list, where.list || where.uncommitted);

        update({ list: both, reads: { ...now.reads, uncommitted: both } });
        return;
      }

      update({ list: tickIn(now.list, where.list), reads: { ...now.reads, uncommitted: tickIn(now.reads.uncommitted, where.uncommitted) } });
    },

    /**
     * A diff or file read answered that the range's commit is no longer on the branch: unless the page has moved on since the read began
     * (`rangeGen` as it was then), the list goes back to every change since the base, as a list read does. True when it did.
     */
    staleBack(body: Record<string, unknown>, rangeGen: number): boolean {
      if (body['stale'] !== true || rangeGen !== slice.get().rangeGen || sameRange(slice.get().range, ALL_CHANGES)) {
        return false;
      }

      deps.stale();
      return true;
    },

    /** Reads an expanded commit's own changes, for its files in the tree, without making them the list the diffs show; the last {@link PEEKS_KEPT} are kept. */
    async peek(sha: string, parent: string): Promise<void> {
      const at = where();
      const gen = generation;

      if (at === null) {
        return;
      }

      const peeks = new Map(slice.get().reads.peeks);

      peeks.delete(sha);
      peeks.set(sha, 'loading');

      while (peeks.size > PEEKS_KEPT) {
        peeks.delete(peeks.keys().next().value!);
      }

      reads({ peeks });

      const answered = await readRoute(deps.requests, routes.changes, at.key, { wt: at.wt, from: parent, to: sha, ...based() });
      const answer: ChangesList | { error: string } = 'value' in answered ? answered.value : { error: errorOf(answered) };

      if (gen === generation && slice.get().reads.peeks.has(sha)) {
        reads({ peeks: new Map(slice.get().reads.peeks).set(sha, answer) });
      }
    },

    /** Runs the search route for a tree's box text and options, numbered `gen`; null when the page has left the conversation meanwhile. */
    async search(choices: TreeChoices, gen: number): Promise<SearchAnswer | 'left'> {
      const at = where();
      const treeGen = generation;
      const flag = (on: boolean) => (on ? '1' : '0');

      if (at === null) {
        return 'left';
      }

      const answered = await readRoute(deps.requests, routes.search, at.key, { wt: at.wt, gen: String(gen), q: choices.query.trim(), case: flag(choices.matchCase), word: flag(choices.word), regex: flag(choices.regex) });

      if (generation !== treeGen) {
        return 'left';
      }

      // A 409 is a newer search's on the server, whose answer comes; any other failure, the server's or none, says why.
      return 'value' in answered ? { found: answered.value } : 'failed' in answered && answered.failed.status === 409 ? null : { error: errorOf(answered) };
    },
  };
}

export type RepositorySlice = ReturnType<typeof repository>;
