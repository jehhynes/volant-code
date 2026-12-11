import { REFUSAL } from '@volant/shared/routes/route';
import { pathKeyOn } from '../db/work.js';
import type { PageScope, ScopeRefusal, WorkItemScope } from './pageScopes.js';

/** Why a read names a worktree that is not one of the work item's worktrees now, as after its folder was removed (409). */
export const WORKTREE_GONE = "That worktree is no longer one of this work item's worktrees.";
/** Why a read is refused while the work item has no folder yet, before its first session or worktree (409). */
export const NO_FOLDER = 'This conversation has no folder yet.';

/** The 409 for a worktree that left the work item's list. */
export function worktreeGone(): ScopeRefusal {
  return { status: 409, body: { error: WORKTREE_GONE, code: REFUSAL.worktreeGone } };
}

/**
 * The worktree a Changes or Files read reads, as the router checked it: one of the shown work item's worktrees (`item`), or in the browser a
 * worktree of a repository in Settings (`browse`), with no work item.
 */
export interface TabsTarget {
  readonly kind: 'item' | 'browse';
  /** The page key the read came with. */
  readonly key: string;
  /** What the server's per-page caches are kept by: the page, the kind and the worktree, so the browser and a work item never share one. */
  readonly cache: string;
  /** The worktree's folder, as the list spells it. */
  readonly folder: string;
  readonly workItemId: number | null;
  /** The page's scope generation, which answers carry; 0 in the browser. */
  readonly scopeGen: number;
  /** The worktree's key for viewed ticks: its stored path, `''` for the session's own folder; null in the browser, which has no ticks. */
  readonly tickKey: string | null;
  /** The work item whose linked pull request the stack may use: only one with a single worktree, whose branch it must be; null otherwise. */
  readonly pullFor: number | null;
  /** Why the target no longer holds after an await: the page moved, the worktree left the list, or the browser's bound no longer has it. */
  recheck(): ScopeRefusal | null;
  /** The same worktree's target now, after the page's scope moved within the work item, as after a new session; why not when it cannot. */
  follow(): ScopeRefusal | TabsTarget;
}

/** The entry of `scope.worktrees` that `wt` names, compared as the store compares worktree paths; undefined for none. */
export function listedWorktree(scope: Pick<PageScope, 'worktrees'>, wt: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const key = pathKeyOn(platform);

  return scope.worktrees.find((path) => key(path) === key(wt));
}

/** The target of a work item's read of `wt`: 409 while the work item has no folder, or when `wt` is not one of its worktrees. */
export function itemTarget(scope: WorkItemScope, wt: string, platform: NodeJS.Platform = process.platform): ScopeRefusal | TabsTarget {
  if (scope.worktrees.length === 0) {
    return { status: 409, body: { error: NO_FOLDER } };
  }

  const folder = listedWorktree(scope, wt, platform);

  if (folder === undefined) {
    return worktreeGone();
  }

  return {
    kind: 'item',
    key: scope.key,
    cache: `${scope.key}\nitem\n${pathKeyOn(platform)(folder)}`,
    folder,
    workItemId: scope.workItemId,
    scopeGen: scope.scopeGen,
    tickKey: folder === scope.sessionFolder ? '' : folder,
    // Its linked pull request is the one worktree's, unless that is the session's folder standing in for a ticket's worktree that went.
    pullFor: scope.worktrees.length === 1 && (scope.sessionFolder === undefined || scope.linked === undefined) ? scope.workItemId : null,
    recheck: () => {
      const moved = scope.recheck();

      if (moved !== null) {
        return moved;
      }

      const now = scope.follow();

      return !('recheck' in now) ? now : listedWorktree(now, folder, platform) === undefined ? worktreeGone() : null;
    },
    follow: () => {
      const now = scope.follow();

      return 'recheck' in now ? itemTarget(now, folder, platform) : now;
    },
  };
}

/** Why the browser refuses a folder that is not a worktree of a repository in Settings (403). */
export const NOT_A_LISTED_WORKTREE = 'That folder is not a worktree of a repository in Settings.';

/** The 403 for a folder outside the browser's bound. */
export function outsideBrowser(): ScopeRefusal {
  return { status: 403, body: { error: NOT_A_LISTED_WORKTREE, code: REFUSAL.outOfScope } };
}

/**
 * The target of a browser read of `folder`, a worktree of a repository in Settings, for the page `key`; `still` says why it no longer holds:
 * the page closed or the folder left the bound, as after a change of Settings.
 */
export function browseTarget(key: string, folder: string, still: () => ScopeRefusal | null, platform: NodeJS.Platform = process.platform): TabsTarget {
  const target: TabsTarget = {
    kind: 'browse',
    key,
    cache: `${key}\nbrowse\n${pathKeyOn(platform)(folder)}`,
    folder,
    workItemId: null,
    scopeGen: 0,
    tickKey: null,
    pullFor: null,
    recheck: still,
    follow: () => still() ?? target,
  };

  return target;
}

/**
 * Runs a tabs read for its target, and once more for the target now when the page's scope moved while it read but the page still shows the
 * same work item and the worktree is still one of its worktrees. Why not when the target no longer holds; `drop` releases an unanswered value.
 */
export async function readInTarget<T>(target: TabsTarget, read: (target: TabsTarget) => Promise<T>, drop?: (value: T) => void): Promise<{ target: TabsTarget; value: T } | ScopeRefusal> {
  const first = await read(target);
  const moved = target.recheck();

  if (moved === null) {
    return { target, value: first };
  }

  drop?.(first);

  const now = target.follow();

  if (!('recheck' in now)) {
    return now;
  }

  const again = await read(now);
  const still = now.recheck();

  if (still !== null) {
    drop?.(again);
    return still;
  }

  return { target: now, value: again };
}
