// The worktrees slice: the shown work item's worktrees, which its Changes and Files tabs choose among, with their counts and new-changes
// dots, the pick every device shares, and the one selected, which both tabs read. Only this module writes the slice.
import { t } from '../language/pageTexts.js';
import { call, read as readRoute } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import type { WorktreeChosen } from '@volant/shared/routes/pageEvents';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import { WORKTREE_PICK, WORKTREE_SEEN, WORKTREES } from '@volant/shared/routes/worktreeRoutes';
import type { WorktreeRow } from '@volant/shared/routes/worktreeRoutes';
import type { Store } from '../shell/store.js';
import { errorOf } from './repositoryModel.js';
import { soon } from '../shell/soon.js';
import type { PageKey } from '../connection/environment.js';

export interface Worktrees {
  /** The work item the list is for. */
  readonly for: number | null;
  /** Its worktrees as last read, in the list's order; null before the first read. */
  readonly rows: readonly WorktreeRow[] | null;
  /** The worktree picked for every device, which the tabs show while it is listed; null to show the newest. */
  readonly pick: string | null;
  readonly error: string | null;
}

export interface WorktreesDeps {
  requests: RequestDeps;
  key(): PageKey | null;
  post: Post<Answer>;
  newOp(): string;
  /** The shown work item's scope: its worktrees whose folders exist, in the list's order, and the pick as the server last sent it. */
  scope(): Pick<ScopeView, 'workItemId' | 'scopeGen' | 'worktrees' | 'pick'> | null;
  /** Whether the Changes or Files tab shows, on a page the operator can see: the list polls, and a shown worktree's dot clears, only then. */
  inView(): boolean;
  /** The selection moved. */
  selected(path: string | null): void;
  /** The worktree shown changed on disk or moved its HEAD since the tabs read it: they read it again, resolving once they have. */
  changed(): Promise<void>;
  /** Says why a pick failed. */
  fail(error: string): void;
}

/** How often the list is read while a tab shows it. */
export const WORKTREES_POLL_MS = 10_000;

