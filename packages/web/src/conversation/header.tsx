// The conversation's header: the selected work item's session dropdown and the row's actions.
import type { ComponentChildren, VNode } from 'preact';
import { useContext, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Menu, MenuButton, MenuRow, placeInView } from '../shell/menu.js';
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
import { ChildSessionMark, SubagentMark } from '../shell/childSessionMark.js';
import type { SubagentView } from '@volant/shared/routes/subagentRoutes';
import type { SubagentList } from './subagents.js';

/** The most links the menu lists by themselves; more go in its Open link submenu. */
const MENU_LINKS = 2;

/** A link's menu label, cut to `LINK_LABEL_MAX` with an ellipsis. */
function clipLabel(label: string): string {
  return label.length > LINK_LABEL_MAX ? `${label.slice(0, LINK_LABEL_MAX - 1).trimEnd()}…` : label;
}

/** A codicon with its words as tooltip and name; a session state's, with its tone, is drawn small and muted unless it needs attention. */
export function Codicon({ icon, text, tone }: { icon: string; text: string; tone?: string }) {
  const [name, modifier] = icon.split('~');

  return <span class={`codicon codicon-${name}${modifier === undefined ? '' : ` codicon-modifier-${modifier}`}${tone === undefined ? '' : ` state-icon tone-${tone}`}`} data-tip={text} role="img" aria-label={text}></span>;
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
  /** Reads the subagents of the work item's sessions, as the dropdown opens; absent where the environment has none to show. */
  readSubagents?(): void;
  /** Shows subagent `id` of session `sessionId` in the conversation's place. */
  openSubagent?(sessionId: string, id: string): void;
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
export function menuRows(row: PageRow, menuState: RowMenuState, links: { open: boolean; toggle(): void }, close: () => void, handlers: RowMenuActions, list: boolean): VNode[] {
  const actions = row.actions;
  const commands = row.opens;
  const key = rowKey(row);
  const item = ({ title, ...attrs }: Record<string, string>, press: (actions: RowMenuActions, event: MouseEvent) => void, icon: string | null, label: string, after: ComponentChildren = null, classes?: string): VNode => (
    <li role="none">
      <MenuRow class={classes} data={{ 'data-row': key, ...attrs }} disabled={waiting(menuState)} title={offlineTitle(menuState) ?? title} icon={icon ?? undefined} label={label} onClick={(event) => press(handlers, event)}>
        {after}
      </MenuRow>
    </li>
  );
  const chosen = (press: (actions: RowMenuActions, event: MouseEvent) => void) => (on: RowMenuActions, event: MouseEvent): void => {
    close();
    press(on, event);
  };
  const act = (action: PageAction): VNode => item({ 'data-action': 'row-action', 'data-id': action.id }, chosen((on) => on.act(key, action.id, list)), action.icon, action.id === 'start' ? (handlers.startLabel(key, list) ?? action.label) : action.label);
  // Start is followed by Start with options…, which opens its start draft, a pool ticket's in the conversation's place; no Start shows while a
  // start of it is on its way.
  const started = (one: PageAction): VNode[] =>
    one.id !== 'start' ? [act(one)] : handlers.startLabel(key, list) === null ? [] : [act(one), item({ 'data-action': 'start-options' }, chosen((on) => on.startWithOptions(key)), 'settings', 'Start with options…')];
  const grouped = (group: PageAction['group']): VNode[] => actions.filter((one) => one.group === group).flatMap(started);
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
      {menuRows(row, menuState, { open: links, toggle: () => setLinks(!links) }, close, RowMenuActionsContext.use(), inList)}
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
        <button type="button" class="row-main" data-action="row-action" data-row={rowKey(row!)} data-id={main.id} disabled={waiting(menuState)} data-tip={offlineTitle(menuState) ?? label} onClick={() => rowActions.act(rowKey(row!), main.id)}>
          <span class={`codicon codicon-${main.icon}`} aria-hidden="true"></span>
          <span class="row-main-label">{label}</span>
        </button>
      )}
      <MenuButton anchor="menu-anchor actions-anchor" closeOn={closeOn} look="icon" class="actions" action="actions" name="Work item actions" title="Work item actions" icon="ellipsis">
        {(close) =>
          row === null ? null : <RowMenu row={row} menuState={menuState} close={close} class="glass menu actions-menu" label="Work item actions" />
        }
      </MenuButton>
    </>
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
  /** The work item's subagents as the dropdown shows them; absent where the environment has none to show. */
  readonly subagents?: SubagentMenu | null;
}

