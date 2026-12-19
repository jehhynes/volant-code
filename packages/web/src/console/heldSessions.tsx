// Server, from the icon strip, More actions or a notice's Review: the `held` slice, which holds whether it is open, the page it shows and what
// Sessions lists and asks, its commands, and Server's navigation, heads and pages.
// Only this module writes the slice.
import type { ComponentChild, VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { HeldView } from '@volant/shared/routes/heldRoutes';
import { HELD_LIST, HELD_STOP } from '@volant/shared/routes/heldRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { EnvironmentChoice } from '../connection/dialogEnvironment.js';
import { MachineIcon } from '../connection/machineIcon.js';
import { LogViewer, type LogViewerProps } from '../log/logViewer.js';
import type { Store } from '../shell/store.js';
import { isPhone } from '../shell/layout.js';
import { MenuButton, MenuRow } from '../shell/menu.js';
import { SideNav, SideNavEntry } from '../shell/sideNav.js';
import { showToast } from '../shell/toast.js';
import { WorkItemIcon } from '../shell/workItemIcon.js';

/** A row of Server's Sessions table, as its environment (`environment`) lists it. */
export type HeldRow = Readonly<HeldView> & { readonly environment: EnvironmentChoice };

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
 * the Stop awaiting confirmation, the failures of the last read, one per environment, and of the last Stop, and the environments Sessions'
 * picker unchecked (`hidden`), kept while Server is closed; a Stop that worked says so in the toast.
 */
interface Held {
  readonly open: boolean;
  readonly page: ServerPage;
  readonly drill: 'nav' | 'page';
  readonly rows: readonly HeldRow[] | null;
  readonly busy: boolean;
  readonly listErrors: readonly string[];
  readonly error: string | null;
  readonly stopping: HeldRow | null;
  readonly hidden: readonly string[];
}

const CLOSED: Held = { open: false, page: 'sessions', drill: 'nav', rows: null, busy: false, listErrors: [], error: null, stopping: null, hidden: [] };

/** Where Sessions reads: the environments the picker offers, and the commands of one, null while the page does not reach it. */
export interface HeldEnvironments {
  choices(): readonly EnvironmentChoice[];
  postAt(address: string): Post | null;
}

/** How long after a read Server reads the list again while no Stop waits to be confirmed. */
const HELD_REFRESH_MS = 5000;

export type SortColumn = 'item' | 'environment' | 'state' | 'memory' | 'idle' | 'clients' | 'cwd' | 'session' | 'nativeSessionId';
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
    } else if (column === 'environment') {
      diff = left.environment.name.localeCompare(right.environment.name, undefined, { sensitivity: 'base', numeric: true });
    } else {
      diff = left[column].localeCompare(right[column], undefined, { sensitivity: 'base', numeric: true });
    }

    return diff * factor;
  });
}

/** A row's key: its environment's address and its session, since two environments can give the same session ID. */
export const heldKey = (row: HeldRow, session = row.session): string => `${row.environment.address} ${session}`;

/** The rows in their order, each child session's row moved under its parent's row of the same environment when that is listed. */
export function nestHeldRows(rows: readonly HeldRow[]): HeldRow[] {
  const listed = new Set(rows.map((row) => heldKey(row)));
  const childrenOf = (parent: HeldRow) => rows.filter((row) => row.parent !== undefined && heldKey(row, row.parent.id) === heldKey(parent));

  return rows.filter((row) => row.parent === undefined || !listed.has(heldKey(row, row.parent.id))).flatMap((row) => [row, ...childrenOf(row)]);
}

/** Lifecycle callbacks when Server opens or shows a page, and when it closes. */
export interface HeldHooks {
  onShow?: () => void;
  onClose?: (restoreFocus: boolean) => void;
}

/**
 * Adds the held slice to the store, Sessions reading the environments its picker checks of those `environments` offers; `signal` ends its
 * timer with the page, and `hooks` run when Server opens or closes.
 */
