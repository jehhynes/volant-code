// A work item's worktrees, which its Changes and Files tabs choose among, and the worktree browser's repositories, with their answers.
import { COMMAND_MS, PAGE_COMMAND_PATH, READ_MS } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, integerSchema, nullOr, numberSchema, objectOf, opIdSchema, stringSchema, trueSchema, viewOf } from './schema.js';

const text = stringSchema;

/** A worktree of a work item's list, as its Repositories section and the tabs' chips show it. */
export interface WorktreeRow {
  readonly path: string;
  /** The folder's name. */
  readonly name: string;
  /** The repository's name: its main worktree's folder name. */
  readonly repo: string | null;
  /** The branch checked out, or null for a detached HEAD or before git answered. */
  readonly branch: string | null;
  /** HEAD's commit, or null before git answered. */
  readonly head: string | null;
  /** The uncommitted files, or null when git has not answered or did not in time. */
  readonly changed: number | null;
  /** What the operator last saw of the worktree is not what git shows now: the new-changes dot. */
  readonly fresh: boolean;
  /** The current session's folder, which is not one of the ticket's worktrees. */
  readonly session: boolean;
  /** HEAD and the changes as git last showed them, which `worktree-seen` names; null before git answered. */
  readonly stamp: string | null;
}

/** The `worktrees` answer: the work item's worktrees in its list's order, newest report first, and the one the operator picked. */
export interface WorktreesView {
  readonly scopeGen: number;
  readonly pick: string | null;
  readonly rows: readonly WorktreeRow[];
}

const worktreeRow = viewOf<WorktreeRow>({
  path: text,
  name: text,
  repo: nullOr(text),
  branch: nullOr(text),
  head: nullOr(text),
  changed: nullOr(numberSchema),
  fresh: booleanSchema,
  session: booleanSchema,
  stamp: nullOr(text),
});

const page = { localOnly: false, scope: 'work-item' } as const;
const browse = { localOnly: false, scope: 'browse' } as const;

/** `GET worktrees`: the shown work item's worktrees, each with its branch, uncommitted count and dot; it changes nothing. */
export const WORKTREES: Route<Record<string, never>, WorktreesView, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}worktrees`,
  input: objectOf<Record<string, never>>({}),
  response: viewOf<WorktreesView>({ scopeGen: numberSchema, pick: nullOr(text), rows: arrayOf(worktreeRow) }),
  access: page,
  timeoutMs: READ_MS,
};

export const PICK_EXPECTED = 'Expected {pageKey, scopeGen, opId, workItemId, path}, path a worktree of the work item or null.';

export interface WorktreePick {
  scopeGen: number;
  opId: string;
  workItemId: number;
  /** The worktree picked, which the tabs show until another is picked; null to follow the newest again. */
  path: string | null;
}

/**
 * `POST worktree-pick`: picks one of the shown work item's worktrees for every device, and stores what git shows of it now as seen, or with
 * null clears the pick. 409 `worktree-gone` for a path that is not one of its worktrees. A repeated `opId` answers as the first did.
 */
export const WORKTREE_PICK: Route<WorktreePick, { path: string | null }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}worktree-pick`,
  input: expecting(PICK_EXPECTED, objectOf<WorktreePick>({ scopeGen: integerSchema, opId: opIdSchema, workItemId: integerSchema, path: nullOr(text) })),
  response: objectOf<{ path: string | null }>({ path: nullOr(text) }),
  access: page,
  timeoutMs: COMMAND_MS,
};

export const SEEN_EXPECTED = 'Expected {pageKey, scopeGen, workItemId, path, stamp}.';

export interface WorktreeSeen {
  scopeGen: number;
  workItemId: number;
  path: string;
  /** The stamp of the worktree's state the page showed (`WorktreeRow.stamp`). */
  stamp: string;
}