/** What the dropdown shows of the work item's subagents: each session's list, by session, and the subagent the conversation shows. */
export interface SubagentMenu {
  readonly lists: ReadonlyMap<string, SubagentList>;
  readonly shown: { readonly sessionId: string; readonly id: string; readonly subagent: SubagentView | null } | null;
}

type Entry = NonNullable<ScopeView['workItem']>;
type SessionRow = NonNullable<Entry['sessions']>[number];

/** A state as its codicon, words and tone. */
type StateLook = { icon: string; text: string; tone: IconTone };

/** The ring a state draws: turning at work, in its tone's color where it needs the operator or failed, whole while idle, else none, the logo dimmed. */
const ringOf = ({ icon, tone }: StateLook): string => (icon.endsWith('~spin') ? 'working' : tone !== 'muted' ? tone : icon === SESSION_ICONS.idle ? 'idle' : 'over');

/**
 * A session's or subagent's one mark, on the dropdown's button and every row: its harness's logo from the server's harness descriptors inside a
 * ring that shows its state, both in its name; the state's codicon in the same box with no such descriptor.
 */
function SessionRing({ harness, look, state }: { harness: string | undefined; look: StateLook; state: HeaderShown }) {
  const mark = state.header?.harnesses.find((one) => one.id === harness);

  if (mark === undefined) {
    return (
      <span class="session-ring">
        <Codicon {...look} />
      </span>
    );
  }

  const label = `${mark.label} · ${look.text}`;

  return (
    <span class={`session-ring ring-${ringOf(look)}`} role="img" aria-label={label} data-tip={label}>
      <HarnessMark harness={harness} mark={mark} tip={false} />
    </span>
  );
}

interface SubagentCount {
  readonly text: string;
  readonly live: boolean;
}

/** What one row of the dropdown shows and does; `open` opens its level, from the chevron at its end. */
interface ConversationRowProps {
  mark: VNode;
  name: string;
  detail: string;
  startedAt?: number | null;
  now: number;
  /** The subagents under it, in words, and whether any runs. */
  count: SubagentCount | null;
  shown: boolean;
  /** Whether it hangs from the connector line under its parent's row. */
  child: boolean;
  tip: string;
  class?: string;
  data: Record<string, string>;
  select: () => void;
  open?: (() => void) | null;
}

/**
 * A session's or subagent's row: its mark, its name over a muted detail, its age over its subagents' count, and in the last column a chevron
 * where it has a level to open, which selects nothing.
 */
function ConversationRow({ mark, name, detail, startedAt = null, now, count, shown, child, tip, class: own = '', data, select, open = null }: ConversationRowProps) {
  return (
    <li role="none" class={`${child ? 'child' : ''}${open === null ? '' : ' drill-item'}`.trim() || undefined}>
      <button type="button" class={`menu-row conversation-row${own}`} role="menuitemradio" aria-checked={shown} data-tip={tip} {...data} onClick={select}>
        {mark}
        <span class="row-text">
          <span class="title-text">{name}</span>
          <span class="row-note">{detail}</span>
        </span>
        <span class="row-end">
          {startedAt === null ? null : <span class="menu-note">{ago(startedAt, now)}</span>}
          {count === null ? null : <span class={`row-note sub-count${count.live ? ' sub-live' : ''}`}>{count.text}</span>}
        </span>
      </button>
      {open === null ? null : (
        <button type="button" class="menu-row drill-button" data-action="open-subagents" data-tip={`Show the subagents of ${name}`} aria-label={`Show the subagents of ${name}`} onClick={open}>
          <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
        </button>
      )}
    </li>
  );
}