export function heldSessions(store: Store, environments: HeldEnvironments, signal: AbortSignal, hooks?: HeldHooks) {
  const slice = store.own<'held', Held>('held', CLOSED);
  const update = (change: Partial<Held>): void => slice.set({ ...slice.get(), ...change });
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Each opening of Server, so a Stop's answer for one closed since changes nothing.
  let opening = 0;
  // Each opening of Server and each change of the environments Sessions shows, so a read's answer for one before changes nothing.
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
  /** The environments the picker checks and the page reaches; every reached one while none of those is, so Sessions always shows one. */
  const checked = (): EnvironmentChoice[] => environments.choices().filter((one) => one.reached && !slice.get().hidden.includes(one.address));
  const shown = (): readonly EnvironmentChoice[] => ((picked) => (picked.length > 0 ? picked : environments.choices().filter((one) => one.reached)))(checked());
  const keyOf = (): string => shown().map((one) => one.address).join(' ');
  // The environments the rows were last asked of, so a change of them reads anew.
  let readOf = '';

  signal.addEventListener('abort', stopTimer);

  const refresh = async (): Promise<void> => {
    const opened = sheet;

    if (slice.get().busy || refreshing === opened || !live(opened) || slice.get().page !== 'sessions') return;
    stopTimer();
    refreshing = opened;

    const asked = ++read;
    const targets = shown();
    const many = targets.length > 1;

    readOf = keyOf();

    const answers = await Promise.all(
      targets.map(async (environment): Promise<{ rows: HeldRow[] } | { error: string }> => {
        const post = environments.postAt(environment.address);

        if (post === null) return { error: `${environment.name} is not reached.` };

        const answer = await call(post, HELD_LIST, {});

        return 'value' in answer ? { rows: answer.value.held.map((row) => ({ ...row, environment })) } : { error: String(answer.failed.body['error'] ?? 'Open sessions could not be listed.') };
      }),
    );

    if (refreshing === opened) refreshing = null;
    if (!live(opened) || slice.get().page !== 'sessions') return;

    if (asked !== read) {
      void refresh();
      return;
    }

    update({
      rows: answers.flatMap((one) => ('rows' in one ? one.rows : [])),
      listErrors: answers.flatMap((one, index) => ('error' in one ? [many ? `${targets[index]!.name}: ${one.error}` : one.error] : [])),
    });
    timer = setTimeout(() => {
      if (slice.get().stopping === null && slice.get().page === 'sessions') void refresh();
    }, HELD_REFRESH_MS);
  };

  /** Unchecks every environment but the one at `address`. */
  const only = (address: string): void => update({ hidden: environments.choices().flatMap((one) => (one.address === address ? [] : [one.address])) });

  /**
   * Drops what Sessions showed, its Stop question and the reads on their way, and reads the list again; a Stop on its way keeps its question
   * until it answers, then reads the list.
   */
  const reset = (): void => {
    if (!slice.get().open) return;
    sheet++;
    refreshing = null;
    stopTimer();
    update({ rows: null, listErrors: [], ...(slice.get().busy ? {} : { error: null, stopping: null }) });
    void refresh();
  };

  /** Opens Server on `page`; with none, on Sessions, which a phone shows under Server's navigation; with `address`, Sessions on that environment alone. */
  const open = (page?: ServerPage, address?: string): void => {
    opening++;
    sheet++;
    refreshing = null;
    stopTimer();
    if (address !== undefined) only(address);
    slice.set({ ...CLOSED, hidden: slice.get().hidden, open: true, page: page ?? 'sessions', drill: page === undefined ? 'nav' : 'page' });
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
    slice.set({ ...CLOSED, hidden: slice.get().hidden });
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
      const { open, page } = slice.get();

      if (!open || !page.startsWith('plugin:') || pages.includes(page)) return;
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
    /** The environments Sessions shows, in the picker's order. */
    shown,
    /**
     * Checks or unchecks the environment at `address` in Sessions' picker, never the last one shown. While Sessions shows every reached
     * environment because none checked is reached, the toggle starts from what it shows.
     */
    toggleEnvironment: (address: string): void => {
      const now = shown().map((one) => one.address);
      const next = now.includes(address) ? now.filter((one) => one !== address) : [...now, address];

      if (next.length === 0) return;

      const hidden = checked().length > 0 ? slice.get().hidden : environments.choices().flatMap((one) => (now.includes(one.address) ? [] : [one.address]));

      update({ hidden: next.includes(address) ? hidden.filter((one) => one !== address) : [...hidden, address] });
      reset();
    },
    /** The environments offered or reached changed: Sessions reads anew where that changed the environments it shows. */
    reconcile: (): void => {
      if (slice.get().open && slice.get().page === 'sessions' && keyOf() !== readOf) reset();
    },
    /** Stop confirmed: the server ends the session's process; the outcome shows, then the list is read again. */
    stop: async (): Promise<void> => {
      const opened = opening;
      const shownStill = (): boolean => !signal.aborted && opened === opening && slice.get().open;
      const { busy, stopping } = slice.get();

      if (busy || stopping === null || !shownStill()) return;

      // Only the row's own environment stops it; one the page no longer reaches says so.
      const post = environments.postAt(stopping.environment.address);

      read++;
      update({ busy: true, error: null });

      const answer = post === null ? null : await call(post, HELD_STOP, { id: stopping.session });

      if (!shownStill()) return;

      // The outcome names its environment unless Sessions now shows that one alone, as when the environments shown changed meanwhile.
      const named = ((now) => now.length !== 1 || now[0]!.address !== stopping.environment.address)(shown());
      const on = named ? ` on ${stopping.environment.name}` : '';
      const refused = answer === null ? `${stopping.environment.name} is not reached.` : 'failed' in answer ? `${on === '' ? '' : `${stopping.environment.name}: `}${String(answer.failed.body['error'] ?? 'The server did not answer.')}` : null;

      update({ busy: false, stopping: null, error: refused });
      if (answer !== null && 'value' in answer) showToast(`Stopped open session ${stopping.session}${on}.`, 'default');
      await refresh();
    },
  };
}

