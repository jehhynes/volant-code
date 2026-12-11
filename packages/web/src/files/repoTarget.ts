// Which worktree a repository slice reads, and through which routes: a work item's chosen worktree through its work-item routes, which keep
// Viewed ticks, or a worktree in the browser through the `browse/…` routes, which keep none.
import { BROWSE_CHANGES, BROWSE_DIFF, BROWSE_FILE, BROWSE_FILE_RAW, BROWSE_SEARCH, BROWSE_STACK, BROWSE_TREE, CHANGES, DIFF, FILE, FILE_RAW, SEARCH, STACK, TREE } from '@volant/shared/routes/changeRoutes';

/** The routes a repository slice reads through, the work item's or the browser's. */
export interface RepoRoutes {
  readonly changes: typeof CHANGES;
  readonly diff: typeof DIFF;
  readonly file: typeof FILE;
  readonly fileRaw: typeof FILE_RAW;
  readonly stack: typeof STACK;
  readonly tree: typeof TREE;
  readonly search: typeof SEARCH;
  /** Whether rows show Viewed ticks, which only a work item keeps. */
  readonly ticks: boolean;
}

export const ITEM_ROUTES: RepoRoutes = { changes: CHANGES, diff: DIFF, file: FILE, fileRaw: FILE_RAW, stack: STACK, tree: TREE, search: SEARCH, ticks: true };

export const BROWSE_ROUTES: RepoRoutes = { changes: BROWSE_CHANGES, diff: BROWSE_DIFF, file: BROWSE_FILE, fileRaw: BROWSE_FILE_RAW, stack: BROWSE_STACK, tree: BROWSE_TREE, search: BROWSE_SEARCH, ticks: false };

/** A repository slice's target: a work item's worktree, or a worktree in the browser. */
export type RepoTarget = { readonly kind: 'item'; readonly workItemId: number; readonly wt: string } | { readonly kind: 'browse'; readonly wt: string };

/** The key a repository slice follows: another work item drops the tabs, another worktree only what they read. */
export const targetKey = (target: RepoTarget | null): string | null => (target === null ? null : target.kind === 'item' ? `item:${target.workItemId}:${target.wt}` : `browse:${target.wt}`);

/** The part of the key that names the work item, or the browser: a change of it resets the tabs. */
export const ownerKey = (target: RepoTarget | null): string | null => (target === null ? null : target.kind === 'item' ? `item:${target.workItemId}` : 'browse');

/** The owner part of a target's key (`targetKey`), which a tab's pane is drawn anew for: another worktree of the same owner keeps the pane. */
export const ownerOfKey = (key: string | null): string | null => (key === null ? null : key.startsWith('item:') ? key.slice(0, key.indexOf(':', 'item:'.length)) : 'browse');
