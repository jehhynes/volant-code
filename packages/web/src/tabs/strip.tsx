// A strip's tabs: each tab and More as the conversation's strip and the side column's draw them, from the
// tabs the kinds give (each kind in its feature's folder).
import { cloneElement } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { Menu } from '../shell/menu.js';
import { useSlice } from '../shell/store.js';
import type { Readable } from '../shell/store.js';
import { fitTabs, stripTabs, UNMEASURED } from './tabs.js';
import type { MoreRow, PaneContext, StripKind, StripLayout, TabFit, TabView } from './tabs.js';

/**
 * A tab, drawn alike in the strip and in the side column's switch: its codicon and its label, cut but never hidden (tabs.css), its name also its
 * tooltip and accessible name; with the unread dot ([Unread]) on its icon's corner while `unread`.
 */
export function TabButton({ selected, label, icon, unread = false, attrs, onClick }: { selected: boolean; label: string; icon: string; unread?: boolean; attrs: Record<string, string>; onClick?: () => void }) {
  return (
    <button class={`tab${selected ? ' selected' : ''}`} type="button" role="tab" {...attrs} onClick={onClick} aria-selected={selected} tabindex={selected ? 0 : -1} title={label} aria-label={unread ? `${label}, unread` : label}>
      <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
      {unread ? <UnreadDot /> : null}
      <span class="tab-label">{label}</span>
    </button>
  );
}

/** The unread mark's dot, named for a screen reader and on hover. */
export function UnreadDot({ label = 'Unread' }: { label?: string }) {
  return <span class="unread-dot" role="img" title={label} aria-label={label}></span>;
}

/** How a strip draws: the room its tabs have, the list row whose tabs it shows, and the page's kinds of tab, in strip order. */
export interface TabStripOptions {
  /** The strip's room (`fitTabs`), unmeasured by default, which shows every tab: as measured, which the strip follows (`fitting`), or fixed. */
  fit?: TabFit | Readable<TabFit>;
  /** The list row whose tabs the strip shows (`rowKey`), a work item's or a pool ticket's: More's menu closes when another shows. */
  row: string;
  kinds: readonly StripKind[];
  /** What a fixed tab's press does (`PaneContext.pick`). */
  pick(id: string): void;
}

/**
 * A row of the More menu: its icon, its label, with the unread dot while `unread`, and its age in a column; `type`, what it opens, names it for
 * screen readers only. A row whose tab is selected is marked (`selected`).
 */
export function MenuRow({ attrs, icon, label, type = '', note = '', unread = false, selected = false, title, onClick }: { attrs: Record<string, string>; icon: ComponentChildren; label: string; type?: string; note?: string; unread?: boolean; selected?: boolean; title?: string | undefined; onClick?: () => void }) {
  const named = [label, ...(unread ? ['unread'] : []), ...(type === '' ? [] : [type]), ...(note === '' ? [] : [note])].join(', ');

  return (
    <button class={`menu-row${selected ? ' selected' : ''}`} type="button" role="menuitem" {...attrs} aria-current={selected ? 'true' : undefined} title={title} aria-label={named} onClick={onClick}>
      <span class="menu-gutter">{icon}</span>
      <span class="title">
        <span class="title-text">{label}</span>
        {unread ? <UnreadDot /> : null}
      </span>
      <span class="menu-note">{note}</span>
    </button>
  );
}

/** The attribute that names a fixed tab: `data-side` in the column's strip, `data-tab` in the conversation's. */
export const fixedAttr = (layout: StripLayout): 'data-side' | 'data-tab' => (layout === 'wide' ? 'data-side' : 'data-tab');

/** A fixed tab, named by its kind's id (`TabKind.id`), drawn as a plain tab and listed in More by its icon and label. */
export function fixedTab(tab: string, label: string, icon: string, context: PaneContext, fit: number, unread = false): TabView {
  const attr = fixedAttr(context.layout);
  const selected = context.shown === tab;

  return {
    id: tab,
    fit,
    selected,
    unread,
    closable: false,
    subject: '',
    tab: () => TabButton({ selected, label, icon, unread, attrs: { [attr]: tab }, onClick: () => context.pick(tab) }),
    row: () => <MenuRow attrs={{ [attr]: tab }} icon={<span class={`codicon codicon-${icon}`} />} label={label} unread={unread} onClick={() => context.pick(tab)} />,
  };
}

/**
 * A fixed tab with a close mark, as an artifact's, named by its kind's id: closing runs `closeTab` with whether the tab held the focus. It is
 * closed and listed in More by its kind (`StripKind.more`).
 */