/**
 * `POST worktree-seen`: the page showed the worktree as git showed it at `stamp`, which clears its dot for every device; a stamp that is no
 * longer git's is kept too, so newer changes keep the dot. 409 `worktree-gone` for a path that is not one of the work item's worktrees.
 */
export const WORKTREE_SEEN: Route<WorktreeSeen, { path: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}worktree-seen`,
  input: expecting(SEEN_EXPECTED, objectOf<WorktreeSeen>({ scopeGen: integerSchema, workItemId: integerSchema, path: text, stamp: text })),
  response: objectOf<{ path: string }>({ path: text }),
  access: page,
  timeoutMs: COMMAND_MS,
};

/** A worktree in the browser's list. */
export interface BrowsedWorktree {
  readonly path: string;
  readonly name: string;
  /** The branch checked out; null for a detached HEAD. */
  readonly branch: string | null;
  /** HEAD's commit. */
  readonly head: string | null;
  /** The repository's main worktree, which lists first. */
  readonly main: boolean;
  readonly locked: boolean;
  /** The work item that used it last: through its ticket's link to it, or a session that ran in it. */
  readonly workItem?: { readonly id: number; readonly title: string; readonly status: string };
}

/** A repository in Settings with its worktrees. */
export interface BrowsedRepository {
  readonly name: string;
  readonly root: string;
  readonly worktrees: readonly BrowsedWorktree[];
}

/** The `browse/repositories` answer: the repositories in Settings, in its order, and why any could not be listed. */
export interface BrowseRepositories {
  readonly repos: readonly BrowsedRepository[];
  readonly errors: readonly { readonly root: string; readonly error: string }[];
}

/** `GET browse/repositories`: the repositories in Settings with their worktrees, which `git worktree list` gives; counts come from `browse/status`. */
export const BROWSE_REPOSITORIES: Route<Record<string, never>, BrowseRepositories, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}browse/repositories`,
  input: objectOf<Record<string, never>>({}),
  response: viewOf<BrowseRepositories>({
    repos: arrayOf(
      viewOf<BrowsedRepository>({
        name: text,
        root: text,
        worktrees: arrayOf(
          viewOf<BrowsedWorktree>({
            path: text,
            name: text,
            branch: nullOr(text),
            head: nullOr(text),
            main: booleanSchema,
            locked: booleanSchema,
            workItem: absentOr(objectOf<NonNullable<BrowsedWorktree['workItem']>>({ id: integerSchema, title: text, status: text })),
          }),
        ),
      }),
    ),
    errors: arrayOf(objectOf<{ root: string; error: string }>({ root: text, error: text })),
  }),
  access: browse,
  timeoutMs: READ_MS,
};

export const STATUS_EXPECTED = 'Expected paths, worktrees of the repositories in Settings, one per line, at most 8.';

/** The most worktrees one `browse/status` reads, so its answer comes within the page's deadline. */
export const STATUS_BATCH = 8;

/** `GET browse/status?paths=<path>\n<path>…`: each worktree's uncommitted files, null where git did not answer in time. */
export const BROWSE_STATUS: Route<{ paths: string }, { rows: readonly { path: string; changed: number | null }[] }, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}browse/status`,
  input: expecting(STATUS_EXPECTED, objectOf<{ paths: string }>({ paths: text })),
  response: objectOf<{ rows: { path: string; changed: number | null }[] }>({ rows: arrayOf(objectOf<{ path: string; changed: number | null }>({ path: text, changed: nullOr(numberSchema) })) }),
  access: browse,
  timeoutMs: READ_MS,
};

/** `POST browse/open-code`: opens a worktree of a repository in Settings in VS Code on this computer. */
export const BROWSE_OPEN_CODE: Route<{ wt: string }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}browse/open-code`,
  input: objectOf<{ wt: string }>({ wt: text }),
  response: objectOf<{ done: true }>({ done: trueSchema }),
  access: { localOnly: true, scope: 'browse' },
  timeoutMs: COMMAND_MS,
};
