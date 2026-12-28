import type { DatabaseSync, StatementSync } from 'node:sqlite';

/**
 * A work item's tabs on the web page: the right column's chosen tab (`status`, `console`, `browser` or `artifact:<path>`, null for the default) and
 * each artifact whose tab the operator closed, with the version it closed, so a newer version opens its tab again.
 */
export interface PageTabs {
  tab: string | null;
  closed: Array<{ path: string; updatedAt: number }>;
}

/** The `pagePrefs` entry that kept the recent folders before each project kept its own, which a project with none of its own still offers. */
const RECENT_FOLDERS = 'recentFolders';

/** The `pagePrefs` entry that keeps project `key`'s recent folders. */
export const recentFoldersPref = (key: string): string => `${RECENT_FOLDERS}:${key}`;
/** The `pagePrefs` entry that keeps whether project `key`'s work starts by itself: `1` or `0`. */
const autoStartPref = (key: string): string => `auto-start:${key}`;

/** How many folders `PageStateQueries.recentFolders` keeps. */
export const RECENT_FOLDER_COUNT = 10;

/** A text column of a row; throws naming the table and column when it holds anything else. */
function text(table: string, row: Record<string, unknown>, column: string): string {
  const value = row[column];

  if (typeof value !== 'string') {
    throw new Error(`${/^[aeiou]/.test(table) ? 'An' : 'A'} ${table} row's ${column} is not text.`);
  }

  return value;
}

/** Reads a `pageTabs` row; throws naming the column when it does not hold tabs. A closed list that is not JSON of closed tabs reads as none. */
export function decodePageTabs(row: Record<string, unknown>): PageTabs {
  const tab = row['tab'] === null ? null : text('pageTabs', row, 'tab');
  const stored = text('pageTabs', row, 'closed');
  let closed: PageTabs['closed'] = [];

  try {
    const read: unknown = JSON.parse(stored);

    closed = Array.isArray(read) ? read.filter((one): one is { path: string; updatedAt: number } => typeof one?.path === 'string' && typeof one?.updatedAt === 'number') : [];
  } catch {
    // A column no reader wrote counts as none closed.
  }

  return { tab, closed };
}

/** Reads a `viewedFiles` row as its path and the content hash it was ticked at; throws naming the column that is not text. */
export function decodeViewedFile(row: Record<string, unknown>): [path: string, hash: string] {
  return [text('viewedFiles', row, 'path'), text('viewedFiles', row, 'hash')];
}

/** A range's grouping by intent as stored: the model's raw answer, each class's block hashes, and who answered when, with which prompt. */
export interface StoredGrouping {
  at: number;
  model: string;
  prompt: string;
  classes: Record<string, string[]>;
  answer: unknown;
}

/** How many groupings each work item keeps per worktree; the oldest go. */
const GROUPINGS_KEPT = 20;

/** A work item's choice among its worktrees and what the operator last saw of each (`worktreeViews`). */
export interface WorktreeView {
  /** The worktree the operator picked, by its path in the work item's list; null while the view follows the newest. */
  pick: string | null;
  /** Each worktree's status stamp when the operator last saw it, by its path. */
  seen: Map<string, string>;
  /** The base each worktree's view compares against in place of the repository's, by its path. */
  bases: Map<string, string>;
}

/** Reads `worktreeViews` rows as a work item's pick and seen stamps; throws naming the column that does not hold its value. */
export function decodeWorktreeView(rows: readonly Record<string, unknown>[]): WorktreeView {
  const view: WorktreeView = { pick: null, seen: new Map(), bases: new Map() };

  for (const row of rows) {
    const path = text('worktreeViews', row, 'path');

    if (row['picked'] === 1) {
      view.pick = path;
    }

    if (row['seenStamp'] !== null) {
      view.seen.set(path, text('worktreeViews', row, 'seenStamp'));
    }

    if (row['baseOverride'] != null) {
      view.bases.set(path, text('worktreeViews', row, 'baseOverride'));
    }
  }

  return view;
}

/** Reads an `explorerFolders` row as its folder's path; throws naming the column that is not text. */
export function decodeExplorerFolder(row: Record<string, unknown>): string {
  return text('explorerFolders', row, 'path');
}