/** A child session's tile on the dropdown's button, in the work item tile's place: the child mark on gray, naming the parent. */
function ChildTile({ parent }: { parent: string }) {
  const tip = `Child session, started by ${parent}`;

  return (
    <span class="work-tile tile-gray header-tile child-tile" role="img" aria-label={tip} data-tip={tip}>
      <ChildSessionMark />
    </span>
  );
}

/** An earlier or child session's row: its latest stage, else its state's words; choosing it opens it, which changes nothing until a reply in it. */
function SessionRowButton({ entry, one, state, now, close, child = one.parentId !== undefined, subShown = false, count, open = null }: { entry: Entry; one: SessionRow; state: HeaderShown; now: number; close: () => void; child?: boolean; subShown?: boolean; count: SubagentCount | null; open?: (() => void) | null }) {
  const actions = HeaderActionsContext.use();
  const shown = !subShown && state.scope.earlier === true && state.scope.sessionId === one.sessionId;
  const look = shown ? stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit) : listedState(one.state);
  const named = one.stage === undefined ? one.title : `${one.title} · ${one.stage}`;

  return (
    <ConversationRow
      class=" session-row"
      mark={<SessionRing harness={one.harness} look={look} state={state} />}
      name={one.title}
      detail={one.stage ?? look.text}
      startedAt={one.startedAt}
      now={now}
      count={count}
      shown={shown}
      child={child}
      tip={one.parentId === undefined ? named : `${named}, child of ${one.parentName ?? 'another session'}`}
      data={{ 'data-action': 'select-session', 'data-work-item': String(entry.workItemId), 'data-session': one.sessionId }}
      select={() => {
        close();
        actions.openSession(entry.workItemId, one.sessionId);
      }}
      open={open}
    />
  );
}

/**
 * The dropdown's session rows after the current one's: each child session under its parent, the current session's children first, then each
 * earlier session followed by its own children; a child whose parent is not listed comes last.
 */
export function nestedRows(currentId: string | null, sessions: readonly SessionRow[]): SessionRow[] {
  const childrenOf = (id: string | null) => sessions.filter((one) => one.parentId !== undefined && one.parentId === id);
  const rows = [...childrenOf(currentId), ...sessions.filter((one) => one.parentId === undefined).flatMap((one) => [one, ...childrenOf(one.sessionId)])];

  return [...rows, ...sessions.filter((one) => !rows.includes(one))];
}

/** Whether the page's session is this entry's: only while it shows the current one, not an earlier one. */
const showsCurrent = (entry: Entry, state: HeaderShown): boolean => entry.workItemId === state.scope.workItemId && state.scope.earlier !== true;

/** The state of a session the page does not show: the server sends only that it waits, not on what. */
const listedState = (state: SessionView['state'] | null): StateLook => (state === 'waiting' ? { ...stateIcon(state), text: 'Waiting on you' } : stateIcon(state));

/** A conversation's state: the page's session's while it shows it, else the entry's. */
const conversationIcon = (entry: Entry, state: HeaderShown) => (showsCurrent(entry, state) ? stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit) : listedState(entry.state));

/** A conversation's harness: the page's session's while it shows it, else the entry's. */
const conversationHarness = (entry: Entry, state: HeaderShown): string | undefined => (showsCurrent(entry, state) ? (state.session?.harness ?? entry.harness) : entry.harness);

/** The harness of one of the work item's sessions. */
const sessionHarness = (sessionId: string, state: HeaderShown): string | undefined => {
  const entry = state.scope.workItem;

  return entry === null ? undefined : entry.sessionId === sessionId ? conversationHarness(entry, state) : entry.sessions?.find((one) => one.sessionId === sessionId)?.harness;
};

/**
 * The dropdown's button: the session's mark, the work item's icon tile where it has an icon, and the work item's title over
 * the session's name, muted and left out when it is the title.
 */
