// Server, from the icon strip, More actions or a notice's Review: the `held` slice, which holds whether it is open, the page it shows and what
// Sessions lists and asks, its commands, and Server's navigation, heads and pages.
// Only this module writes the slice.
import type { ComponentChild, VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { HeldView } from '@volant/shared/routes/heldRoutes';
import { HELD_LIST, HELD_STOP } from '@volant/shared/routes/heldRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import { LogViewer, type LogViewerProps } from '../log/logViewer.js';
import type { Store } from '../shell/store.js';
import { isPhone } from '../shell/layout.js';
import { SideNav, SideNavEntry } from '../shell/sideNav.js';
import { showToast } from '../shell/toast.js';
import { WorkItemIcon } from '../shell/workItemIcon.js';

/** A row of Server's Sessions table, as the server lists it. */
export type HeldRow = Readonly<HeldView>;

/** Server's own pages, in its navigation's order; the plugins' pages follow them. */
const PAGES = [
  { page: 'sessions', label: 'Sessions' },
  { page: 'log', label: 'Server log' },
] as const;

/** A plugin's page in Server's navigation (pluginPages.tsx `serverPageParts`): its entry's label, and what it draws for the picked environment. */
export interface PluginServerPage {
  readonly page: `plugin:${string}`;
  readonly label: string;
  draw(address: string): ComponentChild;
}

export type ServerPage = (typeof PAGES)[number]['page'] | PluginServerPage['page'];

/** Server's pages: its own, then the plugins'. */
const pagesOf = (plugins: readonly PluginServerPage[]): ReadonlyArray<{ readonly page: ServerPage; readonly label: string }> => [...PAGES, ...plugins];

/**
 * What Server holds: whether it is open, the page it shows, whether a phone shows its navigation or that page, the rows (null while they load),
 * the Stop awaiting confirmation, and the failure of the last read and Stop; a Stop that worked says so in the toast.
 */
interface Held {
  readonly open: boolean;
  readonly page: ServerPage;
  readonly drill: 'nav' | 'page';
  readonly rows: readonly HeldRow[] | null;
  readonly busy: boolean;
  readonly listError: string | null;
  readonly error: string | null;
  readonly stopping: HeldRow | null;
}

const CLOSED: Held = { open: false, page: 'sessions', drill: 'nav', rows: null, busy: false, listError: null, error: null, stopping: null };
const LOADING: Held = { ...CLOSED, open: true };

/** How long after a read Server reads the list again while no Stop waits to be confirmed. */
const HELD_REFRESH_MS = 5000;

export type SortColumn = 'item' | 'state' | 'memory' | 'idle' | 'clients' | 'cwd' | 'session' | 'nativeSessionId';
export type SortDirection = 'asc' | 'desc';

const MEMORY_UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  kib: 1024,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
};

/** Parses a formatted memory string (such as `128 MB` or `1.5 GB`) to bytes, or `-1` when absent or unparseable. */
export function parseMemoryBytes(value: string): number {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(b|kb|kib|mb|mib|gb|gib|tb|tib)\s*$/i.exec(value);

  if (match === null) return -1;

  const amount = Number(match[1]);
  const unit = MEMORY_UNITS[match[2]!.toLowerCase()];

  return Number.isFinite(amount) && unit !== undefined ? amount * unit : -1;
}

const IDLE_UNITS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
};

/** Parses a formatted idle duration (such as `0m`, `2h 5m`, or `1d 3h`) to seconds, or `-1` when absent or unparseable. */
export function parseIdleSeconds(value: string): number {
  const trimmed = value.trim();

  if (trimmed === '' || trimmed === '-') return -1;

  const parts = trimmed.split(/\s+/);
  let total = 0;

  for (const part of parts) {
    const match = /^(\d+)([smhd])$/i.exec(part);

    if (match === null) return -1;

    const unit = IDLE_UNITS[match[2]!.toLowerCase()];

    if (unit === undefined) return -1;
    total += Number(match[1]) * unit;
  }

  return total;
}