export type HeldSessions = ReturnType<typeof heldSessions>;

const COLUMNS: ReadonlyArray<{ readonly key: SortColumn; readonly label: string; readonly numeric?: boolean }> = [
  { key: 'item', label: 'Work item' },
  { key: 'environment', label: 'Environment' },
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

/** A value's cell: its label, which only the list shows (heldSessions.css), then its value. */
const Cell = ({ class: classes, label, value }: { class: string; label: string; value: string }): VNode => (
  <td role="cell" class={classes} data-tip={value}>
    <span class="tm-label">{label} </span>
    <span class="tm-value">{value}</span>
  </td>
);

/** An environment's icon and name, in a row's Environment cell and over its load line. */
const EnvironmentName = ({ environment }: { environment: EnvironmentChoice }): VNode => (
  <span class="tm-environment">
    <MachineIcon icon={environment.icon} />
    <span class="tm-environment-name">{environment.name}</span>
  </span>
);

/**
 * Server's page: Sessions, with each shown environment's load line (`load`), the sortable table and Stop's confirmation, the server log, or a
 * plugin's page for the picked environment (`address`). Its Environment column and the load lines' names show while more than one environment
 * shows.
 */
export function ServerPane({ held, load = () => null, fetch: read, onOpenWorkItem, phone = false, sheet, plugins = [], address = '' }: { held: HeldSessions; load?: (address: string) => ComponentChild; fetch: typeof fetch; onOpenWorkItem(workItemId: number, address: string): void; plugins?: readonly PluginServerPage[]; address?: string } & Pick<LogViewerProps, 'phone' | 'sheet'>): VNode {
  const state = held.get();
  const plugin = plugins.find(({ page }) => page === state.page);
  const stopping = state.stopping;
  const cancel = useRef<HTMLButtonElement>(null);
  const [picked, setSort] = useState<{ column: SortColumn; direction: SortDirection } | null>(null);
  const environments = held.shown();
  const many = environments.length > 1;
  const columns = many ? COLUMNS : COLUMNS.filter(({ key }) => key !== 'environment');
  // A sort by Environment lapses while one environment shows.
  const sort = picked !== null && columns.some(({ key }) => key === picked.column) ? picked : null;
  const sortName = sort === null ? 'Sort' : `Sort: ${COLUMNS.find(({ key }) => key === sort.column)!.label}, ${sort.direction === 'asc' ? 'ascending' : 'descending'}`;
  const loads = environments.flatMap((environment) => ((line) => (line === null || line === undefined ? [] : [{ environment, line }]))(load(environment.address)));

  // The Stop confirmation takes focus as it shows.
  useLayoutEffect(() => {
    if (stopping !== null) cancel.current?.focus();
  }, [stopping]);

  const toggleSort = (column: SortColumn): void => {
    setSort((current) => (current !== null && current.column === column ? { column, direction: current.direction === 'asc' ? 'desc' : 'asc' } : { column, direction: 'asc' }));
  };

  const listed = state.rows?.filter((row) => environments.some((one) => one.address === row.environment.address)) ?? null;
  const rows = listed === null ? null : nestHeldRows(sort === null ? listed : sortHeldRows(listed, sort.column, sort.direction));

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
          {loads.map(({ environment, line }) =>
            many ? (
              <div class="server-load" key={environment.address}>
                <EnvironmentName environment={environment} />
                {line}
              </div>
            ) : (
              line
            ),
          )}
          {state.error === null ? null : (
            <p class="dialog-error" role="alert">
              {state.error}
            </p>
          )}
          {state.listErrors.map((error) => (
            <p class="dialog-error" role="alert" key={error}>
              {error}
            </p>
          ))}
          {stopping === null ? null : (
            <div class="held-confirm" role="group" aria-label="Confirm Stop">
              <h3 class="dialog-title">{`${stopping.orphan ? `Stop open session ${stopping.session}` : `Stop the open session of ${stopping.item}`}${many ? ` on ${stopping.environment.name}` : ''}?`}</h3>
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
            state.listErrors.length === 0 ? (
              <p class="task-manager-empty" role="status">
                Loading…
              </p>
            ) : null
          ) : rows.length === 0 ? (
            state.listErrors.length === 0 ? <p class="task-manager-empty">No open sessions.</p> : null
          ) : (
            <>
              {/* The list's sort, in place of the table's headers, which the list hides (heldSessions.css). */}
              <div class="tm-sort-bar">
                <MenuButton as="span" look="bar" class="tm-sort-menu-button" action="held-sort" name={sortName} title={sortName} icon="list-ordered" label={sort === null ? 'Sort' : columns.find(({ key }) => key === sort.column)!.label} menu="tm-sort-menu" menuName="Sort by">
                  {() =>
                    columns.map((column) => (
                      <MenuRow
                        check="radio"
                        checked={sort?.column === column.key}
                        data={{ 'data-sort': column.key }}
                        label={column.label}
                        note={sort?.column === column.key ? (sort.direction === 'asc' ? 'Ascending' : 'Descending') : undefined}
                        onClick={() => toggleSort(column.key)}
                      />
                    ))
                  }
                </MenuButton>
              </div>
              <div class="tm-table-wrap">
                {/* The roles stay explicit, since the list lays the table's parts out as boxes, which drops their implicit roles. */}
                <table class="tm-table" role="table" aria-label="Open sessions">
                  <thead role="rowgroup">
                    <tr role="row">
                      {columns.map((column) => {
                        const active = sort?.column === column.key;
                        const ariaSort = active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined;

                        return (
                          <th key={column.key} role="columnheader" scope="col" class={`tm-head-${column.key}${column.numeric ? ' tm-num' : ''}`} aria-sort={ariaSort}>
                            <button type="button" class="tm-sort" data-sort={column.key} onClick={() => toggleSort(column.key)}>
                              <span>{column.label}</span>
                              {active ? <span class={`codicon codicon-arrow-${sort.direction === 'asc' ? 'up' : 'down'} tm-sort-icon`} aria-hidden="true"></span> : null}
                            </button>
                          </th>
                        );
                      })}
                      <th role="columnheader" scope="col" class="tm-col-action">
                        Action
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {rows.map((row) => (
                      <tr role="row" class={`held-row${row.parent === undefined ? '' : ' child-row'}`} key={heldKey(row)} data-session={row.session} data-environment={row.environment.address}>
                        <td role="cell" class="tm-item" data-tip={row.parent === undefined ? row.item : `${row.item} · Child of ${row.parent.name}`}>
                          {row.parent === undefined ? null : <span class="codicon codicon-type-hierarchy-sub tm-child-mark" role="img" aria-label={`Child of ${row.parent.name}`}></span>}
                          {row.workItemId != null ? (
                            <button type="button" class="tm-item-link" data-action="task-manager-open-item" data-work-item={String(row.workItemId)} data-tip={row.item} onClick={() => onOpenWorkItem(row.workItemId!, row.environment.address)}>
                              <WorkItemIcon class="tm-item-icon" />
                              <span class="tm-item-text">{row.item}</span>
                            </button>
                          ) : (
                            <span class={`tm-item-text${row.orphan ? ' tm-muted' : ''}`}>{row.item}</span>
                          )}
                        </td>
                        {many ? (
                          <td role="cell" class="tm-environment-cell" data-tip={row.environment.name}>
                            <EnvironmentName environment={row.environment} />
                          </td>
                        ) : null}
                        <td role="cell" class="tm-state-cell" data-tip={row.state}>
                          <span class={`tm-state${row.exited ? ' exited' : ''}`}>{row.state}</span>
                        </td>
                        <Cell class="tm-memory tm-num tm-mono" label="Memory" value={row.memory} />
                        <Cell class="tm-idle tm-num tm-mono" label="Idle" value={row.idle} />
                        <Cell class="tm-clients tm-num tm-mono" label="Terminals" value={String(row.clients)} />
                        <Cell class="tm-path" label="Folder" value={row.cwd} />
                        <Cell class="tm-session tm-id tm-mono" label="Volant Code ID" value={row.session} />
                        <Cell class="tm-native tm-id tm-mono" label="Agent ID" value={row.nativeSessionId} />
                        <td role="cell" class="tm-col-action">
                          <button type="button" class="dialog-button danger tm-stop" data-action="list-held-stop" data-id={row.session} disabled={state.busy || row.exited} onClick={() => held.ask(row)}>
                            Stop
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
