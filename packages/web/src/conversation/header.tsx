// The conversation's header: the selected work item's session dropdown and the row's actions.
import type { ComponentChildren, VNode } from 'preact';
import { useContext, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Menu, placeInView } from '../shell/menu.js';
import { HarnessMark } from '../shell/harnessIcons.js';
import { sessionIcon } from '@volant/domain/list/group';
import { SESSION_ICONS, SESSION_TONES } from '@volant/shared/list/marks';
import type { IconTone, SessionIcon } from '@volant/shared/list/marks';
import { timeAgo as ago, timeAt } from '@volant/shared/time';
import { LINK_LABEL_MAX, ListShownContext, rowKey, titleTooltip } from '../list/listState.js';
import type { ListRow } from '../list/listState.js';
import { ConnectionDot } from '../connection/connectionView.js';
import type { DotView } from '../connection/connectionView.js';
import type { PageHeader, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { PageAction } from '@volant/shared/routes/workItemActionRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { handlersContext } from '../shell/handlersContext.js';
import { WorkTile } from '../list/workIcon.js';

/** The most links the menu lists by themselves; more go in its Open link submenu. */
const MENU_LINKS = 2;

/** A link's menu label, cut to `LINK_LABEL_MAX` with an ellipsis. */
function clipLabel(label: string): string {
  return label.length > LINK_LABEL_MAX ? `${label.slice(0, LINK_LABEL_MAX - 1).trimEnd()}…` : label;
}

/** A codicon with its words as tooltip and name; a session state's, with its tone, is drawn small and muted unless it needs attention. */
export function Codicon({ icon, text, tone }: { icon: string; text: string; tone?: string }) {
  const [name, modifier] = icon.split('~');

  return <span class={`codicon codicon-${name}${modifier === undefined ? '' : ` codicon-modifier-${modifier}`}${tone === undefined ? '' : ` state-icon tone-${tone}`}`} title={text} role="img" aria-label={text}></span>;
}

const Separator = () => <li class="menu-separator" role="separator"></li>;

/** What the header's own controls do, given by the page: also the back button of an opening work item's head. */
export interface HeaderActions {
  /** Back to work items, on a narrow page. */
  back(): void;
  /** Shows the work item's current session. */
  open(workItemId: number): void;
  /** Shows an earlier session of the work item. */
  openSession(workItemId: number, sessionId: string): void;
  /** New session in this work item…. */
  newSession(): void;
}

export const HeaderActionsContext = handlersContext<HeaderActions>('A header control');

/** What a row menu's items do, by the row's key (`rowKey`), in the list and in the header alike. */
export interface RowMenuActions {
  /** A row control by its id, with its form first where it has one; `list` for one chosen in the list's own row menu. */
  act(row: string, id: string, list?: boolean): void;
  /**
   * Start's label on a row, in the list's own row menu with `list`: "Start", "Start…" where it shows the start draft instead, or null while a
   * start of it is on its way.
   */
  startLabel(row: string, list?: boolean): string | null;
  /** Start with options…: the work item with its start draft, the composer focused. */
  startWithOptions(row: string): void;
  /** Open in VS Code. */
  command(row: string): void;
  /** Open report: the draft's artifact in its tab, else its file, or a draft stored as a file path, in a file tab. */
  report(row: string, draft: { artifact: string; file?: string } | { file: string }): void;
  /** History: the row's work item's History tab. */
  history(row: string): void;
  /** Opens the row's ticket (`ticket`) or a link by its index, `external` in a browser tab outside the page. */
  openLink(row: string, which: string, external: boolean): void;
}

export const RowMenuActionsContext = handlersContext<RowMenuActions>('A row menu');

/** A row menu's item: a `menu-row` button that runs `press` with the row's handlers. */
function MenuItem({ attrs, press, disabled, title, children }: { attrs: Record<string, string>; press: (actions: RowMenuActions, event: MouseEvent) => void; disabled: boolean; title: string | undefined; children: ComponentChildren }) {
  const actions = RowMenuActionsContext.use();

  return (
    <button type="button" role="menuitem" {...attrs} disabled={disabled} title={title} onClick={(event) => press(actions, event)}>
      {children}
    </button>
  );
}

/** What a row's menu and main control read of the page: whether an action runs, or the page is offline and could not send one (the operator's decision: no queue). */
export interface RowMenuState {
  acting: boolean;
  offline: boolean;
}

/** The four `RowMenuState`, one object each, so a list row drawn again only for a changed prop is not drawn again for an equal one. */
const STATES: readonly RowMenuState[] = [false, true].flatMap((acting) => [false, true].map((offline) => ({ acting, offline })));

/** The page's `RowMenuState`: whether a row's control runs, and the connection's dot. */
export const rowMenuState = (acting: boolean, connection: DotView | null | undefined): RowMenuState => {
  const offline = connection != null && connection.tone !== 'live';

  return STATES.find((one) => one.acting === acting && one.offline === offline)!;
};

/** Whether a row's actions wait. */
const waiting = (menu: RowMenuState): boolean => menu.acting || menu.offline;

/** Why a row's action waits while offline, as its tooltip. */
const offlineTitle = (menu: RowMenuState): string | undefined => (menu.offline ? 'This cannot be done while offline.' : undefined);

/** Whether a row has a menu (`menuRows`): any control, a report or VS Code, History for a work item in the list, its ticket or a link. */
export const hasRowMenu = (row: PageRow, list = true): boolean => row.actions.length + row.opens.length + row.links.length > 0 || row.url !== '' || (list && row.workItemId !== null);

/**
 * A row's menu, as rows of a `menu` list, grouped: the main control, the work controls, the
 * state controls, Add comment…, the order controls, what the row opens (Open in VS Code and Open report, History for a work item's row in the list, Open ticket and its
 * links, more than two of them in an Open link submenu, open while `links.open`), then the controls that ask first; empty when the row offers none. Each item names its
 * row, so a pool ticket's menu in the list runs as the header's does. An item chosen closes the menu (`close`) before it runs.
 */
export function menuRows(row: PageRow, menuState: RowMenuState, links: { open: boolean; toggle(): void }, close: () => void, startLabel: (row: string, list?: boolean) => string | null = () => 'Start', list = false): VNode[] {
  const actions = row.actions;
  const commands = row.opens;
  const key = rowKey(row);
  const item = (attrs: Record<string, string>, press: (actions: RowMenuActions, event: MouseEvent) => void, icon: string | null, label: string, after: ComponentChildren = null, classes = ''): VNode => (
    <li role="none">
      <MenuItem attrs={{ class: `menu-row${classes === '' ? '' : ` ${classes}`}`, 'data-row': key, ...attrs }} press={press} disabled={waiting(menuState)} title={offlineTitle(menuState) ?? attrs['title']}>
        <span class="menu-gutter" aria-hidden="true">{icon === null ? null : <span class={`codicon codicon-${icon}`}></span>}</span>
        <span class="title">{label}</span>
        {after}
      </MenuItem>
    </li>
  );
  const chosen = (press: (actions: RowMenuActions, event: MouseEvent) => void) => (on: RowMenuActions, event: MouseEvent): void => {
    close();
    press(on, event);
  };
  const act = (action: PageAction): VNode => item({ 'data-action': 'row-action', 'data-id': action.id }, chosen((on) => on.act(key, action.id, list)), action.icon, action.id === 'start' ? (startLabel(key, list) ?? action.label) : action.label);
  // Start is followed by Start with options…, which opens its start draft, a pool ticket's in the conversation's place; no Start shows while a
  // start of it is on its way.
  const started = (one: PageAction): VNode[] =>
    one.id !== 'start' ? [act(one)] : startLabel(key, list) === null ? [] : [act(one), item({ 'data-action': 'start-options' }, chosen((on) => on.startWithOptions(key)), 'settings', 'Start with options…')];
  // Continue in another harness… is the composer's model chip's last row, not a menu row.
  const grouped = (group: PageAction['group']): VNode[] => actions.filter((one) => one.group === group && one.id !== 'continue').flatMap(started);
  // A link's label can be free text a session reported, so a long one is cut, whole in its tooltip.
  const link = (which: string, label: string, icon: string | null, classes = ''): VNode =>
    item(
      { 'data-action': 'open-link', 'data-link': which, ...(label.length > LINK_LABEL_MAX ? { title: label } : {}) },
      chosen((on, event) => {
        event.preventDefault();
        on.openLink(key, which, event.ctrlKey || event.metaKey);
      }),
      icon,
      clipLabel(label),
      null,
      classes,
    );
  const submenu = [
    item({ 'data-action': 'link-menu', 'aria-haspopup': 'true', 'aria-expanded': String(links.open) }, () => links.toggle(), 'link-external', 'Open link', <span class={`codicon codicon-chevron-${links.open ? 'down' : 'right'}`} aria-hidden="true"></span>),
    ...(links.open ? row.links.map((one, index) => link(String(index), one.label, null, 'submenu-row')) : []),
  ];
  const opens = [
    // Open report opens its draft's artifact in its tab; Open in VS Code asks the server to start VS Code.
    ...commands.map((one) =>
      one.artifact !== undefined
        ? item({ 'data-action': 'row-report', 'data-artifact': one.artifact }, chosen((on) => on.report(key, { artifact: one.artifact!, ...(one.file === undefined ? {} : { file: one.file }) })), one.icon, one.label)
        : one.file !== undefined
          ? item({ 'data-action': 'row-report', 'data-file': one.file, title: one.file }, chosen((on) => on.report(key, { file: one.file! })), one.icon, one.label)
          : item({ 'data-action': 'row-command' }, chosen((on) => on.command(key)), one.icon, one.label),
    ),
    // History, which opens the work item's History tab and shows it, in the list's row menu (operator decision 2026-11-27: History is
    // a tab only on request; 2026-12-12: the header's menu leaves it to More), for every work item, since the tab shows its state without a ticket's History too; a pool ticket has no work item
    // open, so no tab to show it in.
    ...(row.workItemId === null || !list ? [] : [item({ 'data-action': 'row-history' }, chosen((on) => on.history(key)), 'history', 'History')]),
    ...(row.url === '' ? [] : [link('ticket', 'Open ticket', 'link-external')]),
    ...(row.links.length > MENU_LINKS ? submenu : row.links.map((one, index) => link(String(index), `Open ${one.label}`, 'link-external'))),
  ];
  const groups = [grouped('main'), grouped('work'), grouped('state'), grouped('notes'), opens, grouped('asking')].filter((group) => group.length > 0);

  return groups.flatMap((group, index) => (index === 0 ? group : [<Separator />, ...group]));
}

/**
 * A row's menu as a `menu` list (`menuRows`), which holds whether its Open link submenu is open; opening or closing it changes the menu's height,
 * so the menu is placed again (`placeInView`).
 */
export function RowMenu({ row, menuState, close, class: classes, label, focusable = false, list: inList = false }: { row: PageRow; menuState: RowMenuState; close: () => void; class: string; label: string; focusable?: boolean; list?: boolean }) {
  const [links, setLinks] = useState(false);
  const list = useRef<HTMLUListElement>(null);

  useLayoutEffect(() => {
    const menu = list.current?.closest<HTMLElement>('[data-menu]');

    if (menu != null) placeInView(menu);
  }, [links]);

  return (
    <ul ref={list} class={classes} role="menu" aria-label={label} tabIndex={focusable ? -1 : undefined}>
      {menuRows(row, menuState, { open: links, toggle: () => setLinks(!links) }, close, RowMenuActionsContext.use().startLabel, inList)}
    </ul>
  );
}

/**
 * The header's row actions: the row's main control as a button, then the row's menu (`RowMenu`) under an
 * ellipsis; nothing when the row offers none. The
 * menu closes when `closeOn` changes, as when another work item shows.
 */
function Actions({ row, dot, closeOn }: { row: PageRow | null; dot: DotView | null; closeOn: string }) {
  const rowActions = RowMenuActionsContext.use();
  const menuState = rowMenuState(useContext(ListShownContext).acting, dot);

  if (row === null || !hasRowMenu(row, false)) {
    return null;
  }

  const main = row?.actions.find((one) => one.group === 'main');
  // Start's label says whether it shows the start draft first; no Start shows while a start of the work item is on its way.
  const label = main === undefined ? null : main.id === 'start' ? rowActions.startLabel(rowKey(row!)) : main.label;

  return (
    <>
      {main === undefined || label === null ? null : (
        <button type="button" class="row-main" data-action="row-action" data-row={rowKey(row!)} data-id={main.id} disabled={waiting(menuState)} title={offlineTitle(menuState) ?? label} onClick={() => rowActions.act(rowKey(row!), main.id)}>
          <span class={`codicon codicon-${main.icon}`} aria-hidden="true"></span>
          <span class="row-main-label">{label}</span>
        </button>
      )}
      <Menu
        class="menu-anchor actions-anchor"
        closeOn={closeOn}
        button={(open, toggle) => (
          <button type="button" class="actions" data-action="actions" onClick={toggle} aria-haspopup="menu" aria-expanded={open} title="Work item actions" aria-label="Work item actions">
            <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
          </button>
        )}
      >
        {(close) =>
          row === null ? null : <RowMenu row={row} menuState={menuState} close={close} class="glass menu actions-menu" label="Work item actions" />
        }
      </Menu>
    </>
  );
}

/**
 * The approval note above the composer on a phone, where the header leaves Approve out (header.css): while the work item's main action is
 * Approve, the approval's summary as line 3 shows it (else the mark's words), Open report when it has a draft, and Approve, which Actions also
 * holds; both wait, as the menu's do, while a row action runs or the page is offline. Null otherwise.
 */
export function ApprovalNote({ row, dot }: { row: PageRow; dot: DotView | null }): VNode | null {
  const rowActions = RowMenuActionsContext.use();
  const menuState = rowMenuState(useContext(ListShownContext).acting, dot);
  const approve = row.actions.find((one) => one.group === 'main' && one.id === 'approve');

  if (approve === undefined) {
    return null;
  }

  const key = rowKey(row);
  const report = row.opens.find((one) => one.artifact !== undefined || one.file !== undefined);
  // Line 3 ends with the approval's summary and its age (readModel.ts), else the mark's words when it has none.
  const summary = row.details.at(-1) ?? null;

  return (
    <div class="session-note approval-note" role="status">
      <span class="codicon codicon-check state-icon tone-attention" aria-hidden="true"></span>
      <span class="session-note-text" title={summary?.title ?? undefined}>
        {summary?.text ?? row.mark?.title ?? 'Waiting for your approval.'}
      </span>
      {report === undefined ? null : (
        <button type="button" class="session-resume" data-action="row-report" disabled={waiting(menuState)} title={offlineTitle(menuState)} onClick={() => rowActions.report(key, report.artifact !== undefined ? { artifact: report.artifact, ...(report.file === undefined ? {} : { file: report.file }) } : { file: report.file! })}>
          {report.label}
        </button>
      )}
      <button type="button" class="approval-approve" data-action="row-action" data-row={key} data-id={approve.id} disabled={waiting(menuState)} title={offlineTitle(menuState)} onClick={() => rowActions.act(key, approve.id)}>
        {approve.label}
      </button>
    </div>
  );
}

/**
 * What the header draws: the selected work item's scope and the session shown, the server's harness descriptors (the list header's) for the
 * sessions' marks, the selected work item's row in the list, which carries its actions, null while the list lacks it, and the connection's dot,
 * none before the page first connected.
 */
export interface HeaderShown {
  readonly scope: ScopeView;
  readonly session: SessionView | null;
  readonly header?: PageHeader | null;
  readonly row?: PageRow | null;
  readonly dot?: DotView | null;
}

type Entry = NonNullable<ScopeView['workItem']>;
type SessionRow = NonNullable<Entry['sessions']>[number];

/**
 * A session's harness as its mark from the server's harness descriptors, the one the Harness and model chip shows, in the column after the state
 * codicon on the dropdown's button and every row, so the titles start at one edge; an empty mark of the same width with no harness.
 */
function SessionMark({ harness, state }: { harness: string | undefined; state: HeaderShown }) {
  return harness === undefined || harness === '' ? <span class="harness" aria-hidden="true"></span> : <HarnessMark harness={harness} mark={state.header?.harnesses.find((one) => one.id === harness)} />;
}

/**
 * An earlier session's row under its conversation's in the dropdown: its state codicon, harness's mark, CLI name and age, checked while the page
 * shows it; choosing it opens it, which changes nothing until a reply in it. `SessionLabel` draws it, as it draws the dropdown's button while the page shows it.
 */
function SessionRowButton({ entry, one, state, now, close }: { entry: Entry; one: SessionRow; state: HeaderShown; now: number; close: () => void }) {
  const actions = HeaderActionsContext.use();
  const shown = state.scope.earlier === true && state.scope.sessionId === one.sessionId;
  const icon = shown ? stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit) : stateIcon(one.state);

  return (
    <li role="none" key={one.sessionId}>
      <button type="button" class="menu-row conversation-row session-row" role="menuitemradio" aria-checked={shown} data-action="select-session" data-work-item={String(entry.workItemId)} data-session={one.sessionId} onClick={() => {
          close();
          actions.openSession(entry.workItemId, one.sessionId);
        }} title={`${one.title}, started ${ago(one.startedAt, now)}`}>
        <SessionLabel icon={icon} mark={<SessionMark harness={one.harness} state={state} />} title={one.title} />
        <span class="menu-note">{ago(one.startedAt, now)}</span>
      </button>
    </li>
  );
}

