// A strip tab's menu, which a right click, a long press, the Menu key or Shift+F10 opens, and a middle click, which closes the tab.
import type { HTMLAttributes, VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { copyText } from '../shell/clipboard.js';
import { Menu, MenuRow } from '../shell/menu.js';
import { showToast } from '../shell/toast.js';
import type { TabView } from './tabs.js';

/** How long a touch holds a tab before its menu opens: iOS sends no `contextmenu` for a long press. */
const LONG_PRESS_MS = 500;
/** How far a finger may drift and still hold the tab. */
const DRIFT_PX = 10;

/** What a tab's menu and a middle click do in the strip that draws them. */
export interface TabMenuActions {
  /** Closes the tabs, each with a close mark; where that closes the selected tab, `keep` is chosen, or without it a neighbor shows. */
  close(ids: readonly string[], keep: TabView | null, focused?: boolean): void;
  /** What opens the tab in a window of its own; null for a tab that has none. */
  openWindow(tab: TabView): (() => void) | null;
  /** Opens a web address in a normal browser tab. */
  browse(url: string): void;
}

const ids = (tabs: readonly TabView[]): string[] => tabs.map((one) => one.id);

/** The rows of `tab`'s menu, among the strip's `tabs`, those it shows first; a close row that would close nothing is disabled. */
function Rows({ tab, tabs, actions, close }: { tab: TabView; tabs: readonly TabView[]; actions: TabMenuActions; close: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  const closable = tabs.filter((one) => one.closable);
  const others = closable.filter((one) => one.id !== tab.id);
  const right = tabs.slice(tabs.findIndex((one) => one.id === tab.id) + 1).filter((one) => one.closable);
  const { copy, web } = tab;
  const openWindow = actions.openWindow(tab);
  const run = (action: () => void) => (): void => {
    close();
    action();
  };

  // It takes the focus with no row chosen, so Enter alone runs nothing and Down or Up chooses the first or last row.
  useLayoutEffect(() => menu.current?.focus({ preventScroll: true }), [tab.id]);

  return (
    <div ref={menu} class="menu glass" role="menu" tabIndex={-1} aria-label={t('tabs.menu.label', { name: tab.label })} onContextMenu={(event) => event.preventDefault()}>
      {tab.closable ? <MenuRow action="tab-close" icon="close" label={t('common.close.label')} onClick={run(() => actions.close([tab.id], null))} /> : null}
      <MenuRow action="tab-close-others" label={t('tabs.menu.closeOthers.label')} disabled={others.length === 0} onClick={run(() => actions.close(ids(others), tab))} />
      <MenuRow action="tab-close-right" label={t('tabs.menu.closeRight.label')} disabled={right.length === 0} onClick={run(() => actions.close(ids(right), tab))} />
      <MenuRow action="tab-close-all" label={t('tabs.menu.closeAll.label')} disabled={closable.length === 0} onClick={run(() => actions.close(ids(closable), null))} />
      {openWindow === null && web === undefined ? null : <div class="menu-separator" role="separator"></div>}
      {openWindow === null ? null : <MenuRow action="tab-window" icon="link-external" label={t('files.openWindow.label')} onClick={run(openWindow)} />}
      {web === undefined ? null : <MenuRow action="tab-browse" icon="globe" label={t('tabs.browser.open.label')} onClick={run(() => actions.browse(web))} />}
      {copy === undefined ? null : (
        <>
          <div class="menu-separator" role="separator"></div>
          <MenuRow
            action="tab-copy"
            icon="copy"
            label={t(copy.what === 'link' ? 'tabs.browser.copyLink.label' : 'files.head.copyPath.label')}
            onClick={run(() => void copyText(copy.text).then((ok) => ok || showToast(t('app.copy.refused.error'))))}
          />
        </>
      )}
    </div>
  );
}

/** The tab a menu is open for, by its id, and where in the strip it opens. */
interface OpenFor {
  readonly id: string;
  readonly left: number;
  readonly top: number;
}

/** The strip's one tab menu, and what each tab's element takes to open it (`props`). */
export function useTabMenu(tabs: readonly TabView[], actions: TabMenuActions, row: string): { props(tab: TabView): HTMLAttributes<HTMLElement>; menu: VNode } {
  const [at, setAt] = useState<OpenFor | null>(null);
  const toggle = useRef<((event: Pick<Event, 'currentTarget'>, on?: boolean) => void) | null>(null);
  const isOpen = useRef(false);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number; opened: boolean } | null>(null);
  const shown = at === null ? undefined : tabs.find((one) => one.id === at.id);
  const release = (): void => clearTimeout(press.current?.timer);

  useEffect(() => release, []);

  /** Opens the menu of the tab `element` draws, at a point of the viewport, or under the tab. */
  const open = (tab: TabView, element: HTMLElement, point?: { x: number; y: number }): void => {
    const strip = element.parentElement!.getBoundingClientRect();
    const box = element.getBoundingClientRect();

    setAt({ id: tab.id, left: (point?.x ?? box.left) - strip.left, top: (point?.y ?? box.bottom) - strip.top });
    // The tab's own button gets the focus back.
    toggle.current?.({ currentTarget: element.matches('[role="tab"]') ? element : element.querySelector('[role="tab"]') }, true);
  };

  return {
    props: (tab) => ({
      onContextMenu: (event) => {
        event.preventDefault();
        // Windows can follow the Menu key's keydown with contextmenu after the menu has opened.
        if (isOpen.current && event.button !== 2) return;
        open(tab, event.currentTarget, { x: event.clientX, y: event.clientY });
      },
      onKeyDown: (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || !(event.shiftKey ? event.key === 'F10' : event.key === 'ContextMenu')) return;
        event.preventDefault();
        open(tab, event.currentTarget);
      },
      // A middle press would start the browser's autoscroll; the press a browser makes of a long press's release would take the focus from the
      // menu, which closes it.
      onMouseDown: (event) => {
        if (event.button === 1 || press.current?.opened === true) event.preventDefault();
      },
      onAuxClick: (event) => {
        if (event.button === 1 && tab.closable) actions.close([tab.id], null);
      },
      onPointerDown: (event) => {
        release();
        press.current = null;
        if (event.pointerType !== 'touch') return;

        const element = event.currentTarget;
        const { clientX: x, clientY: y } = event;
        const held = { x, y, opened: false, timer: setTimeout(() => {
          held.opened = true;
          open(tab, element, { x, y });
        }, LONG_PRESS_MS) };

        press.current = held;
      },
      onPointerMove: (event) => {
        if (press.current !== null && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > DRIFT_PX) release();
      },
      onPointerUp: release,
      onPointerCancel: release,
      // The click of a long press's release chooses no tab.
      onClickCapture: (event) => {
        if (press.current?.opened !== true) return;
        press.current = null;
        event.preventDefault();
        event.stopPropagation();
      },
    }),
    menu: (
      <Menu
        key="tab-point-menu"
        as="span"
        class="tab-point-menu"
        attrs={{ style: `left: ${at?.left ?? 0}px; top: ${at?.top ?? 0}px` }}
        closeOn={`${row} ${tabs.map((one) => one.id).join(' ')}`}
        button={(on, set) => {
          toggle.current = set;
          isOpen.current = on;
          return null;
        }}
      >
        {(close) => (shown === undefined ? null : <Rows tab={shown} tabs={tabs} actions={actions} close={() => close(true)} />)}
      </Menu>
    ),
  };
}