/** Reads a `pagePrefs` row as its value; throws naming the column that is not text. */
export function decodePagePref(row: Record<string, unknown>): string {
  return text('pagePrefs', row, 'value');
}

/**
 * The web page's state kept for every device: each work item's tabs, viewed ticks and choice among its worktrees, the page's choices, the
 * recent folders among them, and the ignored folders Explore learned, in the `pageTabs`, `viewedFiles`, `worktreeViews`, `pagePrefs` and
 * `explorerFolders` tables.
 */
export class PageStateQueries {
  readonly #workItem: StatementSync;
  readonly #tabs: StatementSync;
  readonly #saveTabs: StatementSync;
  readonly #viewed: StatementSync;
  readonly #tickViewed: StatementSync;
  readonly #clearViewed: StatementSync;
  readonly #pref: StatementSync;
  readonly #savePref: StatementSync;
  readonly #dropPref: StatementSync;
  readonly #explorerFolders: StatementSync;
  readonly #addExplorerFolder: StatementSync;
  readonly #worktreeView: StatementSync;
  readonly #unpick: StatementSync;
  readonly #pick: StatementSync;
  readonly #see: StatementSync;
  readonly #setBase: StatementSync;
  readonly #grouping: StatementSync;
  readonly #saveGrouping: StatementSync;
  readonly #pruneGroupings: StatementSync;