function PickerLabel({ mark, tile = null, title, session }: { mark: VNode; tile?: VNode | null; title: string; session?: string | undefined }) {
  return (
    <>
      {mark}
      {tile}
      <span class="picker-text">
        <span class="title">{title}</span>
        {session === undefined || session === title ? null : <span class="picker-session">{session}</span>}
      </span>
    </>
  );
}

/** How recently a finished subagent started to show before the fold on its level. */
export const RECENT_SUBAGENT_MS = 15 * 60_000;

/** Each state of a subagent. */
const SUBAGENT_STATES: Record<SubagentView['state'], StateLook> = {
  running: { icon: 'loading~spin', text: 'Working', tone: 'muted' },
  finished: { icon: 'pass', text: 'Finished', tone: 'muted' },
  unknown: { icon: 'question', text: 'Not known: its session stopped before it said it finished', tone: 'muted' },
};

/** The subagents of one session, by the subagent each started under, with what the rows need. */
interface Tree {
  /** Each session's or subagent's subagents, by `levelKey`, running first, then newest first. */
  readonly children: ReadonlyMap<string, readonly SubagentView[]>;
  /** Each subagent by `levelKey`, with its session. */
  readonly byKey: ReadonlyMap<string, { readonly sessionId: string; readonly sub: SubagentView }>;
}

/** A level's key: a session's ID, or a session's subagent as `<session> <subagent>`. */
const levelKey = (sessionId: string, id: string | null): string => (id === null ? sessionId : `${sessionId} ${id}`);

function treeOf(lists: ReadonlyMap<string, SubagentList>): Tree {
  const children = new Map<string, SubagentView[]>();
  const byKey = new Map<string, { sessionId: string; sub: SubagentView }>();

  for (const [sessionId, list] of lists) {
    if (list.state !== 'ready') continue;

    const ids = new Set(list.subagents.map((one) => one.id));

    for (const sub of list.subagents) {
      const parent = levelKey(sessionId, sub.parent !== null && ids.has(sub.parent) ? sub.parent : null);

      byKey.set(levelKey(sessionId, sub.id), { sessionId, sub });
      children.set(parent, [...(children.get(parent) ?? []), sub]);
    }
  }

  for (const [key, subs] of children) children.set(key, [...subs].sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || (b.startedAt ?? 0) - (a.startedAt ?? 0)));
  return { children, byKey };
}

/** Every subagent under a level, at any depth. */
function under(tree: Tree, sessionId: string, key: string): SubagentView[] {
  return (tree.children.get(key) ?? []).flatMap((sub) => [sub, ...under(tree, sessionId, levelKey(sessionId, sub.id))]);
}

/** How many subagents a level has under it, in words, and how many run while any does; null with none. */
function subagentCount(tree: Tree, sessionId: string, at: string): SubagentCount | null {
  const all = under(tree, sessionId, at);
  const running = all.filter((one) => one.state === 'running').length;

  return all.length === 0 ? null : running > 0 ? { text: `${running} of ${all.length} running`, live: true } : { text: `${all.length} subagent${all.length === 1 ? '' : 's'}`, live: false };
}

/** The lineage of a level: its session's title, then each subagent above it, the level itself left out. */
function lineage(tree: Tree, sessionTitle: (sessionId: string) => string, at: string): string[] {
  const found = tree.byKey.get(at);

  if (found === undefined) return [];

  const parent = found.sub.parent === null || !tree.byKey.has(levelKey(found.sessionId, found.sub.parent)) ? null : levelKey(found.sessionId, found.sub.parent);

  return parent === null ? [sessionTitle(found.sessionId)] : [...lineage(tree, sessionTitle, parent), tree.byKey.get(parent)!.sub.label];
}

/** A path for one line: its first and last names, with `…` between them once it has more than two. */
export const shortPath = (names: readonly string[]): string[] => (names.length <= 2 ? [...names] : [names[0]!, '…', names.at(-1)!]);