/** Sorts the Sessions table's rows by `column` and `direction`, using numeric order for memory, idle duration, and terminal count. */
export function sortHeldRows(rows: readonly HeldRow[], column: SortColumn, direction: SortDirection): HeldRow[] {
  const factor = direction === 'asc' ? 1 : -1;

  return [...rows].sort((left, right) => {
    let diff: number;

    if (column === 'memory') {
      diff = parseMemoryBytes(left.memory) - parseMemoryBytes(right.memory);
    } else if (column === 'idle') {
      diff = parseIdleSeconds(left.idle) - parseIdleSeconds(right.idle);
    } else if (column === 'clients') {
      diff = left.clients - right.clients;
    } else {
      diff = left[column].localeCompare(right[column], undefined, { sensitivity: 'base', numeric: true });
    }

    return diff * factor;
  });
}

/** The rows in their order, each child session's row moved under its parent's row when that is listed. */
export function nestHeldRows(rows: readonly HeldRow[]): HeldRow[] {
  const listed = new Set(rows.map((row) => row.session));
  const childrenOf = (id: string) => rows.filter((row) => row.parent?.id === id);

  return rows.filter((row) => row.parent === undefined || !listed.has(row.parent.id)).flatMap((row) => [row, ...childrenOf(row.session)]);
}

/** Lifecycle callbacks when Server opens or shows a page, and when it closes. */
export interface HeldHooks {
  onShow?: () => void;
  onClose?: (restoreFocus: boolean) => void;
}

