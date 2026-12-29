// Server, from the icon strip, More actions or a notice's Review: the `held` slice, which holds whether it is open, the page it shows and what
// Sessions lists and asks, its commands, and Server's navigation, heads and pages.
// Only this module writes the slice.
import type { PlainKey } from '@volant/shared/language/texts';
import { createPortal } from 'preact';
import type { ComponentChild, VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { HeldView } from '@volant/shared/routes/heldRoutes';
import { HELD_LIST, HELD_STOP } from '@volant/shared/routes/heldRoutes';
import { t } from '../language/pageTexts.js';
import { RichText } from '../language/richText.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { EnvironmentChoice } from '../connection/dialogEnvironment.js';
import { MachineIcon } from '../connection/machineIcon.js';
import { LogViewer, type LogViewerProps } from '../log/logViewer.js';
import type { Store } from '../shell/store.js';
import { isPhone } from '../shell/layout.js';
import { MenuButton, MenuRow, PopupButton } from '../shell/menu.js';
import { copyText } from '../shell/clipboard.js';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { SideNav, SideNavEntry } from '../shell/sideNav.js';
import { showToast } from '../shell/toast.js';
import { WorkItemIcon } from '../shell/workItemIcon.js';
import { ChildSessionMark } from '../shell/childSessionMark.js';
import { showWorking } from '../shell/working.js';

/** A row of Server's Sessions table, as its environment (`environment`) lists it. */
export type HeldRow = Readonly<HeldView> & { readonly environment: EnvironmentChoice };

/** Server's own pages, in its navigation's order; the plugins' pages follow them. */
const ownPages = () => [{ page: 'sessions', label: t('console.sessions.page.label') }, { page: 'log', label: t('console.sessions.log.label') }] as const;

/** A plugin's page in Server's navigation (pluginPages.tsx `serverPageParts`): its entry's label, and what it draws for the picked environment. */
export interface PluginServerPage {
  readonly page: `plugin:${string}`;
  readonly label: string;
  draw(address: string): ComponentChild;
}

export type ServerPage = 'sessions' | 'log' | PluginServerPage['page'];

/** Server's pages: its own, then the plugins'. */
const pagesOf = (plugins: readonly PluginServerPage[]): ReadonlyArray<{ readonly page: ServerPage; readonly label: string }> => [...ownPages(), ...plugins];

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

        if (post === null) return { error: t('common.notReached.error', { environment: environment.name }) };

        const answer = await call(post, HELD_LIST, {});

        return 'value' in answer ? { rows: answer.value.held.map((row) => ({ ...row, environment })) } : { error: String(answer.failed.body['error'] ?? t('console.sessions.unread.error')) };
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
    /** Cancel takes the question away and reads the list again; nothing once Stop is on its way, which it can no longer call back. */
    cancel: (): void => {
      if (slice.get().busy) return;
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
      const environment = stopping.environment.name;
      const why = answer !== null && 'failed' in answer ? String(answer.failed.body['error'] ?? t('common.serverNoAnswer.error')) : null;
      const refused = answer === null ? t('common.notReached.error', { environment }) : why !== null && named ? t('console.sessions.failedOn.error', { environment, why }) : why;

      update({ busy: false, stopping: null, error: refused });
      if (answer !== null && 'value' in answer) showToast(named ? t('console.sessions.stoppedOn.status', { session: stopping.session, environment }) : t('console.sessions.stopped.status', { session: stopping.session }), 'default', { icon: 'debug-stop' });
      await refresh();
    },
  };
}

export type HeldSessions = ReturnType<typeof heldSessions>;

const COLUMNS: ReadonlyArray<{ readonly key: SortColumn; readonly label: PlainKey; readonly numeric?: boolean; readonly tip?: PlainKey }> = [
  { key: 'item', label: 'console.sessions.item.label' },
  { key: 'environment', label: 'common.environment.label', tip: 'common.environment.label' },
  { key: 'state', label: 'console.sessions.state.label' },
  { key: 'memory', label: 'console.sessions.memory.label', numeric: true },
  { key: 'idle', label: 'console.sessions.idle.label', numeric: true },
  { key: 'clients', label: 'console.sessions.terminals.label', numeric: true },
  { key: 'cwd', label: 'common.folder.label' },
  { key: 'session', label: 'console.sessions.id.label', tip: 'console.sessions.volantId.label' },
  { key: 'nativeSessionId', label: 'console.sessions.agentId.label' },
];