  constructor(db: DatabaseSync) {
    this.#workItem = db.prepare('SELECT 1 FROM workItems WHERE id = ?');
    this.#tabs = db.prepare('SELECT tab, closed FROM pageTabs WHERE workItemId = ?');
    this.#saveTabs = db.prepare('INSERT INTO pageTabs (workItemId, tab, closed) VALUES (?, ?, ?) ON CONFLICT (workItemId) DO UPDATE SET tab = excluded.tab, closed = excluded.closed');
    this.#viewed = db.prepare('SELECT path, hash FROM viewedFiles WHERE workItemId = ? AND worktree = ? AND range = ?');
    this.#tickViewed = db.prepare(
      'INSERT INTO viewedFiles (workItemId, worktree, range, path, hash, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (workItemId, worktree, range, path) DO UPDATE SET hash = excluded.hash, at = excluded.at',
    );
    this.#clearViewed = db.prepare('DELETE FROM viewedFiles WHERE workItemId = ? AND worktree = ? AND range = ? AND path = ?');
    this.#pref = db.prepare('SELECT value FROM pagePrefs WHERE name = ?');
    this.#savePref = db.prepare('INSERT INTO pagePrefs (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value');
    this.#dropPref = db.prepare('DELETE FROM pagePrefs WHERE name = ?');
    this.#explorerFolders = db.prepare('SELECT path FROM explorerFolders WHERE root = ? ORDER BY path');
    this.#addExplorerFolder = db.prepare('INSERT INTO explorerFolders (root, path, at) VALUES (?, ?, ?) ON CONFLICT (root, path) DO NOTHING');
    this.#worktreeView = db.prepare('SELECT path, picked, seenStamp, baseOverride FROM worktreeViews WHERE workItemId = ? ORDER BY path');
    this.#unpick = db.prepare('UPDATE worktreeViews SET picked = 0 WHERE workItemId = ? AND picked = 1');
    this.#pick = db.prepare('INSERT INTO worktreeViews (workItemId, path, picked) VALUES (?, ?, 1) ON CONFLICT (workItemId, path) DO UPDATE SET picked = 1');
    this.#see = db.prepare('INSERT INTO worktreeViews (workItemId, path, seenStamp) VALUES (?, ?, ?) ON CONFLICT (workItemId, path) DO UPDATE SET seenStamp = excluded.seenStamp');
    this.#grouping = db.prepare('SELECT at, model, prompt, classes, answer FROM changeIntents WHERE workItemId = ? AND worktree = ? AND range = ?');
    this.#saveGrouping = db.prepare(
      'INSERT INTO changeIntents (workItemId, worktree, range, at, model, prompt, classes, answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workItemId, worktree, range) DO UPDATE SET at = excluded.at, model = excluded.model, prompt = excluded.prompt, classes = excluded.classes, answer = excluded.answer',
    );
    this.#pruneGroupings = db.prepare(`DELETE FROM changeIntents WHERE workItemId = ?1 AND worktree = ?2 AND range NOT IN (SELECT range FROM changeIntents WHERE workItemId = ?1 AND worktree = ?2 ORDER BY at DESC LIMIT ${GROUPINGS_KEPT})`);
    this.#setBase = db.prepare('INSERT INTO worktreeViews (workItemId, path, baseOverride) VALUES (?, ?, ?) ON CONFLICT (workItemId, path) DO UPDATE SET baseOverride = excluded.baseOverride');
  }

  /** A work item's tabs on the web page, or null before any was chosen. */
  pageTabs(workItemId: number): PageTabs | null {
    const row = this.#tabs.get(workItemId);

    return row === undefined ? null : decodePageTabs(row);
  }

  /** Keeps a work item's tabs; none for a work item no longer stored, whose tabs went with it. */
  setPageTabs(workItemId: number, tabs: PageTabs): void {
    if (this.#workItem.get(workItemId) !== undefined) {
      this.#saveTabs.run(workItemId, tabs.tab, JSON.stringify(tabs.closed));
    }
  }

  /**
   * A work item's viewed ticks in one of its worktrees and one range: each ticked file's path and the content hash it was ticked at. The worktree
   * is one of its ticket's stored worktrees by its stored path, or `''` for the session's own folder; the empty range is the changes to disk.
   */
  viewedFiles(workItemId: number, worktree: string, range = ''): Map<string, string> {
    return new Map(this.#viewed.all(workItemId, worktree, range).map(decodeViewedFile));
  }

  /** Ticks a changed file viewed at a content hash in a worktree and range, or clears its tick with null; no tick for a work item no longer stored. */
  setViewedFile(workItemId: number, worktree: string, path: string, hash: string | null, at: number, range = ''): void {
    if (hash === null) {
      this.#clearViewed.run(workItemId, worktree, range, path);
    } else if (this.#workItem.get(workItemId) !== undefined) {
      this.#tickViewed.run(workItemId, worktree, range, path, hash, at);
    }
  }

  /** A work item's pick among its worktrees and the stamps the operator last saw; no pick and nothing seen before either was written. */
  worktreeView(workItemId: number): WorktreeView {
    return decodeWorktreeView(this.#worktreeView.all(workItemId));
  }

  /**
   * Picks a worktree of a work item for every device, replacing an earlier pick, or with null clears the pick so the view follows the newest;
   * nothing for a work item no longer stored. The caller's transaction holds both writes together.
   */
  setPick(workItemId: number, path: string | null): void {
    if (this.#workItem.get(workItemId) === undefined) {
      return;
    }

    this.#unpick.run(workItemId);

    if (path !== null) {
      this.#pick.run(workItemId, path);
    }
  }

  /** Keeps the status stamp of a worktree of a work item as the operator saw it; nothing for a work item no longer stored. */
  setSeen(workItemId: number, path: string, stamp: string): void {
    if (this.#workItem.get(workItemId) !== undefined) {
      this.#see.run(workItemId, path, stamp);
    }
  }

  /** Sets the base a work item's view of a worktree compares against, or with null returns it to the repository's; nothing for a work item no longer stored. */
  setBase(workItemId: number, path: string, base: string | null): void {
    if (this.#workItem.get(workItemId) !== undefined) {
      this.#setBase.run(workItemId, path, base);
    }
  }

  /** A choice of the web page that holds for every work item, or null when none was made. */
  pagePref(name: string): string | null {
    const row = this.#pref.get(name);

    return row === undefined ? null : decodePagePref(row);
  }

  setPagePref(name: string, value: string): void {
    this.#savePref.run(name, value);
  }

  /** Forgets a choice, so the default holds again. */
  dropPagePref(name: string): void {
    this.#dropPref.run(name);
  }

  /** The folders new work of project `key` was last created in, newest first, which the New session form offers for that project. */
  recentFolders(key: string): string[] {
    try {
      const kept = JSON.parse(this.pagePref(recentFoldersPref(key)) ?? '[]') as unknown;

      return Array.isArray(kept) ? kept.filter((one): one is string => typeof one === 'string' && one !== '') : [];
    } catch {
      return [];
    }
  }

  /** Puts `folders` first in project `key`'s recent folders, in order, each once by `same`, keeping `RECENT_FOLDER_COUNT`. */
  rememberFolders(key: string, folders: readonly string[], same: (a: string, b: string) => boolean): void {
    const kept: string[] = [];

    for (const folder of [...folders, ...this.recentFolders(key)]) {
      if (folder !== '' && !kept.some((one) => same(one, folder))) {
        kept.push(folder);
      }
    }

    this.setPagePref(recentFoldersPref(key), JSON.stringify(kept.slice(0, RECENT_FOLDER_COUNT)));
  }

  /** Moves project `from`'s recent folders to `to`, as Rename key does, replacing any `to` kept from a removed project of that key. */
  moveRecentFolders(from: string, to: string): void {
    const kept = this.pagePref(recentFoldersPref(from));

    if (kept === null) {
      this.#dropPref.run(recentFoldersPref(to));
    } else {
      this.setPagePref(recentFoldersPref(to), kept);
      this.#dropPref.run(recentFoldersPref(from));
    }
  }

  /**
   * Whether project `key`'s work from triage or a schedule starts by itself while `sessions.autoStart` is on; on until it is turned off. It is this
   * environment's own choice, kept here and not in settings.json, which environments can share (operator decision 2026-12-27).
   */
  autoStart(key: string): boolean {
    return this.pagePref(autoStartPref(key)) !== '0';
  }

  setAutoStart(key: string, on: boolean): void {
    this.setPagePref(autoStartPref(key), on ? '1' : '0');
  }

  /** Copies the auto-start an earlier version kept in settings.json for each of `projects`, unless one is kept here already. */
  importAutoStart(projects: Readonly<Record<string, { autoStart?: boolean }>>): void {
    for (const [key, { autoStart }] of Object.entries(projects)) {
      if (autoStart !== undefined && this.pagePref(autoStartPref(key)) === null) {
        this.setAutoStart(key, autoStart);
      }
    }
  }

  /** Moves project `from`'s auto-start to `to`, as Rename key does, replacing any `to` kept from a removed project of that key. */
  moveAutoStart(from: string, to: string): void {
    const kept = this.pagePref(autoStartPref(from));

    this.dropAutoStart(from);
    if (kept === null) this.dropAutoStart(to);
    else this.setPagePref(autoStartPref(to), kept);
  }

  /** Forgets project `key`'s auto-start, as Remove project does. */
  dropAutoStart(key: string): void {
    this.#dropPref.run(autoStartPref(key));
  }

  /** The folders git ignores that Explore shows in the worktree at `root`, a real path, because an artifact tag named a file in them. */
  explorerFolders(root: string): string[] {
    return this.#explorerFolders.all(root).map(decodeExplorerFolder);
  }

  /** Keeps a folder of the worktree at `root` for Explore to show; whether it was new. */
  addExplorerFolder(root: string, path: string, at: number): boolean {
    return Number(this.#addExplorerFolder.run(root, path, at).changes) > 0;
  }

  /** A work item's grouping of a range in a worktree, or null; a row no reader can parse reads as none. */
  grouping(workItemId: number, worktree: string, range: string): StoredGrouping | null {
    const row = this.#grouping.get(workItemId, worktree, range);

    try {
      return row === undefined ? null : { at: Number(row['at']), model: text('changeIntents', row, 'model'), prompt: text('changeIntents', row, 'prompt'), classes: JSON.parse(text('changeIntents', row, 'classes')), answer: JSON.parse(text('changeIntents', row, 'answer')) };
    } catch {
      return null;
    }
  }

  /** Keeps a range's grouping, replacing the one before, and the newest {@link GROUPINGS_KEPT} per worktree; none for a work item no longer stored. */
  setGrouping(workItemId: number, worktree: string, range: string, grouping: StoredGrouping): void {
    if (this.#workItem.get(workItemId) !== undefined) {
      this.#saveGrouping.run(workItemId, worktree, range, grouping.at, grouping.model, grouping.prompt, JSON.stringify(grouping.classes), JSON.stringify(grouping.answer));
      this.#pruneGroupings.run(workItemId, worktree);
    }
  }
}
