// A menu: a button and the menu it opens, in one element. The menu holds whether it is open. It
// closes on Escape, which gives the focus back to its button, on a press outside it, when the focus moves out of it and when the page's window
// loses the focus; Up and Down move between its rows that show.
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { MENU_MAX_WIDTH, placeMenus } from './menuPlace.js';

/** A menu's rows. */
const ROWS = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

/** Whether a row shows: a menu can hide rows in one layout, as More's sources, which only a phone's menu lists. */
function shows(row: HTMLElement, menu: HTMLElement): boolean {
  for (let at: HTMLElement | null = row; at !== null && at !== menu; at = at.parentElement) {
    if (getComputedStyle(at).display === 'none') return false;
  }

  return true;
}

/** Places the menus under `anchor` in the viewport (`placeMenus`), each as wide as its CSS allows. */
export function placeInView(anchor: HTMLElement): void {
  placeMenus(anchor, { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }, (menu) => parseFloat(getComputedStyle(menu as unknown as Element).maxWidth) || MENU_MAX_WIDTH);
}

/**
 * In the page's tree, after all it draws: opens each open menu under `root` down and to the right of its button, or the other way where the page
 * has no room (`placeMenus`), after each draw, a resize and a scroll, which moves a menu's anchor.
 */
export function PlaceMenus({ root }: { root: HTMLElement }): null {
  useLayoutEffect(() => placeInView(root));
  useLayoutEffect(() => {
    const resized = (): void => placeInView(root);
    // A menu's own scrolling moves no anchor.
    const scrolled = (event: Event): void => {
      if (!(event.target instanceof Element && event.target.closest('.menu') !== null)) placeInView(root);
    };

    window.addEventListener('resize', resized);
    document.addEventListener('scroll', scrolled, { capture: true });
    return () => {
      window.removeEventListener('resize', resized);
      document.removeEventListener('scroll', scrolled, { capture: true });
    };
  }, []);
  return null;
}

export interface MenuProps {
  /** The element that holds the button and the menu, and its class. */
  as?: 'div' | 'span' | 'li';
  class: string;
  attrs?: Record<string, string>;
  /** Draws the button, which opens and closes the menu with `toggle`, or with `on` opens or closes it, as a list row's right click opens its menu. */
  button(open: boolean, toggle: (event: Event, on?: boolean) => void): ComponentChildren;
  /** Draws the open menu; a row that is done with it calls `close`, with `refocus` to give the focus back to the button. */
  children(close: (refocus?: boolean) => void): ComponentChildren;
  /** Places the open menu after each draw, a resize and a scroll; by default under its button in the viewport. */
  place?(anchor: HTMLElement): void;
  /** The menu closes when this changes, as More's when another tab shows. */
  closeOn?: string;
  /** The rows Up and Down move between, where they are not menu items by role. */
  rows?: string;
}