/** Server's head in the list's column: its title. It has no Back: the bottom bar's Work, or the icon strip outside a phone, leads back. */
export function ServerSideHead(): VNode {
  return (
    <div class="settings-head">
      <h1 class="settings-title server-title">{t('common.serverView.label')}</h1>
    </div>
  );
}

/** Server's navigation in the list's column, Settings' own (sideNav.tsx). */
export function ServerNav({ held, plugins = [] }: { held: HeldSessions; plugins?: readonly PluginServerPage[] }): VNode {
  const state = held.get();

  return (
    <SideNav label={t('console.sessions.pages.label')}>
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
      <button type="button" class="icon settings-back" aria-label={t('common.serverView.label')} data-tip={t('common.serverView.label')} onClick={() => held.back()}>
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      <h2 class="settings-title server-page-title">{pagesOf(plugins).find(({ page }) => page === state.page)?.label ?? ownPages()[0].label}</h2>
      {picker}
      {state.page !== 'sessions' ? null : (
        <button type="button" class="icon server-refresh" data-action="list-held-refresh" data-tip={t('common.refresh.label')} aria-label={t('common.refresh.label')} disabled={state.busy} onClick={() => held.refresh()}>
          <span class={`codicon codicon-refresh${state.busy ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>
        </button>
      )}
    </div>
  );
}

/** An environment's icon and name: a row's Environment cell, a load line's name and Stop's question. */
const EnvironmentName = ({ environment }: { environment: EnvironmentChoice }): VNode => (
  <span class="hs-environment">
    <MachineIcon icon={environment.icon} />
    <span class="hs-environment-name">{environment.name}</span>
  </span>
);

/** The mark before a state's word: a dot while it runs, a ring while it waits, a spinner while it starts, a dotted ring once it ended. */
const StateMark = ({ row }: { row: HeldRow }): VNode => {
  const look = row.exited || row.state === 'exited' || row.state === 'ended' ? 'off' : row.state === 'running' || row.state === 'live' ? 'on' : row.state === 'starting' ? 'starting' : 'idle';

  return look === 'starting' ? <span class="codicon codicon-loading codicon-modifier-spin hs-state-mark" aria-hidden="true"></span> : <span class={`hs-dot ${look}`} aria-hidden="true"></span>;
};

/** The states' names as the table shows them; one of another build shows as it came. */
const STATE_KEYS: Readonly<Record<string, PlainKey>> = { live: 'console.sessions.state.live.status', exited: 'console.sessions.state.exited.status', starting: 'console.sessions.state.starting.status', running: 'console.sessions.state.running.status', waiting: 'console.sessions.state.waiting.status', idle: 'console.sessions.state.idle.status', ended: 'console.sessions.state.ended.status', failed: 'console.sessions.state.failed.status' };

const stateWords = (state: string): string => (Object.hasOwn(STATE_KEYS, state) ? t(STATE_KEYS[state]!) : state);

/** A row's work item: its link, led by the briefcase, or a child session's mark in its place, or "No work item". */
const ItemCell = ({ row, onOpen }: { row: HeldRow; onOpen(): void }): VNode => {
  const child = row.parent === undefined ? null : t('console.sessions.childOf.label', { session: row.parent.name });
  const icon = child === null ? <WorkItemIcon class="hs-item-icon" /> : <ChildSessionMark class="hs-item-icon" label={child} />;

  return (
    <div role="cell" class="hs-cell hs-item" data-tip={child === null ? row.item : `${row.item} · ${child}`}>
      {row.workItemId != null ? (
        <button type="button" class="hs-item-link" data-action="task-manager-open-item" data-work-item={String(row.workItemId)} onClick={onOpen}>
          {icon}
          <span class="hs-item-text">{row.item}</span>
        </button>
      ) : (
        <span class="hs-item-none">
          {child === null ? null : icon}
          <span class="hs-item-text">{row.item}</span>
        </span>
      )}
    </div>
  );
};

/** A measure's cell: its value over its caption in the list; the table's header names it, the caption kept for screen readers. */
const Stat = ({ kind, label, value, none }: { kind: string; label: string; value: string; none: boolean }): VNode => (
  <div role="cell" class={`hs-cell hs-stat ${kind}`}>
    <span class={`hs-value${none ? ' none' : ''}`}>{value}</span>
    <span class="hs-label">{label}</span>
  </div>
);

/** The total of the memory values Sessions can read, as `1.5 GB` or `640 MB`. */
export function totalMemory(rows: readonly HeldRow[]): string {
  const total = rows.reduce((sum, row) => sum + Math.max(0, parseMemoryBytes(row.memory)), 0);

  return total >= 1024 ** 3 ? `${(total / 1024 ** 3).toFixed(1)} GB` : `${Math.round(total / 1024 ** 2)} MB`; // not UI text: units
}

/** A value More actions shows: its caption and full value, with Copy unless it has none. */
interface Fact {
  readonly id: 'folder' | 'session' | 'agent' | 'clients' | 'parent';
  readonly label: string;
  readonly value: string;
  readonly copy: boolean;
}

const factsOf = (row: HeldRow): Fact[] => [
  { id: 'folder', label: t('common.folder.label'), value: row.cwd, copy: true },
  { id: 'session', label: t('console.sessions.volantId.label'), value: row.session, copy: true },
  { id: 'agent', label: t('console.sessions.agentId.label'), value: row.nativeSessionId, copy: row.nativeSessionId !== '-' && row.nativeSessionId !== '' },
  // The terminals attached to its console, which a phone's row leaves to here (operator decision 2026-12-19).
  { id: 'clients', label: t('console.sessions.terminals.label'), value: String(row.clients), copy: false },
  ...(row.parent === undefined ? [] : [{ id: 'parent' as const, label: t('console.sessions.parent.label'), value: row.parent.name, copy: false }]),
];

/** Copies a fact's value, saying "Copied." only once the browser took it. */
const copy = async (fact: Fact): Promise<void> => {
  const copied = await copyText(fact.value);

  if (copied) showToast(t('common.copied.status'), 'default', { icon: 'check' });
  else showToast(t('console.sessions.notCopied.error', { name: fact.label }));
};

/**
 * More actions' contents: the row's folder and IDs in full, each with Copy, then Stop, disabled while a Stop is on its way or the session has
 * exited. In the menu each Copy is a menu item the arrow keys reach, named by its caption and value; in the phone's sheet ordinary buttons.
 */
const RowActions = ({ row, inMenu, busy, done, stop }: { row: HeldRow; inMenu: boolean; busy: boolean; done(): void; stop(): void }): VNode => (
  <>
    {factsOf(row).map((fact) => (
      <div class="hs-fact" key={fact.id} role={inMenu ? 'none' : undefined}>
        <span class="hs-fact-label" aria-hidden={inMenu && fact.copy ? 'true' : undefined}>
          {fact.label}
        </span>
        <span class={`hs-fact-value${fact.id === 'parent' || fact.id === 'clients' ? ' plain' : ''}`} aria-hidden={inMenu && fact.copy ? 'true' : undefined}>
          {fact.value}
        </span>
        {fact.copy ? (
          <button
            type="button"
            class="icon hs-copy"
            role={inMenu ? 'menuitem' : undefined}
            data-action="held-copy"
            data-copy={fact.id}
            data-tip={t('common.copy.label')}
            aria-label={t('console.sessions.copy.label', { name: fact.label, value: fact.value })}
            onClick={() => {
              done();
              void copy(fact);
            }}
          >
            <span class="codicon codicon-copy" aria-hidden="true"></span>
          </button>
        ) : inMenu ? (
          // Read in the menu as a disabled item, which the arrow keys pass over.
          <button type="button" class="sr-only" role="menuitem" disabled>{`${fact.label}: ${fact.value}`}</button>
        ) : null}
      </div>
    ))}
    <div class="menu-separator" role="separator"></div>
    {inMenu ? (
      <MenuRow class="danger hs-stop" action="list-held-stop" data={{ 'data-id': row.session }} icon="debug-stop" label={t('console.sessions.stop.label')} disabled={busy || row.exited} onClick={stop} />
    ) : (
      // The phone's sheet is a dialog, not a menu: an ordinary button, drawn as the menu's row.
      <button type="button" class="menu-row danger hs-stop" data-action="list-held-stop" data-id={row.session} disabled={busy || row.exited} onClick={stop}>
        <span class="menu-gutter" aria-hidden="true">
          <span class="codicon codicon-debug-stop"></span>
        </span>
        <span class="title">
          <span class="title-text">{t('console.sessions.stop.label')}</span>
        </span>
      </button>
    )}
  </>
);

/** Server's sort: the column and its direction. */
type Sort = { readonly column: SortColumn; readonly direction: SortDirection };

/** Sessions opens with the heaviest sessions first (operator decision 2026-12-19). */
const DEFAULT_SORT: Sort = { column: 'memory', direction: 'desc' };

/**
 * Server's page: Sessions, the server log, or a plugin's page for the picked environment (`address`). Sessions shows each shown environment's
 * load line (`load`), named while more than one shows, the count of open sessions, and a row per session: a list of three lines where the page
 * is narrow, a table from 700 px (heldSessions.css). Each row's More actions holds its folder and IDs and Stop, whose question is a dialog, a
 * sheet on a phone, drawn into the page's sheet host (`sheet`).
 */
export function ServerPane({ held, load = () => null, fetch: read, onOpenWorkItem, phone = false, sheet, plugins = [], address = '' }: { held: HeldSessions; load?: (address: string) => ComponentChild; fetch: typeof fetch; onOpenWorkItem(workItemId: number, address: string): void; plugins?: readonly PluginServerPage[]; address?: string } & Pick<LogViewerProps, 'phone' | 'sheet'>): VNode {
  const state = held.get();
  const plugin = plugins.find(({ page }) => page === state.page);
  const stopping = state.stopping;
  const pane = useRef<HTMLDivElement>(null);
  const [picked, setSort] = useState<Sort>(DEFAULT_SORT);
  // The row whose More actions shows as a phone's sheet, and the row whose ⋯ takes the focus back once its sheet or Stop's question goes.
  const [sheetRow, setSheetRow] = useState<string | null>(null);
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const environments = held.shown();
  const many = environments.length > 1;
  const columns = many ? COLUMNS : COLUMNS.filter(({ key }) => key !== 'environment');
  // A sort by Environment lapses while one environment shows.
  const sort = columns.some(({ key }) => key === picked.column) ? picked : null;
  const label = (column: SortColumn): string => t(COLUMNS.find(({ key }) => key === column)!.tip ?? COLUMNS.find(({ key }) => key === column)!.label);
  const sortName = sort === null ? t('console.sessions.sort.label') : t(sort.direction === 'asc' ? 'console.sessions.sortedUp.label' : 'console.sessions.sortedDown.label', { column: label(sort.column) });
  const loads = environments.flatMap((environment) => ((line) => (line === null || line === undefined ? [] : [{ environment, line }]))(load(environment.address)));
  const toggleSort = (column: SortColumn): void => {
    const numeric = COLUMNS.find(({ key }) => key === column)?.numeric === true;

    // A measure sorts highest first on its first press, text from A.
    setSort((current) => (sort !== null && current.column === column ? { column, direction: current.direction === 'asc' ? 'desc' : 'asc' } : { column, direction: numeric ? 'desc' : 'asc' }));
  };
  const listed = state.rows?.filter((row) => environments.some((one) => one.address === row.environment.address)) ?? null;
  const rows = listed === null ? null : nestHeldRows(sort === null ? listed : sortHeldRows(listed, sort.column, sort.direction));
  const sheetOf = rows?.find((row) => heldKey(row) === sheetRow) ?? null;
  const sync = sheet?.sync;
  const ask = (row: HeldRow): void => {
    setSheetRow(null);
    setReturnTo(heldKey(row));
    held.ask(row);
  };

  // A sheet whose row went, as its environment failed a read or Sessions read anew, does not come back with the row.
  useLayoutEffect(() => {
    if (sheetRow !== null && sheetOf === null) setSheetRow(null);
  }, [sheetRow, sheetOf]);
  // The page's layers take in the sheet and the dialog drawn into its host.
  useLayoutEffect(() => sync?.(), [sheetOf !== null, stopping !== null, sync]);
  // The row's ⋯ takes the focus back once its sheet and Stop's question are gone.
  useLayoutEffect(() => {
    if (returnTo === null || sheetOf !== null || stopping !== null) return;
    [...(pane.current?.querySelectorAll<HTMLElement>('[data-action="held-more"]') ?? [])].find((one) => one.dataset['key'] === returnTo)?.focus();
    setReturnTo(null);
  }, [returnTo, sheetOf, stopping]);

  const portal = (content: VNode | null): ComponentChild => (content === null || sheet === undefined ? content : createPortal(content, sheet.host));
  const more = (row: HeldRow): VNode => {
    const key = heldKey(row);
    const button = { look: 'icon', class: 'hs-more', action: 'held-more', data: { 'data-key': key }, name: t('common.moreActions.label'), title: t('common.moreActions.label'), icon: 'ellipsis' } as const;

    return phone ? (
      <PopupButton
        {...button}
        popup="dialog"
        open={sheetRow === key}
        onClick={() => {
          setReturnTo(key);
          setSheetRow(key);
        }}
      />
    ) : (
      <MenuButton as="span" anchor="menu-anchor hs-more-anchor" {...button} menu="hs-row-menu" menuName={t('common.moreActions.label')}>
        {(close) => <RowActions row={row} inMenu busy={state.busy} done={() => close(true)} stop={() => (close(), ask(row))} />}
      </MenuButton>
    );
  };
  const closeSheet = (): void => setSheetRow(null);

  return (
    <div ref={pane} class={`task-manager${state.page === 'log' ? ' log-active' : ''}`}>
      {plugin !== undefined ? (
        <div class="server-plugin-page" data-page={plugin.page}>
          {plugin.draw(address)}
        </div>
      ) : state.page === 'log' ? (
        // Keyed by its environment, so its log reads anew from another.
        <LogViewer key={address} fetch={read} phone={phone} sheet={sheet} />
      ) : (
        <>
          {loads.length === 0 ? null : (
            <div class={`server-loads${many ? ' named' : ''}`} role="group" aria-label={t('console.sessions.load.label')}>
              {loads.map(({ environment, line }) => (
                <div class="server-load" key={environment.address}>
                  {many ? <EnvironmentName environment={environment} /> : null}
                  {line}
                </div>
              ))}
            </div>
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
          {rows === null ? (
            state.listErrors.length === 0 ? (
              <p class="task-manager-empty" role="status">
                {t('common.loading.status')}
              </p>
            ) : null
          ) : rows.length === 0 ? (
            state.listErrors.length === 0 ? <p class="task-manager-empty">{t('console.sessions.none.empty')}</p> : null
          ) : (
            <>
              <div class="hs-bar">
                <span class="hs-count">
                  <RichText text={t('console.sessions.count.status', { count: rows.length })} /> · <b>{totalMemory(rows)}</b>
                </span>
                {/* The list's sort, in place of the table's headers; from 1080 px every column has its header and it hides (heldSessions.css). */}
                <MenuButton as="span" anchor="menu-anchor hs-sort-anchor" look="bar" class="hs-sort-menu-button" action="held-sort" name={sortName} title={sortName} icon="list-ordered" label={sort === null ? t('console.sessions.sort.label') : label(sort.column)} after={sort === null ? undefined : <span class={`codicon codicon-arrow-${sort.direction === 'asc' ? 'up' : 'down'} hs-sort-arrow`} aria-hidden="true"></span>} menu="hs-sort-menu" menuName={t('console.sessions.sortBy.label')}>
                  {() =>
                    columns.map((column) => (
                      <MenuRow check="radio" checked={sort?.column === column.key} data={{ 'data-sort': column.key }} label={label(column.key)} note={sort?.column === column.key ? (t(sort.direction === 'asc' ? 'console.sessions.ascending.note' : 'console.sessions.descending.note')) : undefined} onClick={() => toggleSort(column.key)} />
                    ))
                  }
                </MenuButton>
              </div>
              <div class={`hs-table${many ? '' : ' one-env'}`} role="table" aria-label={t('console.sessions.table.label')}>
                <div class="hs-head" role="row">
                  {columns.map((column) => {
                    const active = sort?.column === column.key;

                    return (
                      <div role="columnheader" class={`hs-h hs-h-${column.key}${column.numeric ? ' num' : ''}`} key={column.key} aria-label={label(column.key)} aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
                        <button type="button" class="hs-sort" data-sort={column.key} data-tip={column.tip === undefined ? undefined : t(column.tip)} onClick={() => toggleSort(column.key)}>
                          {column.key === 'environment' ? <span class="codicon codicon-vm" aria-hidden="true"></span> : <span>{t(column.label)}</span>}
                          {active ? <span class={`codicon codicon-arrow-${sort.direction === 'asc' ? 'up' : 'down'} hs-sort-arrow`} aria-hidden="true"></span> : null}
                        </button>
                      </div>
                    );
                  })}
                  <div role="columnheader" class="hs-h hs-h-actions">
                    <span class="sr-only">{t('console.sessions.actions.label')}</span>
                  </div>
                </div>
                {rows.map((row) => (
                  <div role="row" class={`hs-row${row.exited ? ' exited' : ''}${row.parent === undefined ? '' : ' child-row'}`} key={heldKey(row)} data-session={row.session} data-environment={row.environment.address}>
                    <ItemCell row={row} onOpen={() => onOpenWorkItem(row.workItemId!, row.environment.address)} />
                    {many ? (
                      // The environment's icon alone, its name in the tooltip, leaving the room to the folder (operator decision 2026-12-19).
                      <div role="cell" class="hs-cell hs-env" data-tip={row.environment.name}>
                        <span class="hs-environment" role="img" aria-label={row.environment.name}>
                          <MachineIcon icon={row.environment.icon} />
                        </span>
                      </div>
                    ) : null}
                    <div role="cell" class="hs-cell hs-state" data-state={row.state}>
                      <StateMark row={row} />
                      <span>{stateWords(row.state)}</span>
                    </div>
                    <Stat kind="memory" label={t('console.sessions.memory.label')} value={row.memory} none={parseMemoryBytes(row.memory) < 0} />
                    <Stat kind="idle" label={t('console.sessions.idle.label')} value={row.idle} none={parseIdleSeconds(row.idle) < 0} />
                    <Stat kind="clients" label={t('console.sessions.terminals.label')} value={String(row.clients)} none={row.clients === 0} />
                    {/* The folder and the ID share the work item's second line in the middle table (heldSessions.css). */}
                    <div role="none" class="hs-where">
                      <div role="cell" class="hs-cell hs-folder" data-tip={row.cwd}>
                        <span class="codicon codicon-folder" aria-hidden="true"></span>
                        <span class="hs-path">
                          <bdi>{row.cwd}</bdi>
                        </span>
                      </div>
                      <div role="cell" class="hs-cell hs-id" data-tip={row.session}>
                        {row.session}
                      </div>
                    </div>
                    <div role="cell" class="hs-cell hs-agent" data-tip={row.nativeSessionId}>
                      {row.nativeSessionId}
                    </div>
                    <div role="cell" class="hs-cell hs-actions">
                      {more(row)}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
          {portal(
            sheetOf === null ? null : (
              <ModalFrame title={t('common.moreActions.label')} subtitle={sheetOf.item} titleId="held-more-title" dismiss={closeSheet} escape={closeSheet} close wide="hs-more-sheet">
                <div class="hs-row-menu in-sheet">
                  <RowActions row={sheetOf} inMenu={false} busy={state.busy} done={closeSheet} stop={() => ask(sheetOf)} />
                </div>
              </ModalFrame>
            ),
          )}
          {portal(
            stopping === null ? null : (
              <ModalFrame
                title={t('console.sessions.stop.question')}
                titleId="held-stop-title"
                dismiss={() => held.cancel()}
                escape={() => held.cancel()}
                focus='[data-action="list-held-cancel"]'
                wide="hs-stop-dialog"
                buttons={
                  <>
                    <button type="button" class="dialog-button" data-action="list-held-cancel" disabled={state.busy} onClick={() => held.cancel()}>
                      {t('common.cancel.label')}
                    </button>
                    <button type="button" class="dialog-button primary danger" data-action="list-held-confirm" disabled={state.busy} onClick={(event) => showWorking(event.currentTarget, held.stop)}>
                      {t('console.sessions.stop.label')}
                    </button>
                  </>
                }
              >
                <div class="hs-stop-what">
                  <span class={`hs-stop-item${stopping.workItemId == null ? ' none' : ''}`}>
                    {stopping.workItemId == null ? null : stopping.parent === undefined ? <WorkItemIcon class="hs-item-icon" /> : <ChildSessionMark class="hs-item-icon" />}
                    <span>{stopping.item}</span>
                  </span>
                  <span class="hs-stop-where">
                    <EnvironmentName environment={stopping.environment} />
                    <span class="hs-stop-id">{stopping.session}</span>
                  </span>
                </div>
                <p class="dialog-detail">{t('console.sessions.stop.help')}</p>
              </ModalFrame>
            ),
          )}
        </>
      )}
    </div>
  );
}