/** Adds the worktrees slice to the store and gives its selectors and commands. */
export function worktrees(store: Store, deps: WorktreesDeps) {
  const slice = store.own<'worktrees', Worktrees>('worktrees', { for: null, rows: null, pick: null, error: null });
  const update = (change: Partial<Worktrees>): void => slice.set({ ...slice.get(), ...change });
  let reading: Promise<void> | null = null;
  /** A read answered for a list the scope has since replaced: it runs again once it ends. */
  let again = false;
  let reads = 0;
  /** The pick as the scope last sent it, so a scope that names another one moves the selection. */
  let scopePick: string | null = null;
  /** The work item whose list a tab's first draw asked for. */
  let askedFor: number | null = null;
  /** The worktree selected when the tabs last asked, so a move is told once. */
  let shown: string | null = null;
  /** Which came last, the scope's list or a read's rows, so the newer says which worktrees exist: a folder removed sends no scope. */
  let changes = 0;
  let scopeAt = 0;
  let rowsAt = 0;
  let scopeList = '';
  /** Bumped by each change of the pick, so a read that began before it does not undo it. */
  let pickRev = 0;
  /** A change of the worktree shown that the tabs are reading again: its dot clears only once they show it. */
  let pending: { path: string; stamp: string } | null = null;
  /** Whether a look at the worktree shown (`seeShown`) is queued or running. */
  let looking = false;

  /** The worktrees as the newest of the scope and the last read list them. */
  const listedNow = (): readonly string[] => {
    const scope = deps.scope();
    const rows = slice.get().rows;

    return rows !== null && slice.get().for === scope?.workItemId && rowsAt > scopeAt ? rows.map((row) => row.path) : (scope?.worktrees ?? []);
  };

  /** The worktree the tabs read: the pick while it is listed, else the newest, the list's first. Paths are the server's own spellings. */
  const selected = (): string | null => {
    const scope = deps.scope();
    const listed = listedNow();
    const pick = slice.get().for === scope?.workItemId ? slice.get().pick : (scope?.pick ?? null);

    return (pick === null ? undefined : listed.find((one) => one === pick)) ?? listed[0] ?? null;
  };

  const moved = (): void => {
    const now = selected();

    if (now !== shown) {
      shown = now;
      deps.selected(now);
    }
  };

  /** Clears the dot of the worktree shown, for every device, once a tab shows it on a page the operator can see. */
  const seeShown = (): void => {
    const scope = deps.scope();
    const path = selected();
    const row = path === null ? undefined : slice.get().rows?.find((one) => one.path === path);

    if (scope?.workItemId === undefined || scope.workItemId === null || row === undefined || !row.fresh || row.stamp === null) {
      return;
    }

    if ((pending !== null && pending.path === row.path && pending.stamp === row.stamp) || !deps.inView()) {
      return;
    }

    clearDot(row.path, row.stamp);
    void call(deps.post, WORKTREE_SEEN, { scopeGen: scope.scopeGen, workItemId: scope.workItemId, path: row.path, stamp: row.stamp });
  };

  const clearDot = (path: string, stamp: string): void => {
    const rows = slice.get().rows;

    if (rows?.some((one) => one.path === path && one.stamp === stamp && one.fresh) === true) {
      update({ rows: rows.map((one) => (one.path === path && one.stamp === stamp ? { ...one, fresh: false } : one)) });
    }
  };

  /** Reads the list; a read already on its way is waited for rather than doubled. */
  const read = (): Promise<void> => {
    reading ??= (async () => {
      const key = deps.key();
      const scope = deps.scope();
      const id = scope?.workItemId ?? null;
      const order = ++reads;
      const rev = pickRev;
      const since = scopeAt;

      if (key === null || id === null) {
        return;
      }

      const answered = await readRoute(deps.requests, WORKTREES, key, {});

      if (order !== reads || deps.scope()?.workItemId !== id) {
        return;
      }

      if ('value' in answered) {
        const path = selected();
        const before = slice.get().for === id ? slice.get().rows?.find((one) => one.path === path)?.stamp : undefined;

        // Rows read across a change of the scope's list are of the list before it: they are read again.
        if (since !== scopeAt) {
          again = true;
          return;
        }

        rowsAt = ++changes;

        // A pick made while the read was on its way stands.
        update({ for: id, rows: answered.value.rows, ...(rev === pickRev ? { pick: answered.value.pick } : {}), error: null });
        moved();

        const after = answered.value.rows.find((one) => one.path === selected())?.stamp;

        // The worktree shown changed since it was read: the tabs read it again, and its dot clears on a later read, once they show the change.
        if (selected() === path && path !== null && before != null && after != null && after !== before) {
          const changed = { path, stamp: after };

          pending = changed;
          void deps.changed().then(() => {
            if (pending === changed) {
              pending = null;
              seeShown();
            }
          });
        } else {
          seeShown();
        }
      } else {
        update({ error: errorOf(answered) });
      }
    })().finally(() => {
      reading = null;

      if (again) {
        again = false;
        void read();
      }
    });

    return reading;
  };

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    selected,
    read,

    /**
     * Follows the page's scope: another work item drops the list and takes the scope's pick; a scope whose list or pick changed may move the
     * selection, which is told, and is read again while a tab shows.
     */
    follow(): void {
      const scope = deps.scope();
      const id = scope?.workItemId ?? null;
      const pick = scope?.pick ?? null;

      const list = (scope?.worktrees ?? []).join('\n');

      if (id !== slice.get().for) {
        reads++;
        pickRev++;
        slice.set({ for: id, rows: null, pick, error: null });
      } else if (pick !== scopePick) {
        // The server's pick moved, as another device's did.
        pickRev++;
        update({ pick });
      }

      if (list !== scopeList) {
        scopeList = list;
        scopeAt = ++changes;
      }

      scopePick = pick;
      moved();
    },

    /**
     * A tab shows the work item: its list is read once, the poll and the scope's changes keeping it up to date after, and the worktree shown
     * has its dot cleared once the tab has drawn, since this runs while the page works out which tab shows.
     */
    shown(): void {
      const id = deps.scope()?.workItemId ?? null;

      if (id !== null && askedFor !== id) {
        askedFor = id;
        void read();
      }

      // Once per task: `inView` asks which tab shows, which runs this again, so a look queued from inside a look would queue the next without
      // end, and the page would never take the answer it waits for.
      if (!looking) {
        looking = true;
        soon(() => {
          try {
            seeShown();
          } finally {
            looking = false;
          }
        });
      }
    },

    /** A poll's turn: reads the list while a tab shows it. */
    poll(): void {
      if (deps.inView() && deps.scope()?.workItemId != null) {
        void read();
      }
    },

    /** Picks a worktree for every device, or with null follows the newest again; the tabs move at once. */
    async choose(path: string | null): Promise<void> {
      const scope = deps.scope();

      if (scope === null || scope.workItemId === null) {
        return;
      }

      const before = slice.get().pick;
      const row = path === null ? undefined : slice.get().rows?.find((one) => one.path === path);

      pickRev++;
      update({ pick: path });

      if (row?.stamp != null) {
        clearDot(row.path, row.stamp);
      }

      moved();

      const answered = await call(deps.post, WORKTREE_PICK, { scopeGen: scope.scopeGen, opId: deps.newOp(), workItemId: scope.workItemId, path });

      if ('failed' in answered) {
        if (slice.get().pick === path) {
          update({ pick: before });
          moved();
        }

        deps.fail(String(answered.failed.body['error'] ?? t('files.pickFailed.error')));
        void read();
      }
    },

    /** Another page picked a worktree or showed one: the pick and the dots follow. */
    chosenEvent(data: WorktreeChosen): void {
      if (data.workItemId !== slice.get().for) {
        return;
      }

      if (data.pick !== undefined) {
        pickRev++;
        update({ pick: data.pick });
        moved();
      }

      if (data.seen !== undefined) {
        clearDot(data.seen.path, data.seen.stamp);
      }
    },
  };
}

export type WorktreesSlice = ReturnType<typeof worktrees>;
