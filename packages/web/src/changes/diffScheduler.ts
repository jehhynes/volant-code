// The Changes tab's diff reads: which files' diffs are read and held for the viewer, through the
// window changesWindow.ts sets, each read against the list's range and dropped when the range, the list's row or the conversation changes.
// The viewer's component gives it the rows in view at each pump, and draws each answer it announces and a placeholder for each diff given up.
import { t } from '../language/pageTexts.js';
import { DIFF_BUDGET, evictions, MAX_IN_FLIGHT, rowKey, wantedIndexes } from './changesWindow.js';
import { read as readRoute } from '../connection/call.js';
import type { RequestDeps } from '../connection/request.js';
import type { RepositorySlice } from '../files/repository.js';
import type { ChangeRow, ChangesList, DiffData } from '@volant/shared/routes/changeRoutes';
import { errorOf, rangeQuery } from '../files/repositoryModel.js';
import type { RowContent } from '../diff/types.js';
import { listeners } from '../shell/listeners.js';
import type { PageKey } from '../connection/environment.js';

/** A file's diff as read: on its way, read, or why not. */
export type DiffEntry = { state: 'loading' } | { state: 'ok'; data: DiffData; version: string } | { state: 'error'; error: string };

/** What the Changes tab says in place of a file's diff: a binary file, one too large, pointing to VS Code on this computer's page (`local`) only, a read on its way or why it failed. */
export function diffNote(entry: DiffEntry | undefined, local = true): string | null {
  if (entry === undefined || entry.state === 'loading') {
    return t('changes.diff.reading.status');
  }

  if (entry.state === 'error') {
    return entry.error;
  }

  if (entry.data.binary) {
    return t('changes.diff.binary.note');
  }

  if (entry.data.same === true) {
    return t('changes.diff.same.note');
  }

  return entry.data.tooLarge === 'patch' || entry.data.patch === null ? t(local ? 'changes.diff.tooLargeLocal.note' : 'changes.diff.tooLarge.note') : null;
}

/**
 * The commit a list's rows compare from (`start`), with HEAD's ID for a list from HEAD, since a new commit changes what it shows; a push that
 * moves where Outgoing starts changes it too.
 */
function fromRef(list: ChangesList): string {
  return list.from === 'HEAD' || (list.from === 'base' && list.base === null) ? `HEAD ${list.head}` : list.start;
}

/** What a file's diff is read against, for the key a cached diff is kept by: the range's start, and its end when that is a commit. */
export function listRef(list: ChangesList | null): string | null {
  return list === null ? null : list.to === 'worktree' ? fromRef(list) : `${fromRef(list)}..${list.to === 'HEAD' ? list.head : list.to}`;
}

/** A short hash of text (FNV-1a), which a cache key holds in place of the text. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;

  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }

  return (hash >>> 0).toString(16);
}

/** A file's diff the Changes tab holds: what it was read for, its ETag, how many characters it holds and whether its sides were read too. */
interface CachedDiff {
  key: string;
  etag: string | null;
  content: RowContent;
  chars: number;
  hydrated: boolean;
}

export interface DiffSchedulerDeps {
  requests: RequestDeps;
  key(): PageKey | null;
  /** The repository whose list's diffs are read. */
  repository: RepositorySlice;
  /** The rows the Changes tab shows, in the list's order. */
  rows(): ChangeRow[];
  /** The files collapsed to their header, whose diffs are not read. */
  collapsed(): ReadonlySet<string>;
  /** What every diff read asks for beyond its row: what it ignores (`ws`) and whether its moved blocks are left out (`moves`). */
  query(): { ws?: string; moves?: string };
  /** Whether the page is this computer's, which can open VS Code. */
  local(): boolean;
}

/** A read answered: a row's content to draw, or null when only the view should be read for again. */
export type DiffAnswer = { readonly path: string; readonly content: RowContent } | null;

