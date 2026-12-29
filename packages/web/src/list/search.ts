// The list's search: the `search` slice, which holds the box, the filter it applied, the time range and the Done rows the server
// found before the Done list, the sources it hides, and the commands that change it. Only this module writes the slice; the list reads it through `filtered`.
import type { PageGroup, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { DONE_SEARCH } from '@volant/shared/routes/listHeaderRoutes';
import { doneSince } from '@volant/shared/list/doneBands';
import { t } from '../language/pageTexts.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Store } from '../shell/store.js';
import type { ListSlice } from './listSlice.js';
import type { DeviceStorage } from '../shell/deviceStorage.js';
import { withoutVsCode } from './listSlice.js';
import { rowKey, rowSource, savedKeys } from './listState.js';
import type { ListRow } from './listState.js';

/** The search box searches once it holds this many characters. */
export const SEARCH_MINIMUM = 3;
/** And this long after the last key. */
export const SEARCH_DELAY_MS = 250;
/** The keys of the time ranges, which limit finished work only (operator decision 2026-12-29); the first is the Done list's two weeks, which the page has, the others ask the server. */
export const RANGES = ['list.range.twoWeeks.label', 'list.range.month.label', 'list.range.threeMonths.label', 'list.range.all.label'] as const;

/** Where this device keeps the sources unchecked in the filter, as a JSON array of keys, never pruned. */
export const HIDDEN_SOURCES_KEY = 'volant.hiddenSources';
/** How many older Done rows an environment is asked for at first, and how many more Show more adds. */
export const OLDER_STEP = 100;
/** Where this device keeps the time range, an index of `RANGES`. */
export const SEARCH_RANGE_KEY = 'volant.searchRange';

/** A key without `gh`, `PR` or `#`, in lower case, so `#107` and `PR #107` name the row whose key is `gh 107`. */
export function bareKey(key: string): string {
  let bare = key.trim().toLowerCase();

  for (const prefix of ['gh ', 'pr ']) {
    if (bare.startsWith(prefix)) {
      bare = bare.slice(prefix.length).trimStart();
    }
  }

  return bare.replace(/^#+/, '');
}

/** Whether the text is a number, or a shown row's ticket key or link key, older Done rows the server found included, which the search takes at once rather than after the delay. */
export function isKey(text: string, groups: readonly PageGroup[]): boolean {
  const bare = bareKey(text);

  return (bare !== '' && /^[0-9]+$/.test(bare)) || groups.some((group) => group.rows.some((row) => bareKey(row.ticket) === bare || row.links.some((link) => bareKey(link.label) === bare)));
}

/** Whether a row's search text holds every word of the filter, ignoring case. */
export function matches(search: string, filter: string): boolean {
  const text = search.toLocaleLowerCase();

  return filter.toLocaleLowerCase().split(/\s+/).filter((word) => word !== '').every((word) => text.includes(word));
}

/** The epoch milliseconds a range searches from: a month or three months back, or 0 for all time. */
export function rangeSince(range: number, now: number): number {
  if (range >= RANGES.length - 1) {
    return 0;
  }

  // As .NET's AddMonths: a day the target month lacks becomes its last day, so March 31 less a month is February 28, not March 3.
  const since = new Date(now);
  const day = since.getDate();

  since.setDate(1);
  since.setMonth(since.getMonth() - (range === 1 ? 1 : 3));
  since.setDate(Math.min(day, new Date(since.getFullYear(), since.getMonth() + 1, 0).getDate()));
  return since.getTime();
}

/**
 * The list with the rows the server found before Done's after them, but for those a group lists, as reopened work. While a search applies,
 * only the rows that match, groups with none left out.
 */
export function filterGroups(groups: readonly PageGroup[], filter: string, older: readonly PageRow[]): PageGroup[] {
  const listed = new Set(older.length === 0 ? [] : groups.flatMap((group) => group.rows.map(rowKey)));
  const searching = filter.trim() !== '';

  return groups.flatMap((group) => {
    const all = group.key === 'done' ? [...group.rows, ...older.filter((row) => !listed.has(rowKey(row)))] : group.rows;

    if (!searching) return [all === group.rows ? group : { ...group, rows: all }];

    const rows = all.filter((row) => matches(row.search, filter));

    return rows.length === 0 ? [] : [{ ...group, rows }];
  });
}

/** The groups the list has only while they have rows. */
const ONLY_WITH_ROWS = ['blocked', 'snoozed'];

/** The list without the rows of the `hidden` sources (`rowSource`). */
export function withoutSources(groups: readonly PageGroup[], hidden: readonly string[]): PageGroup[] {
  if (hidden.length === 0) {
    return [...groups];
  }

  return groups.flatMap((group) => {
    const rows = group.rows.filter((row) => !hidden.includes(rowSource(row)));

    return rows.length === 0 && ONLY_WITH_ROWS.includes(group.key) ? [] : [{ ...group, rows }];
  });
}

/** An environment Done search asks: its address, its ID and name, whether it is the page's own, and its commands. */
export interface SearchTarget {
  readonly own: boolean;
  readonly address: string;
  readonly id: string | null;
  readonly name: string;
  /** Whether the page runs on this environment's computer. */
  readonly local: boolean;
  readonly post: Post;
}

/** The search's state: the box, what it applied, its range, and the rows the server found before the Done list. */
export interface Search {
  /** The box's text. */
  readonly query: string;
  /** The text the list is filtered by; empty for none. */
  readonly filter: string;
  /** An index of `RANGES`. */
  readonly range: number;
  readonly older: readonly ListRow[];
  /** The most older rows each environment is asked for. */
  readonly limit: number;
  /** The epoch milliseconds back to which the list has every finished row that matches; null while an environment has not said. */
  readonly through: number | null;
  /** The sources unchecked in the filter (`rowSource`). */
  readonly hiddenSources: readonly string[];
  readonly more: boolean;
  readonly pending: boolean;
  readonly error: string | null;
}

export const NO_SEARCH: Search = { query: '', filter: '', range: 0, older: [], limit: OLDER_STEP, through: null, hiddenSources: [], more: false, pending: false, error: null };

/**
 * Adds the search slice to the store; `list` gives the rows whose keys the box takes at once, read as it is typed in; `post` asks the server for
 * older Done rows, and `signal` ends the search's timer with the page. `storage` keeps the range and the unchecked sources on this device.
 */
export function listSearch(store: Store, list: Pick<ListSlice, 'get' | 'subscribe' | 'checked' | 'lookOf'>, post: Post, now: () => number, signal: AbortSignal, targets?: () => readonly SearchTarget[], storage: Pick<DeviceStorage, 'read' | 'write'> | null = null) {
  /** The environments searched: the checked projects', else the one `post` reaches. */
  const searched = (): readonly SearchTarget[] => targets?.() ?? [{ own: true, address: '', id: null, name: '', local: true, post }];
  const range = Number(storage?.read(SEARCH_RANGE_KEY));
  const slice = store.own<'search', Search>('search', { ...NO_SEARCH, range: range in RANGES ? range : 0, hiddenSources: savedKeys(storage?.read(HIDDEN_SOURCES_KEY) ?? null) ?? [] });
  const update = (change: Partial<Search>): void => slice.set({ ...slice.get(), ...change });
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Each search asked of the server, so a newer search or range drops an older answer.
  let run = 0;
  const cancelTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  signal.addEventListener('abort', cancelTimer);

  // The rows found further back name repositories as the settings did when found, so a change of `repos` asks again, and the answer to an
  // earlier ask is dropped.
  const repoSettings = (): string => {
    const header = list.get().header;

    // The environments and projects searched too: another project checked, or an environment gone or back, asks again. So does a new week, as
    // rows leave the Done list then.
    return header === null ? '' : JSON.stringify([header.repos, searched().map((one) => one.address), list.checked(), doneSince(now())]);
  };
  let named = repoSettings();
  const unsubscribe = list.subscribe(() => {
    const current = repoSettings();

    if (current === named) {
      return;
    }

    named = current;

    // An answer asked of the environments before counts for nothing; the rows found further back go, and a search reaching past the list asks again.
    run++;

    if (slice.get().older.length > 0 || slice.get().pending) {
      update({ older: [], through: null, pending: false, more: false, error: null });
    }

    void searchOlder();
  });

  signal.addEventListener('abort', unsubscribe);

  /** Asks each environment for the Done rows before the Done list, when the range reaches past it. The rows shown stay until the answers. */
  const searchOlder = async (): Promise<void> => {
    const { filter, range, limit } = slice.get();

    if (range === 0) {
      return;
    }

    const asked = ++run;

    update({ pending: true });

    const environments = searched();
    const answers = await Promise.all(environments.map((one) => call(one.post, DONE_SEARCH, { text: filter.trim(), since: rangeSince(range, now()), limit })));

    if (asked !== run) {
      return;
    }

    const before = slice.get();
    const failed = answers.flatMap((answer, at) => ('failed' in answer ? [`${environments.length > 1 ? `${environments[at]!.name}: ` : ''}${String(answer.failed.body['error'] ?? t('list.search.noAnswer.error'))}`] : []));
    // An environment of an older build says nothing of how far back it answered, and answers nothing without text.
    const outdated = answers.flatMap((answer, at) => ('value' in answer && answer.value.through === undefined ? [environments[at]!.name] : []));
    const reached = answers.map((answer) => ('value' in answer ? answer.value.through : undefined));
    // The newest of the environments' own, so the list lacks no row after it.
    const through = reached.length > 0 && reached.every((one) => one !== undefined) ? Math.max(...reached) : null;
    // Each environment's rows, another's naming it, newest first by the done time each carries.
    const rows = answers.flatMap((answer, at) => {
      const one = environments[at]!;
      const name = environments.length > 1 ? { environmentName: one.name } : {};
      // With several projects checked, each row names its project, as the list's rows do.
      const project = (row: PageRow) => (row.project === undefined || list.checked().length < 2 ? {} : { shownProject: list.lookOf(row.project) });

      // An environment that did not answer keeps the rows it gave before.
      if ('failed' in answer) return before.older.filter((row) => (row.environment ?? null) === (one.own ? null : one.address));
      return (one.local ? answer.value.rows : answer.value.rows.map(withoutVsCode)).map((row): ListRow => (one.own ? { ...row, ...name, ...project(row) } : { ...row, environment: one.address, environmentId: one.id ?? '', ...name, ...project(row) }));
    });
    const errors = [
      ...(failed.length === 0 ? [] : [t('list.search.failed.error', { why: failed.join('; ') })]),
      ...(outdated.length === 0 ? [] : [t('list.search.outdated.error', { environments: outdated.join(', ') })]),
    ];

    update({
      pending: false,
      error: errors.length === 0 ? null : errors.join(' '),
      through,
      // Rows from before `through` wait for Show more, as an environment with more rows may have some between them.
      older: environments.length > 1 ? rows.filter((row) => through === null || -(row.order?.[0] ?? 0) >= through).sort((a, b) => (a.order?.[0] ?? 0) - (b.order?.[0] ?? 0)) : rows,
      more: answers.some((answer) => ('value' in answer ? answer.value.more && answer.value.through !== undefined : before.more)),
    });
  };
  /** Sets the filter or the range, dropping the rows found for the one before, and asks the servers again. */
  const apply = (change: { filter?: string; range?: number }): void => {
    run++;
    update({ ...change, pending: false, error: null, more: false, older: [], limit: OLDER_STEP, through: null });
    void searchOlder();
  };
  const applyFilter = (text: string): void => {
    if (slice.get().filter !== text) apply({ filter: text });
  };
  /** The rows a filter chooses from: the list's and those the server found before the Done list. */
  const rows = (): readonly PageRow[] => [...list.get().groups.flatMap((group) => group.rows), ...slice.get().older];
  /**
   * The hidden sources that have rows. Without a search, none while every source with rows is hidden, so the source filter alone never empties
   * the list; a search keeps them hidden, as its rows change with its text.
   */
  const hiddenSources = (): readonly string[] => {
    const chosen = slice.get().hiddenSources;

    if (chosen.length === 0) return chosen;

    const present = new Set(rows().map(rowSource));
    const hidden = chosen.filter((source) => present.has(source));

    return hidden.length === present.size && slice.get().filter.trim() === '' ? [] : hidden;
  };
  /** Keeps the unchecked sources on this device. */
  const hide = (sources: readonly string[]): void => {
    update({ hiddenSources: sources });
    storage?.write(HIDDEN_SOURCES_KEY, JSON.stringify(sources));
  };
  /** Empties the box and the filter. Closing the filter's panel clears nothing; the text alone is not kept over a reload (operator decisions 2026-12-28). */
  const clear = (): void => {
    cancelTimer();
    update({ query: '' });
    applyFilter('');
  };

  return {
    get: (): Search => slice.get(),
    subscribe: slice.subscribe,
    rows,
    hiddenSources,
    /** The sources with work waiting on the operator. */
    waitingSources: (): ReadonlySet<string> => new Set(list.get().groups.flatMap((group) => (group.key !== 'blocked' && group.key !== 'review' ? [] : group.rows.filter((row) => row.stripe !== null).map(rowSource)))),
    /** The groups without the hidden sources' rows, whatever the search. */
    shown: (groups: readonly PageGroup[]): PageGroup[] => withoutSources(groups, hiddenSources()),
    /** Checks or unchecks a source of the filter; the last checked one stays checked. */
    toggleSource: (source: string): void => {
      const hidden = hiddenSources();
      const chosen = slice.get().hiddenSources;
      const present = new Set(rows().map(rowSource));
      // While every source with rows shows though unchecked (`hiddenSources`), those start checked; the choices for sources without rows, as
      // another project's, stay.
      const kept = hidden.length === 0 && slice.get().filter.trim() === '' ? chosen.filter((one) => !present.has(one)) : chosen;

      if (hidden.includes(source)) {
        hide(kept.filter((one) => one !== source));
      } else if (present.size - hidden.length > 1) {
        hide([...kept, source]);
      }
    },
    /** Checks the sources `keys`, or every one. */
    showSources: (keys?: readonly string[]): void => hide(keys === undefined ? [] : slice.get().hiddenSources.filter((one) => !keys.includes(one))),
    /**
     * The list to draw, with the rows the server found before the Done list: without the hidden sources' rows, and while a search applies only
     * the rows that match. `filtering` is the search's alone, so the source filter opens no collapsed group.
     */
    filtered: (groups: readonly PageGroup[]): { groups: PageGroup[]; filtering: boolean } => {
      const { filter, older } = slice.get();

      return { groups: withoutSources(filterGroups(groups, filter, older), hiddenSources()), filtering: filter.trim() !== '' };
    },
    /**
     * The box's text: searched `SEARCH_DELAY_MS` after the last key from `SEARCH_MINIMUM` characters, at once for a key of a row of the list or
     * of the rows found; shorter text shows every row.
     */
    type: (query: string): void => {
      const { groups } = list.get();

      update({ query });
      cancelTimer();

      const text = query.trim();

      if (text === '') {
        applyFilter('');
      } else if (isKey(text, [...groups, { key: 'older', title: '', glyph: '', empty: null, rows: [...slice.get().older] }])) {
        applyFilter(bareKey(text));
      } else if (text.length < SEARCH_MINIMUM) {
        applyFilter('');
      } else {
        timer = setTimeout(() => {
          timer = null;
          applyFilter(query);
        }, SEARCH_DELAY_MS);
      }
    },
    /** Empties the box and the filter. */
    clear,
    /** Shows the next older rows. */
    showMore: (): void => {
      update({ limit: slice.get().limit + OLDER_STEP });
      void searchOlder();
    },
    /** Asks again for the older rows, if any show, after a row's action may have changed or deleted one. */
    refresh: (): void => {
      if (slice.get().older.length > 0) void searchOlder();
    },
    /** Takes the range at `range` of `RANGES`, kept within them and on this device; `widen` keeps the older rows loaded. */
    setRange: (range: number, widen = false): void => {
      const next = Math.max(0, Math.min(RANGES.length - 1, range));

      if (next === slice.get().range) return;
      storage?.write(SEARCH_RANGE_KEY, String(next));
      if (widen) {
        update({ range: next });
        void searchOlder();
      } else {
        apply({ range: next });
      }
    },
  };
}

export type ListSearch = ReturnType<typeof listSearch>;