/** Adds the held slice to the store; `signal` ends its timer with the page, and `hooks` run when Server opens or closes. */
export function heldSessions(store: Store, post: Post, signal: AbortSignal, hooks?: HeldHooks) {
  const slice = store.own<'held', Held>('held', CLOSED);
  const update = (change: Partial<Held>): void => slice.set({ ...slice.get(), ...change });
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Each opening of Server, so an answer for one closed since changes nothing.
  let sheet = 0;
  // Each read of the list, so a read that a Stop or a later read overtook is asked again.
  let read = 0;
  let refreshing: number | null = null;
  const stopTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const live = (opened: number): boolean => !signal.aborted && opened === sheet && slice.get().open;

  signal.addEventListener('abort', stopTimer);

  const refresh = async (): Promise<void> => {
    const opened = sheet;

    if (slice.get().busy || refreshing === opened || !live(opened) || slice.get().page !== 'sessions') return;
    stopTimer();
    refreshing = opened;

    const asked = ++read;
    const answer = await call(post, HELD_LIST, {});

    if (refreshing === opened) refreshing = null;
    if (!live(opened) || slice.get().page !== 'sessions') return;

    if (asked !== read) {
      void refresh();
      return;
    }

    update('value' in answer ? { rows: answer.value.held, listError: null } : { listError: String(answer.failed.body['error'] ?? 'Open sessions could not be listed.') });
    timer = setTimeout(() => {
      if (slice.get().stopping === null && slice.get().page === 'sessions') void refresh();
    }, HELD_REFRESH_MS);
  };

  /** Opens Server on `page`; with none, on Sessions, which a phone shows under Server's navigation. */
  const open = (page?: ServerPage): void => {
    sheet++;
    refreshing = null;
    stopTimer();
    slice.set({ ...LOADING, page: page ?? 'sessions', drill: page === undefined ? 'nav' : 'page' });
    hooks?.onShow?.();
    if (slice.get().page === 'sessions') void refresh();
  };

  const show = (page: ServerPage): void => {
    const current = slice.get();

    if (!current.open) return;

    if (current.page === page) {
      update({ drill: 'page' });
    } else if (page === 'sessions') {
      update({ page, drill: 'page' });
      void refresh();
    } else {
      stopTimer();
      update({ page, drill: 'page', stopping: null });
    }

    hooks?.onShow?.();
  };

  const close = (restoreFocus = false): void => {
    if (!slice.get().open) return;
    stopTimer();
    slice.set(CLOSED);
    hooks?.onClose?.(restoreFocus);
  };

  return {
    get: (): Held => slice.get(),
    isOpen: (): boolean => slice.get().open,
    subscribe: slice.subscribe,
    open,
    /** Shows a page, on a phone in the navigation's place; the sessions are read only while Sessions is the page. */
    show,
    /** Whether a phone's Back goes from the page to Server's navigation before it closes Server; outside a phone both show. */
    canBack: (): boolean => isPhone() && slice.get().open && slice.get().drill === 'page',
    /** A phone's Back from a page: Server's navigation shows, the page's entry focused. */
    back: (): void => {
      if (slice.get().drill !== 'page') return;
      update({ drill: 'nav' });
      hooks?.onShow?.();
    },
    /** Closes Server and stops auto-refresh; pass `restoreFocus = true` when closed directly rather than by opening another item. */
    close,
    /** Shows Sessions in place of a plugin's page that no plugin adds any longer (`pages`), keeping a phone's page or navigation. */
    keep: (pages: readonly ServerPage[]): void => {
      const { open: shown, page } = slice.get();

      if (!shown || !page.startsWith('plugin:') || pages.includes(page)) return;
      update({ page: 'sessions', stopping: null });
      void refresh();
    },
    /** Toggles Server open or closed. */
    toggle: (): void => {
      if (slice.get().open) {
        close(true);
      } else {
        open();
      }
    },
    /** Refresh: reads the list again, clearing a Stop's refusal. */
    refresh: (): void => {
      update({ error: null });
      void refresh();
    },
    /** A row's Stop, which asks first. */
    ask: (row: HeldRow): void => {
      if (!slice.get().busy) update({ stopping: row });
    },
    /** Cancel takes the question away and reads the list again. */
    cancel: (): void => {
      update({ stopping: null });
      void refresh();
    },
    /**
     * Another environment chosen: nothing of the one before shows or answers, its rows, Stop question and reads dropped, and the list is read
     * from the one chosen.
     */
    reset: (): void => {
      if (!slice.get().open) return;
      sheet++;
      refreshing = null;
      stopTimer();
      update({ rows: null, busy: false, listError: null, error: null, stopping: null });
      void refresh();
    },
    /** Stop confirmed: the server ends the session's process; the outcome shows, then the list is read again. */
    stop: async (): Promise<void> => {
      const opened = sheet;
      const { busy, stopping } = slice.get();

      if (busy || stopping === null || !live(opened)) return;

      read++;
      update({ busy: true, error: null });

      const answer = await call(post, HELD_STOP, { id: stopping.session });

      if (!live(opened)) return;

      update({ busy: false, stopping: null, error: 'failed' in answer ? String(answer.failed.body['error'] ?? 'The server did not answer.') : null });
      if ('value' in answer) showToast(`Stopped open session ${stopping.session}.`, 'default');
      await refresh();
    },
  };
}

export type HeldSessions = ReturnType<typeof heldSessions>;

const COLUMNS: ReadonlyArray<{ readonly key: SortColumn; readonly label: string; readonly numeric?: boolean }> = [
  { key: 'item', label: 'Work item' },
  { key: 'state', label: 'State' },
  { key: 'memory', label: 'Memory', numeric: true },
  { key: 'idle', label: 'Idle', numeric: true },
  { key: 'clients', label: 'Terminals', numeric: true },
  { key: 'cwd', label: 'Folder' },
  { key: 'session', label: 'Volant Code ID' },
  { key: 'nativeSessionId', label: 'Agent ID' },
];

/** Server's head in the list's column: its title. It has no Back: the bottom bar's Work, or the icon strip outside a phone, leads back. */
export function ServerSideHead(): VNode {
  return (
    <div class="settings-head">
      <h1 class="settings-title server-title">Server</h1>
    </div>
  );
}