/** The level the dropdown opens on for the subagent shown: its own while it has subagents, else the subagent above it's; null for the top. */
function homeLevel(tree: Tree, shown: SubagentMenu['shown'], childSession: (sessionId: string) => boolean): string | null {
  if (shown === null) return null;

  const key = levelKey(shown.sessionId, shown.id);

  if ((tree.children.get(key)?.length ?? 0) > 0) return key;

  const parent = tree.byKey.get(key)?.sub.parent ?? null;

  return parent !== null && tree.byKey.has(levelKey(shown.sessionId, parent)) ? levelKey(shown.sessionId, parent) : childSession(shown.sessionId) ? shown.sessionId : null;
}

/** A subagent's row, with its session's harness, its detail saying it is no session of its own: selecting shows it. */
function SubagentRow({ sessionId, sub, tree, state, child, now, select, open }: { sessionId: string; sub: SubagentView; tree: Tree; state: HeaderShown; child: boolean; now: number; select: () => void; open: (() => void) | null }) {
  const look = SUBAGENT_STATES[sub.state];
  const shown = state.subagents?.shown ?? null;

  return (
    <ConversationRow
      class=" session-row sub-row"
      mark={<SessionRing harness={sessionHarness(sessionId, state)} look={look} state={state} />}
      name={sub.label}
      detail={`Subagent · ${sub.task ?? look.text}`}
      startedAt={sub.startedAt}
      now={now}
      count={subagentCount(tree, sessionId, levelKey(sessionId, sub.id))}
      shown={shown?.sessionId === sessionId && shown.id === sub.id}
      child={child}
      tip={sub.task === null ? sub.label : `${sub.label} · ${sub.task}`}
      data={{ 'data-action': 'select-subagent', 'data-session': sessionId, 'data-subagent': sub.id }}
      select={select}
      open={open}
    />
  );
}

/**
 * A level's subagents: those that run or started in the last `RECENT_SUBAGENT_MS`, then one row that shows or hides the earlier ones in place.
 * One earlier subagent is listed itself, as are the earlier ones on an `opened` level with no recent one, which would show nothing else.
 */
function SubagentRows({ sessionId, at, opened, tree, state, now, unfolded, unfold, select, open }: { sessionId: string; at: string; opened: boolean; tree: Tree; state: HeaderShown; now: number; unfolded: boolean; unfold: () => void; select: (sessionId: string, id: string) => void; open: (key: string) => void }) {
  const all = tree.children.get(at) ?? [];
  const recent = (one: SubagentView): boolean => one.state === 'running' || (one.startedAt !== null && now - one.startedAt < RECENT_SUBAGENT_MS);
  const first = all.filter(recent);
  const earlier = all.filter((one) => !recent(one));
  const folds = earlier.length > 1 && !(opened && first.length === 0);
  const row = (sub: SubagentView) => {
    const key = levelKey(sessionId, sub.id);

    return <SubagentRow key={sub.id} sessionId={sessionId} sub={sub} tree={tree} state={state} child now={now} select={() => select(sessionId, sub.id)} open={(tree.children.get(key)?.length ?? 0) > 0 ? () => open(key) : null} />;
  };

  return (
    <>
      {first.map(row)}
      {folds ? (
        <li role="none" class="child">
          <button type="button" class="menu-row fold-row" role="menuitem" aria-expanded={unfolded} data-action="unfold-subagents" onClick={unfold}>
            <span class="title-text">
              {unfolded ? 'Hide' : 'Show'} {earlier.length} earlier subagents
            </span>
            <span class={`codicon codicon-chevron-${unfolded ? 'up' : 'down'}`} aria-hidden="true"></span>
          </button>
        </li>
      ) : null}
      {folds && !unfolded ? null : earlier.map(row)}
    </>
  );
}

/** A failed list's line under its session. */
function ListNote({ list }: { list: SubagentList | undefined }) {
  return list?.state === 'failed' ? (
    <li role="none" class="child menu-message sub-failed">
      {list.error}
    </li>
  ) : null;
}