/** Reads the diffs the viewer wants, at most {@link MAX_IN_FLIGHT} at a time, and holds them within {@link DIFF_BUDGET}, the furthest given up first. */
export class DiffScheduler {
  /** Each cached file's diff, by path. */
  readonly #cached = new Map<string, CachedDiff>();
  /** The reads on their way, by path, each with the key it was asked for; a read frees its own entry however it ends. */
  readonly #inFlight = new Map<string, { key: string }>();
  /** The keys a read failed for, retried once the list is read again. */
  readonly #failed = new Set<string>();
  readonly #answered = listeners<[answer: DiffAnswer]>();

  constructor(private readonly deps: DiffSchedulerDeps) {}

  /** Drops every diff held and every read on its way, for another range or conversation. */
  clear(): void {
    this.#cached.clear();
    this.#inFlight.clear();
    this.#failed.clear();
  }

  /** A list was read: a read that failed is made again. */
  retry(): void {
    this.#failed.clear();
    this.#announce(null);
  }

  /** Runs `listener` after each read answers, and after a retry, until the returned function is called. */
  subscribe(listener: (answer: DiffAnswer) => void): () => void {
    return this.#answered.subscribe(listener);
  }

  #announce(answer: DiffAnswer): void {
    this.#answered.run(answer);
  }

  /** What is held of a file's diff, for the viewer's row. */
  content(path: string): RowContent | undefined {
    return this.#cached.get(path)?.content;
  }

  /** A file's diff as read, for a quote of its lines; null while none is held. */
  data(path: string): DiffData | null {
    const content = this.#cached.get(path)?.content;

    return content != null && 'data' in content ? content.data : null;
  }

  /** Drops the diffs held for files the list no longer has. */
  keep(paths: ReadonlySet<string>): void {
    for (const path of [...this.#cached.keys()].filter((one) => !paths.has(one))) {
      this.#cached.delete(path);
    }
  }

  /** Whether a diff held was read with the range too large to look for moved blocks. */
  movesLarge(): boolean {
    return [...this.#cached.values()].some((cached) => cached.content !== null && 'data' in cached.content && cached.content.data.movesLarge === true);
  }

  /**
   * What a cached diff was read against: the list's range, and the diffs' query; with moved code marked, every row's content too, since a
   * file's moved blocks depend on the files they came from or went to.
   */
  #ref(): string | null {
    const list = this.deps.repository.get().list;
    const ref = listRef(list);
    const { ws = '', moves = '' } = this.deps.query();
    const contents = moves === '0' ? '' : ` ${fingerprint(list?.rows.map((row) => `${row.path}\0${row.hash}`).join('\n') ?? '')}`;

    return ref === null ? null : `${ref} ${ws} ${moves}${contents}`;
  }

  /**
   * Starts the reads the rows meeting the view (`visible`, the viewer's) want, then gives up cached diffs past the budget, the furthest first;
   * gives the paths given up, which the viewer draws as placeholders.
   */
  pump(visible: { first: number; last: number } | null): string[] {
    const base = this.#ref();
    const rows = this.deps.rows();
    const collapsed = this.deps.collapsed();
    // A collapsed file shows only its header, so its diff is not read until it is expanded.
    const wanted = wantedIndexes(visible, rows.length)
      .map((index) => rows[index]!)
      .filter((row) => !collapsed.has(row.path));

    for (const row of wanted) {
      if (this.#inFlight.size >= MAX_IN_FLIGHT) {
        break;
      }

      const key = rowKey(base, row);

      if (this.#cached.get(row.path)?.key !== key && !this.#inFlight.has(row.path) && !this.#failed.has(key)) {
        void this.#read(row, key);
      }
    }

    const index = new Map(rows.map((row, at) => [row.path, at]));
    const out = evictions(
      [...this.#cached].map(([path, cached]) => ({ path, index: index.get(path) ?? -1, chars: cached.chars, hydrated: cached.hydrated })),
      // A row being read is never given up, so its answer always lands on what it holds.
      new Set([...wanted.map((row) => row.path), ...this.#inFlight.keys()]),
      visible,
      DIFF_BUDGET,
    );

    for (const path of out) {
      this.#cached.delete(path);
    }

    return out;
  }

  /** Reads one file's diff, the patch alone, sending the ETag of what is cached for it so an unchanged one answers 304. */
  async #read(row: ChangeRow, key: string): Promise<void> {
    const pageKey = this.deps.key();
    const model = this.deps.repository;
    const generation = model.get().rangeGen;

    if (pageKey === null) {
      return;
    }

    const cached = this.#cached.get(row.path);
    const wt = model.get().wt;

    if (wt === null) {
      return;
    }

    const token = { key };

    this.#inFlight.set(row.path, token);

    let next: CachedDiff | null = null;
    let failed = false;

    const answered = await readRoute(this.deps.requests, model.routes.diff, pageKey, { wt, path: row.path, sides: '0', ...rangeQuery(model.get().range, model.get().base), ...this.deps.query() }, cached?.etag ?? null);

    if ('unchanged' in answered) {
      // Only a cached diff's ETag is sent, so an unchanged answer keeps it.
      next = { ...cached!, key };
    } else if ('value' in answered) {
      const data = answered.value;
      const note = diffNote({ state: 'ok', data, version: '' }, this.deps.local());

      next = { key, etag: answered.etag, content: note === null ? { data } : data.same === true ? { note, formatting: true } : { note }, chars: data.patch?.length ?? 0, hydrated: false };
    } else {
      if (model.staleBack(answered.failed.body, generation)) {
        this.#release(row.path, token);
        return;
      }

      next = { key, etag: null, content: { note: errorOf(answered) }, chars: 0, hydrated: false };
      failed = true;
    }

    const mine = this.#release(row.path, token);

    // The range moved meanwhile (a push can move an automatic one) or another read took this path's place.
    if (generation !== model.get().rangeGen || !mine) {
      this.#announce(null);
      return;
    }

    const now = model.get().list?.rows.find((one) => one.path === row.path);

    // The list was read again meanwhile and the row changed: this answer is for content no longer shown.
    if (now === undefined || rowKey(this.#ref(), now) !== key) {
      this.#announce(null);
      return;
    }

    if (failed) {
      // A failed read shows why but holds nothing, so it is read again once the list is.
      this.#failed.add(key);
      this.#announce({ path: row.path, content: next.content });
      return;
    }

    const current = this.#cached.get(row.path);

    this.#cached.set(row.path, next);
    this.#announce(current === undefined || next.content !== current.content ? { path: row.path, content: next.content } : null);
  }

  /** Frees a read's slot unless another read took the path since; true when the slot was this read's. */
  #release(path: string, token: { key: string }): boolean {
    if (this.#inFlight.get(path) !== token) {
      return false;
    }

    this.#inFlight.delete(path);
    return true;
  }

  /** Reads a file's diff with both sides, for a region of its patch-only diff expanded; null when it cannot be read. */
  async loadSides(path: string): Promise<DiffData | null> {
    const key = this.deps.key();
    const model = this.deps.repository;
    const generation = model.get().rangeGen;

    const wt = model.get().wt;

    if (key === null || wt === null) {
      return null;
    }

    const answered = await readRoute(this.deps.requests, model.routes.diff, key, { wt, path, ...rangeQuery(model.get().range, model.get().base), ...this.deps.query() });

    if (!('value' in answered)) {
      if ('failed' in answered) {
        model.staleBack(answered.failed.body, generation);
      }

      return null;
    }

    const data = answered.value;
    const cached = this.#cached.get(path);
    const shown = cached !== undefined && 'data' in (cached.content ?? {}) ? (cached.content as { data: DiffData }).data.patch : null;

    // The file changed since its patch was read: its sides would not match, so its diff is read again instead.
    if (generation === model.get().rangeGen && cached !== undefined && data.patch !== shown) {
      cached.key = '';
      this.#announce(null);
      return null;
    }

    if (generation === model.get().rangeGen && cached !== undefined) {
      cached.chars += (data.old?.length ?? 0) + (data.new?.length ?? 0);
      cached.hydrated = true;
    }

    return data;
  }
}