export function closableTab(tab: string, label: string, icon: string, context: PaneContext, fit: number, unread: boolean, closeTab: (focused: boolean) => void): TabView {
  const attr = fixedAttr(context.layout);
  const selected = context.shown === tab;

  return {
    id: tab,
    fit,
    selected,
    unread,
    closable: true,
    subject: '',
    tab: () => (
      <span class={`tab ${tab}-tab${selected ? ' selected' : ''}`} role="presentation">
        <button class="tab-open" type="button" role="tab" {...{ [attr]: tab }} onClick={() => context.pick(tab)} aria-selected={selected} tabindex={selected ? 0 : -1} title={label} aria-label={unread ? `${label}, unread` : label}>
          <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
          {unread ? <UnreadDot /> : null}
          <span class="tab-label">{label}</span>
        </button>
        <button
          class="tab-close"
          type="button"
          data-action={`close-${tab}`}
          aria-label={`Close ${label}`}
          title="Close"
          tabindex={selected ? 0 : -1}
          onClick={(event) => closeTab(event.currentTarget.closest(`.${tab}-tab`)?.contains(document.activeElement) === true)}
        >
          <span class="codicon codicon-close" aria-hidden="true"></span>
        </button>
      </span>
    ),
    row: () => <MenuRow attrs={{ [attr]: tab }} icon={<span class={`codicon codicon-${icon}`} />} label={label} unread={unread} onClick={() => context.pick(tab)} />,
  };
}

/**
 * More's Show more row, which shows or hides the archived rows under it, and how many there are; it is no row to choose, so the menu stays open.
 */
function ArchivedRow({ count, shown, toggle }: { count: number; shown: boolean; toggle: () => void }) {
  const label = shown ? 'Show less' : 'Show more';

  return (
    <button class="menu-row archived-toggle" type="button" role="menuitem" data-action="archived-artifacts" aria-expanded={shown} aria-label={`${label}, ${count}`} onClick={toggle}>
      <span class="menu-gutter">
        <span class={`codicon codicon-chevron-${shown ? 'down' : 'right'}`} aria-hidden="true"></span>
      </span>
      <span class="title">
        <span class="title-text">{label}</span>
        <span class="count">{count}</span>
      </span>
      <span class="menu-note"></span>
    </button>
  );
}

/** What More lists in its first group: a tab the strip does not show, or a closed tab's row (`MoreRow.leads`). */
type Listed = Pick<TabView, 'unread' | 'row'>;

/**
 * More's open menu, drawn anew each time it opens, so its archived rows start hidden: the other tabs the strip does not show, then the kinds' rows
 * (`rows`), as the artifacts by latest change, then the Show more row over the archived ones.
 */
function MoreRows({ others, rows, archived, close }: { others: ReadonlyArray<Listed>; rows: ReadonlyArray<MoreRow>; archived: ReadonlyArray<MoreRow>; close: () => void }) {
  const [archiveShown, setArchiveShown] = useState(false);

  return (
    <div class="menu glass tab-menu" role="menu" aria-label="More tabs" onClickCapture={(event) => (event.target as Element).closest('.menu-row:not(.archived-toggle)') !== null && close()}>
      {others.map((tab) => tab.row())}
      {others.length > 0 && rows.length > 0 ? <div class="menu-separator" role="separator"></div> : null}
      {rows.map((one) => one.row())}
      {archived.length > 0 && others.length + rows.length > 0 ? <div class="menu-separator" role="separator"></div> : null}
      {archived.length > 0 ? <ArchivedRow count={archived.length} shown={archiveShown} toggle={() => setArchiveShown(!archiveShown)} /> : null}
      {archiveShown ? archived.map((one) => one.row()) : null}
    </div>
  );
}

/**
 * More, at the strip's end while some tabs do not fit or a kind has rows of its own for it (`StripKind.more`), as the artifacts: its icon, with
 * the unread dot on its corner while a row whose tab is not in the strip (`shown`) is unread, as a tab's, and how many of its rows have no tab
 * in the strip in its name and tooltip. Its menu lists each tab the strip does not show that no kind's row stands for (`others`), in strip
 * order, then the kinds' rows (`rows`) in their own order, whether or not their tabs show, then the Show more row, under which the archived rows
 * show once it is pressed; a row does what its tab does. The menu closes as a row is chosen, when another tab or another row's tabs show, and
 * with More, so a More shown later starts closed, its archived rows hidden.
 */
function MoreMenu({ others, rows: given, shown, closeOn }: { others: ReadonlyArray<Listed>; rows: ReadonlyArray<MoreRow>; shown: ReadonlySet<string>; closeOn: string }) {
  const rows = given.filter((one) => one.archived !== true);
  const archived = given.filter((one) => one.archived === true);
  // A row whose tab shows in the strip is counted, and has its dot, there.
  const out = (one: MoreRow): boolean => one.tab === undefined || !shown.has(one.tab);
  const count = others.length + rows.filter(out).length;
  const title = count === 0 ? 'More' : `${count} more ${count === 1 ? 'tab' : 'tabs'}${archived.length > 0 ? `, ${archived.length} archived` : ''}`;
  const unreadCount = [...others, ...given.filter(out)].filter((one) => one.unread).length;

  return (
    <Menu
      as="span"
      class="tab-more"
      closeOn={closeOn}
      button={(open, toggle) => (
        <button class={`tab tab-more-button${open ? ' open' : ''}`} type="button" data-action="tab-menu" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={`${title}${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`} title={title}>
          <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
          {unreadCount > 0 ? <span class="unread-dot" aria-hidden="true"></span> : null}
        </button>
      )}
    >
      {(close) => <MoreRows others={others} rows={rows} archived={archived} close={close} />}
    </Menu>
  );
}