/** A session's state codicon, harness's mark and name, alike on every row of the dropdown and on its button. */
function SessionLabel({ icon, mark, title }: { icon: { icon: string; text: string; tone?: string }; mark: VNode; title: string }) {
  return (
    <>
      <Codicon {...icon} />
      {mark}
      <span class="title">{title}</span>
    </>
  );
}

/** Whether the page's session is this entry's: only while it shows the current one, not an earlier one. */
const showsCurrent = (entry: Entry, state: HeaderShown): boolean => entry.workItemId === state.scope.workItemId && state.scope.earlier !== true;

/** A conversation's state codicon: the page's session's while it shows it, else the entry's. */
const conversationIcon = (entry: Entry, state: HeaderShown) => (showsCurrent(entry, state) ? stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit) : stateIcon(entry.state));

/** A conversation's harness: the page's session's while it shows it, else the entry's. */
const conversationHarness = (entry: Entry, state: HeaderShown): string | undefined => (showsCurrent(entry, state) ? (state.session?.harness ?? entry.harness) : entry.harness);

/**
 * The dropdown's button: the state codicon, the harness's mark, the work item's icon tile where it has an icon, and the work item's title over
 * the session's name, muted and left out when it is the title.
 */
function PickerLabel({ icon, mark = <span class="harness" aria-hidden="true"></span>, tile = null, title, session }: { icon: VNode; mark?: VNode; tile?: VNode | null; title: string; session?: string | undefined }) {
  return (
    <>
      {icon}
      {mark}
      {tile}
      <span class="picker-text">
        <span class="title">{title}</span>
        {session === undefined || session === title ? null : <span class="picker-session">{session}</span>}
      </span>
    </>
  );
}