/** Server's navigation in the list's column, Settings' own (sideNav.tsx). */
export function ServerNav({ held, plugins = [] }: { held: HeldSessions; plugins?: readonly PluginServerPage[] }): VNode {
  const state = held.get();

  return (
    <SideNav label="Server pages">
      <div class="settings-nav-list">
        {pagesOf(plugins).map(({ page, label }) => (
          <SideNavEntry current={state.page === page} data={{ 'data-page': page }} onClick={() => held.show(page)}>
            <span class="settings-nav-label">{label}</span>
          </SideNavEntry>
        ))}
      </div>
    </SideNav>
  );
}

/**
 * The page's bar in the main column: on a phone Back to Server's navigation, the page's name, Sessions' or Server log's environment picker
 * (`pickers`) at its end, and on Sessions Refresh after it. A plugin's page has no picker.
 */
export function ServerHead({ held, plugins = [], pickers = {} }: { held: HeldSessions; plugins?: readonly PluginServerPage[]; pickers?: { readonly sessions?: ComponentChild; readonly log?: ComponentChild } }): VNode {
  const state = held.get();
  const picker = state.page === 'sessions' || state.page === 'log' ? pickers[state.page] : null;

  return (
    <div class="settings-head settings-main-head">
      <button type="button" class="icon settings-back" aria-label="Server" data-tip="Server" onClick={() => held.back()}>
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      <h2 class="settings-title">{pagesOf(plugins).find(({ page }) => page === state.page)?.label ?? PAGES[0].label}</h2>
      {picker}
      {state.page !== 'sessions' ? null : (
        <button type="button" class="icon server-refresh" data-action="list-held-refresh" data-tip="Refresh" aria-label="Refresh" disabled={state.busy} onClick={() => held.refresh()}>
          <span class={`codicon codicon-refresh${state.busy ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>
        </button>
      )}
    </div>
  );
}

/**
 * Server's page: Sessions, with the environment's load line (`load`), the sortable table and Stop's confirmation, the server log, or a plugin's
 * page for the picked environment (`address`).
 */
export function ServerPane({ held, load = null, fetch: read, onOpenWorkItem, phone = false, sheet, plugins = [], address = '' }: { held: HeldSessions; load?: ComponentChild; fetch: typeof fetch; onOpenWorkItem(workItemId: number): void; plugins?: readonly PluginServerPage[]; address?: string } & Pick<LogViewerProps, 'phone' | 'sheet'>): VNode {
  const state = held.get();
  const plugin = plugins.find(({ page }) => page === state.page);
  const stopping = state.stopping;
  const cancel = useRef<HTMLButtonElement>(null);
  const [sort, setSort] = useState<{ column: SortColumn; direction: SortDirection } | null>(null);

  // The Stop confirmation takes focus as it shows.
  useLayoutEffect(() => {
    if (stopping !== null) cancel.current?.focus();
  }, [stopping]);

  const toggleSort = (column: SortColumn): void => {
    setSort((current) => (current !== null && current.column === column ? { column, direction: current.direction === 'asc' ? 'desc' : 'asc' } : { column, direction: 'asc' }));
  };

  const rows = state.rows === null ? null : nestHeldRows(sort === null ? state.rows : sortHeldRows(state.rows, sort.column, sort.direction));

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && stopping !== null && !event.defaultPrevented) {
      event.preventDefault();
      held.cancel();
    }
  };

  return (
    <div class={`task-manager${state.page === 'log' ? ' log-active' : ''}`} onKeyDown={onKeyDown}>
      {plugin !== undefined ? (
        <div class="server-plugin-page" data-page={plugin.page}>
          {plugin.draw(address)}
        </div>
      ) : state.page === 'log' ? (
        // Keyed by its environment, so its log reads anew from another.
        <LogViewer key={address} fetch={read} phone={phone} sheet={sheet} />
      ) : (
        <>
          {load}
          {state.error === null ? null : (
            <p class="dialog-error" role="alert">
              {state.error}
            </p>
          )}
          {state.listError === null ? null : (
            <p class="dialog-error" role="alert">
              {state.listError}
            </p>
          )}
          {stopping === null ? null : (
            <div class="held-confirm" role="group" aria-label="Confirm Stop">
              <h3 class="dialog-title">{stopping.orphan ? `Stop open session ${stopping.session}?` : `Stop the open session of ${stopping.item}?`}</h3>
              <p class="dialog-detail">{`Session ${stopping.session} in ${stopping.cwd}. Its process ends and anything it is doing stops.`}</p>
              <div class="dialog-buttons">
                <button ref={cancel} type="button" class="dialog-button" data-action="list-held-cancel" disabled={state.busy} onClick={() => held.cancel()}>
                  Cancel
                </button>
                <button type="button" class="dialog-button primary danger" data-action="list-held-confirm" disabled={state.busy} onClick={() => void held.stop()}>
                  Stop
                </button>
              </div>
            </div>
          )}
          {rows === null ? (
            state.listError === null ? (
              <p class="task-manager-empty" role="status">
                Loading…
              </p>
            ) : null
          ) : rows.length === 0 ? (
            <p class="task-manager-empty">No open sessions.</p>
          ) : (
            <div class="tm-table-wrap">
              <table class="tm-table" aria-label="Open sessions">
                <thead>
                  <tr>
                    {COLUMNS.map((column) => {
                      const active = sort?.column === column.key;
                      const ariaSort = active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined;

                      return (
                        <th key={column.key} scope="col" class={column.numeric ? 'tm-num' : undefined} aria-sort={ariaSort}>
                          <button type="button" class="tm-sort" data-sort={column.key} onClick={() => toggleSort(column.key)}>
                            <span>{column.label}</span>
                            {active ? <span class={`codicon codicon-arrow-${sort.direction === 'asc' ? 'up' : 'down'} tm-sort-icon`} aria-hidden="true"></span> : null}
                          </button>
                        </th>
                      );
                    })}
                    <th scope="col" class="tm-col-action">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr class={`held-row${row.parent === undefined ? '' : ' child-row'}`} key={row.session} data-session={row.session}>
                      <td class="tm-item" data-tip={row.parent === undefined ? row.item : `${row.item} · Child of ${row.parent.name}`}>
                        {row.parent === undefined ? null : <span class="codicon codicon-type-hierarchy-sub tm-child-mark" role="img" aria-label={`Child of ${row.parent.name}`}></span>}
                        {row.workItemId != null ? (
                          <button type="button" class="tm-item-link" data-action="task-manager-open-item" data-work-item={String(row.workItemId)} data-tip={row.item} onClick={() => onOpenWorkItem(row.workItemId!)}>
                            <WorkItemIcon class="tm-item-icon" />
                            <span class="tm-item-text">{row.item}</span>
                          </button>
                        ) : (
                          <span class={row.orphan ? 'tm-muted' : undefined}>{row.item}</span>
                        )}
                      </td>
                      <td class="tm-state-cell" data-tip={row.state}>
                        <span class={`tm-state${row.exited ? ' exited' : ''}`}>{row.state}</span>
                      </td>
                      <td class="tm-num tm-mono" data-tip={row.memory}>
                        {row.memory}
                      </td>
                      <td class="tm-num tm-mono" data-tip={row.idle}>
                        {row.idle}
                      </td>
                      <td class="tm-num tm-mono" data-tip={String(row.clients)}>
                        {row.clients}
                      </td>
                      <td class="tm-path" data-tip={row.cwd}>
                        {row.cwd}
                      </td>
                      <td class="tm-id tm-mono" data-tip={row.session}>
                        {row.session}
                      </td>
                      <td class="tm-id tm-mono" data-tip={row.nativeSessionId}>
                        {row.nativeSessionId}
                      </td>
                      <td class="tm-col-action">
                        <button type="button" class="dialog-button danger tm-stop" data-action="list-held-stop" data-id={row.session} disabled={state.busy || row.exited} onClick={() => held.ask(row)}>
                          Stop
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