/** A fit that never changes, for a strip drawn from fixed numbers. */
const fixedFit = (fit: TabFit): Readable<TabFit> => ({ get: () => fit, subscribe: () => () => {} });

/**
 * A strip's tabs, in `stripTabs`' order for its layout: those that fit (`fitTabs`), and More at the end with the rest and the kinds' own rows,
 * a kind's row standing for its tab, hidden or not. It follows the strip's measured room (`fitting` in tabs.ts), so a new measure draws it again.
 */
function StripTabs({ context, strip }: { context: PaneContext; strip: TabStripOptions }) {
  const given = strip.fit ?? UNMEASURED;
  const fit = useSlice('get' in given ? given : fixedFit(given));
  const tabs = stripTabs(context, strip.kinds);
  // A new version or announcement moves an artifact's tab to the front (`byChange`); a browser without `moveBefore` drops the focus of a tab
  // moved, so it goes back to it.
  const focused = useRef<Element | null>(null);

  focused.current = document.activeElement?.getAttribute('role') === 'tab' ? document.activeElement : null;
  useLayoutEffect(() => {
    const was = focused.current;

    if (was instanceof HTMLElement && was.isConnected && (document.activeElement === null || document.activeElement === document.body)) {
      was.focus();
    }
  });
  const all = strip.kinds.flatMap((kind) => kind.more?.(context) ?? []);
  const rows = all.filter((one) => one.leads !== true);
  const { shown: fitted, hidden } = fitTabs(tabs, fit, all.length > 0);
  const owned = new Set(all.flatMap((one) => (one.tab === undefined ? [] : [one.tab])));
  const others: Listed[] = [...hidden.filter((tab) => !owned.has(tab.id)), ...all.filter((one) => one.leads === true)];

  // Each drawn tab names its id (`data-id`), by which the page measures it (`fitting`).
  return (
    <>
      {fitted.map((tab) => cloneElement(tab.tab(), { key: tab.id, 'data-id': tab.id }))}
      {others.length + rows.length > 0 ? <MoreMenu others={others} rows={rows} shown={new Set(fitted.map((tab) => tab.id))} closeOn={`${strip.row} ${tabs.find((tab) => tab.selected)?.id ?? ''}`} /> : null}
    </>
  );
}

/** A strip's tabs and More, drawn into its `nav`, with the tab of the kind `shown` names (`TabKind.id`) selected. */
export function stripContent(layout: StripLayout, shown: string, strip: TabStripOptions): VNode {
  return <StripTabs context={{ shown, layout, pick: strip.pick }} strip={strip} />;
}

/** Left and Right, Home and End move between a strip's tabs, as in a tab list; Enter or Space then chooses one. */
function tabKeys(event: KeyboardEvent): void {
  const tab = event.target instanceof HTMLElement && event.target.getAttribute('role') === 'tab' ? event.target : null;
  const tabs = tab === null ? [] : [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="tab"]')];

  if (tab !== null && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) && tabs.length > 1) {
    const at = tabs.indexOf(tab);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (at + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;

    tabs[next]!.focus();
    event.preventDefault();
  }
}

/**
 * The tab strip atop the column right of the conversation on a wide screen, in `stripTabs`' order (`stripContent`), with the tab of the kind
 * `shown` names (`TabKind.id`) selected; the conversation keeps its own pane beside it. `end`, as the maximize button, closes the strip.
 */
export function renderSideSwitch(shown: string, strip: TabStripOptions, end: ComponentChildren = null): VNode {
  return (
    <nav class="tabs side-switch" role="tablist" aria-label="Side panel" onKeyDown={tabKeys}>
      {stripContent('wide', shown, strip)}
      {end}
    </nav>
  );
}

/** The column's maximize button, at its strip's end: it covers the whole page with the column, or restores it. */
export function renderMaximize(maximized: boolean, toggle: () => void): VNode {
  const label = maximized ? 'Restore panel' : 'Maximize panel';

  return (
    <button type="button" class="tab panel-max" data-action="panel-max" onClick={toggle} title={label} aria-label={label} aria-controls="detail">
      <span class={`codicon codicon-${maximized ? 'screen-normal' : 'screen-full'}`} aria-hidden="true"></span>
    </button>
  );
}

/** The strip over a pool ticket's Browser pane, its link tabs shown, fitted with More as any strip (`stripContent`). */
export function renderPoolTabs(strip: TabStripOptions): VNode {
  return (
    <nav class="tabs" role="tablist" onKeyDown={tabKeys}>
      {stripContent('wide', 'browser', strip)}
    </nav>
  );
}

/** The conversation's tab strip on a narrower screen: Agent, then the column's tabs in the same order (`stripContent`), with the tab of the kind `shown` names selected. */
export function renderTabs(shown: string, strip: TabStripOptions): VNode {
  return (
    <nav class="tabs" role="tablist" onKeyDown={tabKeys}>
      {stripContent('narrow', shown, strip)}
    </nav>
  );
}