/**
 * A conversation as each of the dropdown's rows draws it: its current session's state
 * codicon, harness's mark and name as its CLI gives it (`sessionTitle`, the work item's title from a server that sends none), for the selected work item.
 */
function ConversationLabel({ entry, state }: { entry: Entry; state: HeaderShown }) {
  return (
    <>
      <SessionLabel icon={conversationIcon(entry, state)} mark={<SessionMark harness={conversationHarness(entry, state)} state={state} />} title={entry.sessionTitle ?? entry.title} />
    </>
  );
}


/** The header: the selected work item's session dropdown, its button drawn as its rows are, and the row's actions. */
export function renderHeader(state: HeaderShown, now = Date.now(), drafting = false): VNode {
  return <Header state={state} now={now} drafting={drafting} />;
}

/** `drafting`: whether New session in this work item…'s draft shows in the shown work item, in place of its current session until its first message starts one. */
function Header({ state, now, drafting }: { state: HeaderShown; now: number; drafting: boolean }) {
  const actions = HeaderActionsContext.use();
  const scope = state.scope;
  const selected = scope.workItem;
  const earlier = scope.earlier === true ? (selected?.sessions?.find((one) => one.sessionId === scope.sessionId) ?? null) : null;
  // The button shows the work item's title over the session its row names; its tooltip names both, and the ticket's title while the work item has a name.
  const shownName = earlier?.title ?? selected?.sessionTitle;
  const title = selected?.title ?? scope.title;
  const named = titleTooltip({ title, sourceTitle: state.row?.sourceTitle });
  const look = state.row?.tile;
  const tile = look?.icon == null && look?.letter == null ? null : <WorkTile icon={look.icon} letter={look.letter} color={look.color} class="header-tile" />;
  const tooltip = shownName === undefined || shownName === title ? named : `${shownName} · ${named}`;
  // The dropdown and the actions menu close when another work item shows.
  const shown = String(scope.workItemId ?? '');
  const pickerMenu = (close: () => void) => (
    <ul class="glass menu conversation-menu" role="menu" aria-label="Sessions">
      {selected === null ? null : <>
        <li role="none">
          <button
            type="button"
            class="menu-row conversation-row"
            role="menuitemradio"
            aria-checked={scope.earlier !== true && !drafting}
            data-action="select"
            data-work-item={String(selected.workItemId)}
            onClick={() => {
              close();
              actions.open(selected.workItemId);
            }}
          >
            <ConversationLabel entry={selected} state={state} />
          </button>
        </li>
        {(selected.sessions ?? []).map((one) => <SessionRowButton entry={selected} one={one} state={state} now={now} close={close} />)}
      </>}
      <Separator />
      <li role="none">
        <button
          type="button"
          class="menu-row new-row"
          role="menuitem"
          data-action="new-conversation"
          onClick={() => {
            close();
            actions.newSession();
          }}
        >
          <span class="menu-gutter" aria-hidden="true">
            <span class="codicon codicon-add"></span>
          </span>
          <span class="title">New session in this work item…</span>
        </button>
      </li>
    </ul>
  );
  return (
    <header class="header">
      <button type="button" class="icon back-toggle" data-action="back" onClick={actions.back} title="Back to work items" aria-label="Back to work items">
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      <Menu
        class="menu-anchor picker-anchor"
        closeOn={shown}
        button={(open, toggle) => (
          <button type="button" class="picker" data-action="picker" onClick={toggle} aria-haspopup="menu" aria-expanded={open} title={drafting ? `New session · ${title}` : tooltip}>
            {drafting ? (
              <PickerLabel icon={<span class="codicon codicon-add state-icon tone-muted" aria-hidden="true"></span>} tile={tile} title={title} session="New session" />
            ) : earlier !== null ? (
              <PickerLabel icon={<Codicon {...stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit)} />} mark={<SessionMark harness={state.session?.harness ?? earlier.harness} state={state} />} tile={tile} title={title} session={earlier.title} />
            ) : selected === null ? (
              <PickerLabel icon={<Codicon {...stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit)} />} tile={tile} title={title} />
            ) : (
              <PickerLabel icon={<Codicon {...conversationIcon(selected, state)} />} mark={<SessionMark harness={conversationHarness(selected, state)} state={state} />} tile={tile} title={title} session={selected.sessionTitle} />
            )}
            <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
          </button>
        )}
      >
        {pickerMenu}
      </Menu>
      <Actions row={state.row ?? null} dot={state.dot ?? null} closeOn={shown} />
      <ConnectionDot dot={state.dot} />
    </header>
  );
}