/**
 * The dropdown's sessions, one level at a time. The top level is the work item's sessions, each child session under its parent, and each other
 * session's first subagents under it; a child session's or a subagent's level is a way back, its own row, then its subagents, so any depth takes
 * one indent. It opens on the shown subagent's level, and reads the subagents again each time it opens.
 */
function SessionLevels({ selected, state, now, close, drafting }: { selected: Entry; state: HeaderShown; now: number; close: () => void; drafting: boolean }) {
  const actions = HeaderActionsContext.use();
  const menu: SubagentMenu = state.subagents ?? { lists: new Map(), shown: null };
  const tree = treeOf(menu.lists);
  const sessions = selected.sessions ?? [];
  const childSession = (sessionId: string): boolean => sessions.some((one) => one.sessionId === sessionId && one.parentId !== undefined);
  const sessionTitle = (sessionId: string): string => (sessionId === selected.sessionId ? (selected.sessionTitle ?? selected.title) : (sessions.find((one) => one.sessionId === sessionId)?.title ?? 'Session'));
  const [level, setLevel] = useState<string | null>(() => homeLevel(tree, menu.shown, childSession));
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const subShown = menu.shown !== null;

  useLayoutEffect(() => void (state.subagents == null ? undefined : actions.readSubagents?.()), []);

  const select = (sessionId: string, id: string): void => {
    close();
    actions.openSubagent?.(sessionId, id);
  };
  const levelRows = (sessionId: string, at: string) => (
    <SubagentRows
      sessionId={sessionId}
      at={at}
      opened={level !== null}
      tree={tree}
      state={state}
      now={now}
      unfolded={unfolded.has(at)}
      unfold={() => setUnfolded(new Set([...unfolded].filter((one) => one !== at).concat(unfolded.has(at) ? [] : [at])))}
      select={select}
      open={setLevel}
    />
  );
  // The conversation by its current session, named as its CLI gives it (`sessionTitle`), or by the work item's title from a server that sends none.
  const currentName = selected.sessionTitle ?? selected.title;
  const currentRow = (
    <ConversationRow
      mark={<SessionRing harness={conversationHarness(selected, state)} look={conversationIcon(selected, state)} state={state} />}
      name={currentName}
      detail={selected.sessionId == null ? 'No session' : 'Current session'}
      now={now}
      count={selected.sessionId == null ? null : subagentCount(tree, selected.sessionId, selected.sessionId)}
      shown={state.scope.earlier !== true && !drafting && !subShown}
      child={false}
      tip={currentName}
      data={{ 'data-action': 'select', 'data-work-item': String(selected.workItemId) }}
      select={() => {
        close();
        actions.open(selected.workItemId);
      }}
    />
  );
  const sessionRow = (one: SessionRow, child = one.parentId !== undefined) => (
    <SessionRowButton
      key={one.sessionId}
      entry={selected}
      one={one}
      state={state}
      now={now}
      close={close}
      child={child}
      subShown={subShown}
      count={subagentCount(tree, one.sessionId, one.sessionId)}
      open={one.parentId !== undefined && level !== one.sessionId && (tree.children.get(one.sessionId)?.length ?? 0) > 0 ? () => setLevel(one.sessionId) : null}
    />
  );

  if (level !== null) {
    const found = tree.byKey.get(level);
    const sessionId = found?.sessionId ?? level;
    const own = found === undefined ? sessions.find((one) => one.sessionId === level) : undefined;
    const names = found === undefined ? [] : lineage(tree, sessionTitle, level);
    const parentLevel = found === undefined ? null : found.sub.parent !== null && tree.byKey.has(levelKey(sessionId, found.sub.parent)) ? levelKey(sessionId, found.sub.parent) : childSession(sessionId) ? sessionId : null;

    // A level whose subagent or child session is gone by the latest read shows the top level.
    if (found === undefined && own === undefined) {
      setLevel(null);
      return null;
    }

    return (
      <>
        <li role="none">
          <button type="button" class="menu-row back-row" role="menuitem" data-action="subagents-back" data-tip={names.length === 0 ? 'All sessions' : `Up to ${names.at(-1)}`} onClick={() => setLevel(parentLevel)}>
            <span class="menu-gutter" aria-hidden="true"></span>
            <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
            <span class="title crumbs">
              {names.length === 0 ? (
                <span class="crumb">All sessions</span>
              ) : (
                shortPath(names).map((name, index) => (
                  <>
                    {index === 0 ? null : <span class="codicon codicon-chevron-right crumb-sep" aria-hidden="true"></span>}
                    <span class="crumb">{name}</span>
                  </>
                ))
              )}
            </span>
          </button>
        </li>
        <Separator />
        {found === undefined ? (
          sessionRow(own!, false)
        ) : (
          <SubagentRow sessionId={sessionId} sub={found.sub} tree={tree} state={state} child={false} now={now} select={() => select(sessionId, found.sub.id)} open={null} />
        )}
        {levelRows(sessionId, level)}
        {found === undefined ? <ListNote list={menu.lists.get(sessionId)} /> : null}
      </>
    );
  }

  // Each session other than a child, with its child sessions under it, then its first subagents.
  const rows = nestedRows(selected.sessionId, sessions);
  const out = [currentRow];
  let group: string | null = selected.sessionId;
  const closeGroup = (): void => {
    if (group !== null) out.push(levelRows(group, group), <ListNote list={menu.lists.get(group)} />);
  };

  for (const one of rows) {
    if (one.parentId === undefined) {
      closeGroup();
      group = one.sessionId;
    }

    out.push(sessionRow(one));
    // A child session's subagents show on its own level; a list that could not be read says so under its row.
    if (one.parentId !== undefined) out.push(<ListNote list={menu.lists.get(one.sessionId)} />);
  }

  closeGroup();
  return <>{out}</>;
}