export function Menu({ as: Tag = 'div', class: classes, attrs, button, children, place = placeInView, closeOn = '', rows: rowSelector = ROWS }: MenuProps) {
  // The `closeOn` it opened at, null while closed: once `closeOn` changes, it is closed in the same draw.
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const open = openedAt === closeOn;
  const anchor = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const setOpen = (on: boolean): void => setOpenedAt(on ? closeOn : null);

  if (openedAt !== null && !open) setOpenedAt(null);

  // The focus as the menu draws closed, read before the draw takes it out of the page: a control the menu ran, which its opener gets back.
  const shut = useRef<{ wasOpen: boolean; focus: Element | null }>({ wasOpen: false, focus: null });

  shut.current = { wasOpen: shut.current.wasOpen, focus: shut.current.wasOpen && !open ? document.activeElement : null };

  const close = (refocus = false): void => {
    setOpen(false);
    if (refocus) opener.current?.focus();
  };
  const toggle = (event: Event, on = !open): void => {
    opener.current = event.currentTarget as HTMLElement;
    setOpen(on);
  };
  const keyDown = (event: KeyboardEvent): void => {
    if (!open || event.defaultPrevented || anchor.current === null) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const menu = anchor.current;
      const rows = [...menu.querySelectorAll<HTMLElement>(rowSelector)].filter((row) => !row.matches(':disabled') && shows(row, menu));
      const at = rows.indexOf(document.activeElement as HTMLElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;

      if (rows.length > 0) {
        rows[at === -1 ? (step === 1 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + step))]!.focus();
        event.preventDefault();
      }
    }
  };

  useLayoutEffect(() => {
    if (open && anchor.current !== null) place(anchor.current);

    const { focus } = shut.current;

    shut.current = { wasOpen: open, focus: null };

    if (focus !== null && !focus.isConnected && (document.activeElement === null || document.activeElement === document.body)) opener.current?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    if (!open) return;

    const outside = (event: Event): void => {
      if (!(event.target instanceof Node && anchor.current?.contains(event.target) === true)) setOpen(false);
    };
    const blur = (): void => setOpen(false);
    // A scroll moves its button; the menu's own scroll does not.
    const replace = (event: Event): void => {
      if (anchor.current !== null && !(event.target instanceof Node && anchor.current.contains(event.target))) place(anchor.current);
    };
    // A key with the focus fallen to the page's body, as after a press on a button that takes no focus, goes to the open menu.
    const fallen = (event: KeyboardEvent): void => {
      if (event.target === document.body || event.target === document.documentElement) keyDown(event);
    };

    // Rows its own state adds, as a question at its foot, place it again, so it grows to them before it scrolls.
    const grown = new MutationObserver(() => anchor.current !== null && place(anchor.current));

    if (anchor.current !== null) grown.observe(anchor.current, { childList: true, subtree: true, characterData: true });
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', fallen);
    document.addEventListener('scroll', replace, { capture: true });
    window.addEventListener('resize', replace);
    window.addEventListener('blur', blur);

    return () => {
      grown.disconnect();
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', fallen);
      document.removeEventListener('scroll', replace, { capture: true });
      window.removeEventListener('resize', replace);
      window.removeEventListener('blur', blur);
    };
  }, [open]);

  return (
    <Tag
      class={classes}
      {...attrs}
      data-menu=""
      data-open={open ? '' : undefined}
      ref={anchor as never}
      onKeyDown={keyDown}
      onFocusOut={(event) => {
        if (open && event.relatedTarget instanceof Node && anchor.current?.contains(event.relatedTarget) !== true) setOpen(false);
      }}
    >
      {button(open, toggle)}
      {open ? children(close) : null}
    </Tag>
  );
}

/** What a Filters button takes: how many filters are set apart from the default, and the word for them a screen reader hears, such as `hidden`. */
export interface FiltersButtonProps {
  count: number;
  counted: string;
  open: boolean;
  /** What it opens: a sheet on a phone, else a menu under it. */
  popup: 'dialog' | 'menu';
  onClick: (event: Event) => void;
  /** The feature's own class, which places it. */
  class: string;
  title?: string;
  /** The `data-action` a test or a handler finds it by. */
  action?: string;
}

/** A bar's Filters dropdown (menu.css): the filter icon, Filters, the count of filters set apart from the default, and the chevron. */
export function FiltersButton({ count, counted, open, popup, onClick, class: own, title, action }: FiltersButtonProps) {
  return (
    <button
      type="button"
      class={`bar-dropdown ${own}${count === 0 ? '' : ' on'}${open ? ' open' : ''}`}
      {...(action === undefined ? {} : { 'data-action': action })}
      aria-haspopup={popup}
      aria-expanded={open}
      {...(title === undefined ? {} : { title })}
      aria-label={count === 0 ? 'Filters' : `Filters, ${count} ${counted}`}
      onClick={onClick}
    >
      <span class="codicon codicon-filter" aria-hidden="true"></span>
      <span class="bar-dropdown-label">Filters</span>
      {count === 0 ? null : (
        <span class="bar-dropdown-count" aria-hidden="true">
          {count}
        </span>
      )}
      <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
    </button>
  );
}