/**
 * A pool ticket's head, while the page shows its ticket in the Browser pane: its title in the dropdown's place, as it has no
 * conversation, and its row's actions.
 */
export function renderPoolHead(row: PageRow, dot: DotView | null): VNode {
  return <PoolHead row={row} dot={dot} />;
}

function PoolHead({ row, dot }: { row: PageRow; dot: DotView | null }) {
  return (
    <header class="header pool-head">
      {/* Drawn as the picker a work item's head has, so the head keeps its height. */}
      <button type="button" class="picker opening-title" title={titleTooltip(row)} tabindex={-1} disabled>
        <span class="title">{row.title}</span>
      </button>
      <Actions row={row} dot={dot} closeOn={rowKey(row)} />
      <ConnectionDot dot={dot} />
    </header>
  );
}

/**
 * The head of a draft in the conversation's place, the list header's New session or a pool ticket's start: its name in the dropdown's place, and
 * Back on a phone.
 */
export function renderNewSessionHead(dot: DotView | null, title = 'New session', icon = 'add'): VNode {
  return <NewSessionHead dot={dot} title={title} icon={icon} />;
}

function NewSessionHead({ dot, title, icon }: { dot: DotView | null; title: string; icon: string }) {
  const actions = HeaderActionsContext.use();

  return (
    <header class="header new-session-head">
      <button type="button" class="icon back-toggle" data-action="back" onClick={actions.back} title="Back to work items" aria-label="Back to work items">
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      {/* Drawn as the picker a work item's head has, so the head keeps its height. */}
      <button type="button" class="picker opening-title" tabindex={-1} disabled>
        <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
        <span class="title">{title}</span>
      </button>
      <ConnectionDot dot={dot} />
    </header>
  );
}

/** The session state's codicon and its words. */
export function stateIcon(state: SessionView['state'] | null | undefined, waitingFor: SessionView['waitingFor'] = null, limit: SessionView['limit'] = null): { icon: string; text: string; tone: IconTone } {
  // A session waiting for a usage limit to reset.
  if (limit != null) {
    const when = timeAt(limit.until, Date.now());

    return { icon: SESSION_ICONS.limited, text: `${limit.throttle === true ? 'Rate limited' : 'Usage limit'} · ${limit.retry ? 'retries' : 'resumes'} ${when}`, tone: SESSION_TONES.limited };
  }

  const kind = sessionIcon(state, waitingFor);

  return { icon: SESSION_ICONS[kind], text: SESSION_WORDS[kind], tone: SESSION_TONES[kind] };
}

/** Each session icon in words. */
const SESSION_WORDS: Record<SessionIcon, string> = {
  question: 'Waiting for your answer',
  limited: 'Usage limit',
  permission: 'Waiting for permission',
  running: 'Working',
  idle: 'Idle',
  failed: 'Failed',
  starting: 'Starting',
  ended: 'Ended',
  none: 'No session',
};
