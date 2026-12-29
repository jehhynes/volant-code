import { t } from '@volant/shared/language/serverTexts';
import { basename } from 'node:path';
import { validBaseName } from '@volant/domain/git/baseName';
import { BASE_EXPECTED, BROWSE_OPEN_CODE, BROWSE_REPOSITORIES, BROWSE_STATUS, STATUS_BATCH, STATUS_EXPECTED, WORKTREE_BASE, WORKTREE_PICK, WORKTREE_SEEN, WORKTREES } from '@volant/shared/routes/worktreeRoutes';
import type { BrowseRepositories, BrowseStatusRow, WorktreeBase, WorktreePick, WorktreeRow, WorktreeSeen, WorktreesView } from '@volant/shared/routes/worktreeRoutes';
import type { WorktreeChosen } from '@volant/shared/routes/pageEvents';
import { pageClosed, scopeChanged } from '../access/pageScopes.js';
import type { ScopeRefusal, WorkItemScope } from '../access/pageScopes.js';
import { browseTarget, listedWorktree, outsideBrowser, worktreeGone } from '../access/tabsTarget.js';
import type { TabsTarget } from '../access/tabsTarget.js';
import type { PageStateQueries } from '../db/pageState.js';
import type { WorktreeUse } from '../db/work.js';
import type { Repositories } from '../git/repositories.js';
import { within } from '../git/worktreeStatus.js';
import type { WorktreeStatus } from '../git/worktreeStatus.js';
import { operationKey, record, repeated } from '../routes/operations.js';
import type { Operations } from '../routes/operations.js';
import { handleBrowseRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { RouteContext, RouteHandler, RouteReply } from '../routes/routeHandler.js';

/** How old a work item's worktree's status may be when `worktrees` answers, so pages polling together share one read. */
export const ITEM_STATUS_MS = 5_000;
/** How old a browser row's count may be. */
export const BROWSE_STATUS_MS = 30_000;
/** The newest worktrees of a work item whose status `worktrees` reads; older ones answer what was last read, with no dot, until selected. */
export const POLLED = 12;
/** How long `worktrees` and `browse/status` wait for git before answering with what they have; the rest are kept for the next ask. */
export const STATUS_WAIT_MS = 4_000;

export interface PageWorktreesDeps {
  status: Pick<WorktreeStatus, 'read' | 'cached'>;
  repositories: Pick<Repositories, 'list' | 'resolve' | 'listed' | 'repoName' | 'knownRepoName'>;
  pageState: Pick<PageStateQueries, 'worktreeView' | 'setPick' | 'setSeen' | 'setBase'>;
  operations: Operations;
  /** Runs the writes in one transaction. */
  transaction<T>(run: () => T): T;
  /** Who holds a page key for its operations (`PageScopes.signInOf`). */
  actor(key: string): string | null;
  /** Whether a page key is an open page's. */
  isPage(key: string): boolean;
  /** Each page that selected the work item now holds the pick (`PageScopes.picked`). */
  picked(workItemId: number, path: string | null): void;
  /** Tells the other pages showing the work item, but `from`, of a new pick or a worktree seen (the `worktree-pick` event). */
  chosen(workItemId: number, from: string, payload: Omit<WorktreeChosen, 'workItemId'>): void;
  /** Each worktree's newest use (`WorkQueries.workItemsAtWorktrees`). */
  workItemsAt(paths: readonly string[]): Map<string, WorktreeUse>;
  /** Opens a folder in VS Code on this computer. */
  openCode(folder: string): void | Promise<void>;
  now(): number;
}

/** A work item's worktrees for its Changes and Files tabs, and the worktree browser's repositories, as the routes answer them. */
export class PageWorktrees {
  constructor(private readonly deps: PageWorktreesDeps) {}

  /**
   * `GET worktrees`: the shown work item's worktrees in its list's order, each with its branch, count and dot. The newest {@link POLLED} and the
   * selected one are read, sharing reads under {@link ITEM_STATUS_MS} old, for at most {@link STATUS_WAIT_MS}; any other answers what was last
   * read, with no dot. A row is fresh when git shows other than what the operator last saw of it. Nothing is written.
   */
  async worktrees(scope: WorkItemScope, again = true): Promise<RouteReply<WorktreesView>> {
    const view = this.deps.pageState.worktreeView(scope.workItemId);
    const selected = scope.pick ?? scope.worktrees[0];
    const polled = new Set([...scope.worktrees.slice(0, POLLED), ...(selected === undefined ? [] : [selected])]);
    const read = await within(
      scope.worktrees.map((path) => (polled.has(path) ? this.deps.status.read(path, ITEM_STATUS_MS) : Promise.resolve(this.deps.status.cached(path)))),
      STATUS_WAIT_MS,
    );
    // Only the rows read now name their repository by git; any other names it once a read found it.
    const repos = await within(
      scope.worktrees.map((path) => (polled.has(path) ? this.deps.repositories.repoName(path) : Promise.resolve(this.deps.repositories.knownRepoName(path)))),
      STATUS_WAIT_MS,
    );
    // The page may have closed, moved to another work item, or seen its list change while git read: the answer is for the scope as it is now.
    const now = scope.follow();

    if ('status' in now) {
      return now;
    }

    if (now.worktrees.join('\n') !== scope.worktrees.join('\n') || now.workItemId !== scope.workItemId) {
      return again ? this.worktrees(now, false) : scopeChanged();
    }

    const seen = new Map([...view.seen].map(([path, stamp]) => [listedWorktree(scope, path) ?? path, stamp]));
    const rows = scope.worktrees.map((path, index): WorktreeRow => {
      const state = read[index] ?? this.deps.status.cached(path);
      const stamp = state?.stamp ?? null;

      return {
        path,
        name: basename(path.replace(/[\\/]+$/, '')),
        repo: repos[index] ?? null,
        branch: state?.branch ?? null,
        head: state?.head ?? null,
        upstream: state?.upstream ?? null,
        ahead: state?.ahead ?? null,
        behind: state?.behind ?? null,
        changed: read[index]?.changed ?? null,
        fresh: polled.has(path) && stamp !== null && stamp !== (seen.get(path) ?? null),
        session: path === scope.sessionFolder && scope.sessionId !== null,
        ...(scope.childFolders?.[path] === undefined ? {} : { child: scope.childFolders[path] }),
        stamp,
      };
    });

    return { status: 200, body: { scopeGen: scope.scopeGen, pick: scope.pick ?? null, rows } };
  }

  /**
   * `POST worktree-pick`: picks one of the work item's worktrees, keeping what git shows of it now as seen, or clears the pick; every page showing
   * the work item holds it, and the others are told. A repeated `opId` of the same sign-in answers as the first did.
   */
  async pick(scope: WorkItemScope, { opId, path }: WorktreePick): Promise<RouteReply<{ path: string | null }>> {
    const actor = this.deps.actor(scope.key);

    if (actor === null) {
      return pageClosed();
    }

    const operation = operationKey(actor, 'worktree-pick', opId, [scope.workItemId, path]);
    const earlier = repeated<{ path: string | null }>(this.deps.operations, operation);

    if (earlier !== null) {
      return earlier;
    }

    const listed = path === null ? null : listedWorktree(scope, path);

    if (path !== null && listed === undefined) {
      return worktreeGone();
    }

    const state = listed === null || listed === undefined ? null : await this.deps.status.read(listed, ITEM_STATUS_MS);
    // The page as it was asked, and the worktree as it is now: a folder that left the list while git read is not picked.
    const moved = scope.recheck();

    if (moved !== null) {
      return moved;
    }

    const now = scope.follow();

    if ('status' in now) {
      return now;
    }

    const picked = listed ?? null;

    if (picked !== null && listedWorktree(now, picked) === undefined) {
      return worktreeGone();
    }

    // A retry of the same opId that came in while git read is answered as the first, inside the write.
    let first: RouteReply<{ path: string | null }> | null = null;

    this.deps.transaction(() => {
      first = repeated<{ path: string | null }>(this.deps.operations, operation);

      if (first !== null) {
        return;
      }

      this.deps.pageState.setPick(scope.workItemId, picked);

      if (picked !== null && state?.stamp != null) {
        this.deps.pageState.setSeen(scope.workItemId, picked, state.stamp);
      }

      record(this.deps.operations, operation, { path: picked }, this.deps.now());
    });

    if (first !== null) {
      return first;
    }

    this.deps.picked(scope.workItemId, picked);
    this.deps.chosen(scope.workItemId, scope.key, { pick: picked, ...(picked !== null && state?.stamp != null ? { seen: { path: picked, stamp: state.stamp } } : {}) });
    return { status: 200, body: { path: picked } };
  }

  /**
   * `POST worktree-base`: sets the base the work item's view of one of its worktrees compares against, or clears it, for every page showing the
   * work item, and tells the others. A repeated `opId` of the same sign-in answers as the first did.
   */
  base(scope: WorkItemScope, { opId, path, base }: WorktreeBase): RouteReply<{ path: string; base: string | null }> {
    const actor = this.deps.actor(scope.key);

    if (actor === null) {
      return pageClosed();
    }

    if (base !== null && !validBaseName(base)) {
      return { status: 400, body: { error: BASE_EXPECTED } };
    }

    const operation = operationKey(actor, 'worktree-base', opId, [scope.workItemId, path, base]);
    const listed = listedWorktree(scope, path);
    let answer: RouteReply<{ path: string; base: string | null }> | null = null;

    this.deps.transaction(() => {
      answer = repeated<{ path: string; base: string | null }>(this.deps.operations, operation);

      if (answer !== null || listed === undefined) {
        return;
      }

      this.deps.pageState.setBase(scope.workItemId, listed, base);
      record(this.deps.operations, operation, { path: listed, base }, this.deps.now());
    });

    if (answer !== null) {
      return answer;
    }

    if (listed === undefined) {
      return worktreeGone();
    }

    this.deps.chosen(scope.workItemId, scope.key, { base: { path: listed, base } });
    return { status: 200, body: { path: listed, base } };
  }

  /** `POST worktree-seen`: the page showed the worktree as git showed it at `stamp`, which clears its dot on every device. */
  seen(scope: WorkItemScope, { path, stamp }: WorktreeSeen): RouteReply<{ path: string }> {
    const listed = listedWorktree(scope, path);

    if (listed === undefined) {
      return worktreeGone();
    }

    this.deps.pageState.setSeen(scope.workItemId, listed, stamp);
    this.deps.chosen(scope.workItemId, scope.key, { seen: { path: listed, stamp } });
    return { status: 200, body: { path: listed } };
  }

  /**
   * The browser's target for `wt`: a worktree of a repository in Settings, for an open page's key; 403 for any other folder. It no longer
   * holds once the page closes or a change of Settings takes the worktree out of the bound.
   */
  async target(wt: string, context: Pick<RouteContext, 'key'>): Promise<ScopeRefusal | TabsTarget> {
    const { key } = context;

    if (!this.deps.isPage(key)) {
      return pageClosed();
    }

    const folder = await this.deps.repositories.resolve(wt);

    if (folder === null) {
      return outsideBrowser();
    }

    return browseTarget(key, folder, () => (!this.deps.isPage(key) ? pageClosed() : this.deps.repositories.listed(folder) === null ? outsideBrowser() : null));
  }

  /** `GET browse/repositories`: the repositories in Settings with their worktrees, each with the work item that used it last. */
  async repositories(context: Pick<RouteContext, 'key'>): Promise<RouteReply<BrowseRepositories>> {
    const listed = await this.deps.repositories.list();

    if (!this.deps.isPage(context.key)) {
      return pageClosed();
    }

    const uses = this.deps.workItemsAt(listed.repos.flatMap((repo) => repo.worktrees.map((worktree) => worktree.path)));

    return {
      status: 200,
      body: {
        repos: listed.repos.map((repo) => ({
          name: repo.name,
          root: repo.root,
          worktrees: repo.worktrees.map((worktree) => {
            const use = uses.get(worktree.path);

            return {
              path: worktree.path,
              name: basename(worktree.path.replace(/[\\/]+$/, '')),
              branch: worktree.branch,
              head: worktree.head,
              main: worktree.main,
              locked: worktree.locked,
              ...(use === undefined ? {} : { workItem: { id: use.id, title: use.title, status: use.status } }),
            };
          }),
        })),
        errors: listed.errors,
      },
    };
  }

  /** `GET browse/status`: each named worktree's uncommitted count, read under {@link BROWSE_STATUS_MS} old; 400 for too many, 403 for one outside the bound. */
  async status(paths: string, context: Pick<RouteContext, 'key'>): Promise<RouteReply<{ rows: BrowseStatusRow[] }>> {
    const asked = paths.split('\n').filter((path) => path !== '');

    if (asked.length === 0 || asked.length > STATUS_BATCH) {
      return { status: 400, body: { error: STATUS_EXPECTED } };
    }

    const targets = await Promise.all(asked.map((path) => this.target(path, context)));
    const refused = targets.find((target): target is ScopeRefusal => !('recheck' in target));

    if (refused !== undefined) {
      return refused;
    }

    const folders = (targets as TabsTarget[]).map((target) => target.folder);
    const read = await within(
      folders.map((folder) => this.deps.status.read(folder, BROWSE_STATUS_MS)),
      STATUS_WAIT_MS,
    );
    const again = (targets as TabsTarget[]).map((target) => target.recheck()).find((why) => why !== null);

    return again ?? { status: 200, body: { rows: asked.map((path, index) => ({ path, changed: read[index]?.changed ?? null, upstream: read[index]?.upstream ?? null, ahead: read[index]?.ahead ?? null, behind: read[index]?.behind ?? null })) } };
  }

  /** `POST browse/open-code`: opens a worktree of a repository in Settings in VS Code; the route is this computer's alone. */
  async openCode(wt: string, context: Pick<RouteContext, 'key'>): Promise<RouteReply<{ done: true }>> {
    const target = await this.target(wt, context);

    if (!('recheck' in target)) {
      return target;
    }

    try {
      await this.deps.openCode(target.folder);
    } catch (error) {
      return { status: 409, body: { error: t('files.codeFailed.error', { why: error instanceof Error ? error.message : String(error) }) } };
    }

    return { status: 200, body: { done: true } };
  }
}

/** The routes of a work item's worktrees and of the worktree browser. */
export function worktreeRoutes(worktrees: PageWorktrees): RouteHandler[] {
  return [
    handleWorkItemRoute(WORKTREES, async (_input, scope) => worktrees.worktrees(scope)),
    handleWorkItemRoute(WORKTREE_PICK, async (input, scope) => worktrees.pick(scope, input)),
    handleWorkItemRoute(WORKTREE_BASE, async (input, scope) => worktrees.base(scope, input)),
    handleWorkItemRoute(WORKTREE_SEEN, async (input, scope) => worktrees.seen(scope, input)),
    handleBrowseRoute(BROWSE_REPOSITORIES, async (_input, context) => worktrees.repositories(context)),
    handleBrowseRoute(BROWSE_STATUS, async ({ paths }, context) => worktrees.status(paths, context)),
    handleBrowseRoute(BROWSE_OPEN_CODE, async ({ wt }, context) => worktrees.openCode(wt, context)),
  ];
}
