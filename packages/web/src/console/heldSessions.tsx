// Server (held sessions), from the icon strip, More actions or a notice's Review: the `held` slice, which holds
// whether the pane is open and what it lists and asks, its commands, and the Server header and sortable table pane.
// Only this module writes the slice.
import type { ComponentChild, VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { HeldView } from '@volant/shared/routes/heldRoutes';
import { HELD_LIST, HELD_STOP } from '@volant/shared/routes/heldRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import { LogViewer, type LogViewerProps } from '../log/logViewer.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import { WorkItemIcon } from '../shell/workItemIcon.js';

/** A row of Server's Sessions table, as the server lists it. */
export type HeldRow = Readonly<HeldView>;

/** The views inside Server: live held sessions or the server log. */
export type TaskManagerTab = 'sessions' | 'log';

/** What Server holds: whether it is open, its active tab, the rows (null while they load), the Stop awaiting confirmation, and the failure of the last read and Stop; a Stop that worked says so in the toast. */
interface Held {
  readonly open: boolean;
  readonly tab: TaskManagerTab;
  readonly rows: readonly HeldRow[] | null;
  readonly busy: boolean;
  readonly listError: string | null;
  readonly error: string | null;
  readonly stopping: HeldRow | null;
}

const CLOSED: Held = { open: false, tab: 'sessions', rows: null, busy: false, listError: null, error: null, stopping: null };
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

/** Lifecycle callbacks when Server opens or closes. */
export interface HeldHooks {
  onOpen?: () => void;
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

    if (slice.get().busy || refreshing === opened || !live(opened) || slice.get().tab !== 'sessions') return;
    stopTimer();
    refreshing = opened;

    const asked = ++read;
    const answer = await call(post, HELD_LIST, {});

    if (refreshing === opened) refreshing = null;
    if (!live(opened) || slice.get().tab !== 'sessions') return;

    if (asked !== read) {
      void refresh();
      return;
    }

    update('value' in answer ? { rows: answer.value.held, listError: null } : { listError: String(answer.failed.body['error'] ?? 'Open sessions could not be listed.') });
    timer = setTimeout(() => {
      if (slice.get().stopping === null && slice.get().tab === 'sessions') void refresh();
    }, HELD_REFRESH_MS);
  };

  const open = (tab: TaskManagerTab = 'sessions'): void => {
    sheet++;
    refreshing = null;
    stopTimer();
    slice.set({ ...LOADING, tab });
    hooks?.onOpen?.();
    if (tab === 'sessions') void refresh();
  };

  const setTab = (tab: TaskManagerTab): void => {
    const current = slice.get();

    if (!current.open || current.tab === tab) return;

    if (tab === 'log') {
      stopTimer();
      update({ tab: 'log', stopping: null });
    } else {
      update({ tab: 'sessions' });
      void refresh();
    }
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
    /** Opens Server on `tab` (`'sessions'` by default), listing held sessions while on the Sessions tab. */
    open,
    /** Switches between the Sessions and Server log tabs, pausing held-sessions polling on Server log. */
    setTab,
    /** Closes Server and stops auto-refresh; pass `restoreFocus = true` when closed directly rather than by opening another item. */
    close,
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

/**
 * The Server header bar in the main column. It has no Back: the bottom bar's Work, or the icon strip outside a phone, leads back.
 * Sessions' Refresh is an icon button at its end, as Worktrees' is.
 */
export function renderTaskManagerHeader(held: HeldSessions | null = null, switcher: ComponentChild = null): VNode {
  const state = held?.get() ?? null;

  return (
    <div class="header task-manager-header">
      <h2 class="task-manager-title">Server</h2>
      {switcher}
      {held === null || state === null || state.tab !== 'sessions' ? null : (
        <button type="button" class="icon task-manager-refresh" data-action="list-held-refresh" data-tip="Refresh" aria-label="Refresh" disabled={state.busy} onClick={() => held.refresh()}>
          <span class={`codicon codicon-refresh${state.busy ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>
        </button>
      )}
    </div>
  );
}

/**
 * The Server pane: a 2-tab view with the environment's load line (`load`), held sessions (sortable table and Stop confirmation) and the server
 * log; Refresh is in the header (`renderTaskManagerHeader`).
 */
export function TaskManagerPane({ held, load = null, fetch: read, onOpenWorkItem, phone = false, sheet }: { held: HeldSessions; load?: ComponentChild; fetch: typeof fetch; onOpenWorkItem(workItemId: number): void } & Pick<LogViewerProps, 'phone' | 'sheet'>): VNode {
  const state = held.get();
  const stopping = state.stopping;
  const logTab = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [sort, setSort] = useState<{ column: SortColumn; direction: SortDirection } | null>(null);

  // Server takes focus as it opens: the header's Refresh on Sessions, or the Server log tab when opened directly there.
  useLayoutEffect(() => {
    const own = held.get().tab === 'sessions' ? document.querySelector<HTMLButtonElement>('.task-manager-header [data-action="list-held-refresh"]') : null;

    (own ?? logTab.current)?.focus();
  }, []);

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
    <div class={`task-manager${state.tab === 'log' ? ' log-active' : ''}`} onKeyDown={onKeyDown}>
      <div class="task-manager-tabs" role="tablist" aria-label="Server views">
        <button
          type="button"
          class={`task-manager-tab${state.tab === 'sessions' ? ' active' : ''}`}
          role="tab"
          id="tm-tab-sessions"
          aria-selected={state.tab === 'sessions'}
          aria-controls="tm-panel-sessions"
          data-action="task-manager-tab"
          data-tab="sessions"
          onClick={() => held.setTab('sessions')}
        >
          Sessions
        </button>
        <button
          ref={logTab}
          type="button"
          class={`task-manager-tab${state.tab === 'log' ? ' active' : ''}`}
          role="tab"
          id="tm-tab-log"
          aria-selected={state.tab === 'log'}
          aria-controls="tm-panel-log"
          data-action="task-manager-tab"
          data-tab="log"
          onClick={() => held.setTab('log')}
        >
          Server log
        </button>
      </div>
      {state.tab === 'log' ? (
        <div id="tm-panel-log" class="task-manager-panel task-manager-log-panel" role="tabpanel" aria-labelledby="tm-tab-log">
          <LogViewer fetch={read} phone={phone} sheet={sheet} />
        </div>
      ) : (
        <div id="tm-panel-sessions" class="task-manager-panel" role="tabpanel" aria-labelledby="tm-tab-sessions">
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
        </div>
      )}
    </div>
  );
}