/** The subagent the conversation shows, with its state and the path to it from its session; null while it shows a session. */
function subagentShown(state: HeaderShown, selected: Entry | null): { label: string; state: SubagentView['state']; path: string } | null {
  const shown = state.subagents?.shown ?? null;

  if (shown === null) return null;

  const tree = treeOf(state.subagents!.lists);
  const title = (sessionId: string): string => (sessionId === selected?.sessionId ? (selected.sessionTitle ?? selected.title) : (selected?.sessions?.find((one) => one.sessionId === sessionId)?.title ?? state.session?.title ?? 'its session'));
  const names = tree.byKey.has(levelKey(shown.sessionId, shown.id)) ? lineage(tree, title, levelKey(shown.sessionId, shown.id)) : [title(shown.sessionId)];
  const sub = tree.byKey.get(levelKey(shown.sessionId, shown.id))?.sub ?? shown.subagent;

  return { label: sub?.label ?? 'Subagent', state: shown.subagent?.state ?? sub?.state ?? 'unknown', path: shortPath(names).join(' › ') };
}

/** A subagent's tile on the dropdown's button, in the work item tile's place: the subagent mark on gray, naming where it runs. */
function SubagentTile({ path }: { path: string }) {
  const tip = `Subagent of ${path}`;

  return (
    <span class="work-tile tile-gray header-tile child-tile" role="img" aria-label={tip} data-tip={tip}>
      <SubagentMark />
    </span>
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
  // A child session names the session that started it; the parent's row in the dropdown is the way back to it.
  const parentName = earlier?.parentId === undefined ? undefined : (state.session?.parent?.name ?? earlier.parentName ?? 'its parent session');
  // The button shows the work item's title over the session its row names; its tooltip names both, and the ticket's title while the work item has a name.
  const shownName = earlier?.title ?? selected?.sessionTitle;
  const title = selected?.title ?? scope.title;
  const named = titleTooltip({ title, sourceTitle: state.row?.sourceTitle });
  const look = state.row?.tile;
  const tile = look?.icon == null && look?.letter == null ? null : <WorkTile icon={look.icon} letter={look.letter} color={look.color} class="header-tile" />;
  const tooltip = shownName === undefined || shownName === title ? named : `${shownName} · ${named}`;
  // The subagent shown in the session's place: its name over the path to it.
  const subagent = subagentShown(state, selected);
  // The dropdown and the actions menu close when another work item shows.
  const shown = String(scope.workItemId ?? '');
  const pickerMenu = (close: () => void) => (
    <ul class={`glass menu conversation-menu${state.subagents == null ? '' : ' levels'}`} role="menu" aria-label="Sessions">
      {selected === null ? null : <SessionLevels selected={selected} state={state} now={now} close={close} drafting={drafting} />}
      <Separator />
      <li role="none">
        <MenuRow
          class="new-row"
          action="new-conversation"
          lead={<span class="codicon codicon-add" aria-hidden="true"></span>}
          label="New session in this work item…"
          onClick={() => {
            close();
            actions.newSession();
          }}
        />
      </li>
    </ul>
  );
  return (
    <header class="header">
      <button type="button" class="icon back-toggle" data-action="back" onClick={actions.back} data-tip="Back to work items" aria-label="Back to work items">
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      <Menu
        class="menu-anchor picker-anchor"
        closeOn={shown}
        button={(open, toggle) => (
          <button type="button" class="picker" data-action="picker" onClick={toggle} aria-haspopup="menu" aria-expanded={open} data-tip={drafting ? named : tooltip}>
            {drafting ? (
              <PickerLabel mark={<span class="session-ring"><span class="codicon codicon-add state-icon tone-muted" aria-hidden="true"></span></span>} tile={tile} title={title} session="New session" />
            ) : subagent !== null ? (
              <PickerLabel mark={<SessionRing harness={state.session?.harness} look={SUBAGENT_STATES[subagent.state]} state={state} />} tile={<SubagentTile path={subagent.path} />} title={title} session={`${subagent.label} · from ${subagent.path}`} />
            ) : earlier !== null ? (
              <PickerLabel mark={<SessionRing harness={state.session?.harness ?? earlier.harness} look={stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit)} state={state} />} tile={parentName === undefined ? tile : <ChildTile parent={parentName} />} title={title} session={parentName === undefined ? earlier.title : `${earlier.title} · from ${parentName}`} />
            ) : selected === null ? (
              <PickerLabel mark={<SessionRing harness={state.session?.harness} look={stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit)} state={state} />} tile={tile} title={title} />
            ) : (
              <PickerLabel mark={<SessionRing harness={conversationHarness(selected, state)} look={conversationIcon(selected, state)} state={state} />} tile={tile} title={title} session={selected.sessionTitle} />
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
      <button type="button" class="picker opening-title" data-tip={titleTooltip(row)} tabindex={-1} disabled>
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
export function renderNewSessionHead(dot: DotView | null, title?: string, icon = 'add'): VNode {
  return <NewSessionHead dot={dot} title={title} icon={icon} />;
}

/** The head of a draft in the conversation's place; with no title, New session's, whose stage heading names it (`untitled`, newSession.css). */
function NewSessionHead({ dot, title, icon }: { dot: DotView | null; title: string | undefined; icon: string }) {
  const actions = HeaderActionsContext.use();

  return (
    <header class={`header new-session-head${title === undefined ? ' untitled' : ''}`}>
      <button type="button" class="icon back-toggle" data-action="back" onClick={actions.back} data-tip="Back to work items" aria-label="Back to work items">
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      {/* Drawn as the picker a work item's head has, so the head keeps its height. */}
      <button type="button" class="picker opening-title" tabindex={-1} disabled>
        <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
        <span class="title">{title ?? 'New session'}</span>
      </button>
      <ConnectionDot dot={dot} />
    </header>
  );
}

/** The session state's codicon and its words. */
export function stateIcon(state: SessionView['state'] | null | undefined, waitingFor: SessionView['waitingFor'] = null, limit: SessionView['limit'] = null): StateLook {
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
