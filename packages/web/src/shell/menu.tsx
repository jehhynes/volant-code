// A menu: a button and the menu it opens, in one element. The menu holds whether it is open. It
// closes on Escape, which gives the focus back to its button, on a press outside it, when the focus moves out of it and when the page's window
// loses the focus; Up and Down move between its rows that show.
import type { ComponentChildren, Ref, VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { isPhone } from './layout.js';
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

/** How many menus are open. */
let openMenus = 0;

/**
 * Marks the body (`data-menu-open`) while any menu is open, for what makes way for one (shell.css, composer.css). A `:has()` on the body that
 * looks for the open menu itself makes Chromium restyle the whole page, again and again, as a reply streams.
 */
export function useMenuMark(open: boolean): void {
  useLayoutEffect(() => {
    if (!open) return undefined;

    const mark = (more: number): void => void document.body.toggleAttribute('data-menu-open', (openMenus += more) > 0);

    mark(1);
    return () => mark(-1);
  }, [open]);
}

/** How far a strip card keeps from the viewport's top and bottom. */
const STRIP_CARD_MARGIN = 8;

/**
 * Places a gauge's card (`selector` under `anchor`) to the icon strip's right, fixed in the viewport since the strip scrolls and would clip it:
 * its bottom at the anchor's while it fits above, else moved down into the room under the anchor, scrolling only once taller than the viewport.
 */
export function placeStripCard(anchor: HTMLElement, selector: string): void {
  const card = anchor.querySelector<HTMLElement>(selector);

  if (card === null) return;
  const box = anchor.getBoundingClientRect();
  const view = document.documentElement.clientHeight;

  card.style.left = `${Math.round(box.right + 6)}px`;
  card.style.maxHeight = `${Math.max(0, view - STRIP_CARD_MARGIN * 2)}px`;
  card.style.bottom = `${Math.max(STRIP_CARD_MARGIN, Math.min(Math.round(view - box.bottom), Math.floor(view - STRIP_CARD_MARGIN - card.getBoundingClientRect().height)))}px`;
}

/**
 * Moves the focus to the next enabled row of `rows` for ArrowDown, the one before for ArrowUp, stopping at either end; from outside them, to the
 * first or last. False where none is enabled.
 */
export function stepFocus(rows: readonly HTMLElement[], key: string): boolean {
  const enabled = rows.filter((row) => !row.matches(':disabled'));
  const at = enabled.indexOf(document.activeElement as HTMLElement);
  const step = key === 'ArrowDown' ? 1 : -1;
  const next = enabled[at === -1 ? (step === 1 ? 0 : enabled.length - 1) : Math.max(0, Math.min(enabled.length - 1, at + step))];

  next?.focus();
  return next !== undefined;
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
  as?: 'div' | 'span' | 'li' | undefined;
  class: string;
  attrs?: Record<string, string> | undefined;
  /** Draws the button, which opens and closes the menu with `toggle`, or with `on` opens or closes it, as a list row's right click opens its menu. */
  button(open: boolean, toggle: (event: Pick<Event, 'currentTarget'>, on?: boolean) => void): ComponentChildren;
  /** Draws the open menu; a row that is done with it calls `close`, with `refocus` to give the focus back to the button. */
  children(close: (refocus?: boolean) => void): ComponentChildren;
  /** Places the open menu after each draw, a resize and a scroll; by default under its button in the viewport. */
  place?: ((anchor: HTMLElement) => void) | undefined;
  /** The menu closes when this changes, as More's when another tab shows. */
  closeOn?: string | undefined;
  /** The rows Up and Down move between, where they are not menu items by role. */
  rows?: string | undefined;
  /** Opens the menu each time it changes, from a press elsewhere, as the list's Why? opens the bell; it stays open if it was. */
  openOn?: number | undefined;
  /** What in the menu takes the focus as `openOn` opens it. */
  focusOnOpen?: string | undefined;
  /** Elsewhere in the page, what opens it through `openOn`: a press or the focus there leaves it open. Neither reaches a phone's sheet. */
  openers?: string | undefined;
}

/** What takes the focus on a press. */
const FOCUSABLE = 'button, input, textarea, select, a[href], [tabindex], [contenteditable="true"]';

export function Menu({ as: Tag = 'div', class: classes, attrs, button, children, place = placeInView, closeOn = '', rows: rowSelector = ROWS, openOn, focusOnOpen, openers }: MenuProps) {
  // The `closeOn` it opened at, null while closed: once `closeOn` changes, it is closed in the same draw.
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const open = openedAt === closeOn;
  const anchor = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const setOpen = (on: boolean): void => setOpenedAt(on ? closeOn : null);
  const asked = useRef(openOn);
  const opens = (node: Node): boolean => openers !== undefined && node instanceof Element && node.closest(openers) !== null;
  const focusAsked = useRef<string | null>(null);

  if (openedAt !== null && !open) setOpenedAt(null);

  // The focus as the menu draws closed, read before the draw takes it out of the page: a control the menu ran, which its opener gets back.
  const shut = useRef<{ wasOpen: boolean; focus: Element | null }>({ wasOpen: false, focus: null });

  shut.current = { wasOpen: shut.current.wasOpen, focus: shut.current.wasOpen && !open ? document.activeElement : null };

  const close = (refocus = false): void => {
    setOpen(false);
    if (refocus) opener.current?.focus();
  };
  const toggle = (event: Pick<Event, 'currentTarget'>, on = !open): void => {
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

      if (stepFocus([...menu.querySelectorAll<HTMLElement>(rowSelector)].filter((row) => shows(row, menu)), event.key)) event.preventDefault();
    }
  };

  useLayoutEffect(() => {
    if (openOn === undefined || openOn === asked.current) return;

    asked.current = openOn;
    // Its own button gets the focus back as it closes.
    opener.current = anchor.current?.firstElementChild instanceof HTMLElement ? anchor.current.firstElementChild : null;
    focusAsked.current = focusOnOpen ?? null;
    setOpen(true);
  }, [openOn]);
  useLayoutEffect(() => {
    if (open && anchor.current !== null) place(anchor.current);

    if (open && focusAsked.current !== null) {
      anchor.current?.querySelector<HTMLElement>(focusAsked.current)?.focus({ preventScroll: true });
      focusAsked.current = null;
    }

    const { focus } = shut.current;

    shut.current = { wasOpen: open, focus: null };

    if (focus !== null && !focus.isConnected && (document.activeElement === null || document.activeElement === document.body)) opener.current?.focus({ preventScroll: true });
  });
  useMenuMark(open);
  useLayoutEffect(() => {
    if (!open) return;

    const outside = (event: Event): void => {
      if (!(event.target instanceof Node && (anchor.current?.contains(event.target) === true || opens(event.target)))) setOpen(false);
    };
    const blur = (): void => setOpen(false);
    // A scroll moves its button; the menu's own scroll does not.
    const replace = (event: Event): void => {
      if (anchor.current !== null && !(event.target instanceof Node && anchor.current.contains(event.target))) place(anchor.current);
    };
    // A key with the focus fallen to the page's body, as after a press on a button that takes no focus, goes to the open menu.
    // So does one on what opens it from elsewhere (`openers`), whose focus leaving for anything else closes it.
    const fallen = (event: KeyboardEvent): void => {
      if (event.target === document.body || event.target === document.documentElement || (event.target instanceof Node && opens(event.target))) keyDown(event);
    };
    const moved = (event: FocusEvent): void => {
      if (openers !== undefined && event.target instanceof Node && anchor.current?.contains(event.target) !== true && !opens(event.target)) setOpen(false);
    };

    // Rows its own state adds, as a question at its foot, place it again, so it grows to them before it scrolls.
    const grown = new MutationObserver(() => anchor.current !== null && place(anchor.current));

    if (anchor.current !== null) grown.observe(anchor.current, { childList: true, subtree: true, characterData: true });
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', fallen);
    document.addEventListener('focusin', moved);
    document.addEventListener('scroll', replace, { capture: true });
    window.addEventListener('resize', replace);
    window.addEventListener('blur', blur);

    return () => {
      grown.disconnect();
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', fallen);
      document.removeEventListener('focusin', moved);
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
      // A press on what takes no focus, as a label or a heading, leaves the focus where it was, in the menu or on its button, rather than
      // letting it fall to the page's body: the focus, and the ring of a field that holds the menu, as the composer's, stay as they were.
      onMouseDown={(event) => {
        if (open && event.target instanceof Element && event.target.closest(FOCUSABLE) === null) event.preventDefault();
      }}
      onFocusOut={(event) => {
        if (open && event.relatedTarget instanceof Node && anchor.current?.contains(event.relatedTarget) !== true && !opens(event.relatedTarget)) setOpen(false);
      }}
    >
      {button(open, toggle)}
      {open ? children(close) : null}
    </Tag>
  );
}

/** A button's looks (menu.css, shell.css): its class and its label's class. */
const LOOKS = {
  bar: ['bar-dropdown', 'bar-dropdown-label'],
  quiet: ['quiet-chip', 'quiet-chip-label'],
  icon: ['icon', ''],
  select: ['dialog-select', 'dialog-select-label'],
} as const;

/** A codicon by name, or the node given, as a menu button's or row's icon. */
export const iconOf = (icon: string | VNode): VNode => (typeof icon === 'string' ? <span class={`codicon codicon-${icon}`} aria-hidden="true"></span> : icon);

export interface MenuButtonProps extends Pick<MenuProps, 'as' | 'attrs' | 'place' | 'closeOn' | 'rows' | 'openOn' | 'focusOnOpen' | 'openers'> {
  /** The bar dropdown, the quiet chip, an icon button or a form's select-like field; left out, the button has only its own `class`. */
  look?: keyof typeof LOOKS | undefined;
  /** The button's own classes. */
  class?: string | undefined;
  /** The class of the element that holds the button and its menu. */
  anchor?: string | undefined;
  /** Its accessible name, where its text does not say it all, and its menu's unless `menuName` names that. */
  name?: string | undefined;
  menuName?: string | undefined;
  title?: string | undefined;
  icon?: string | VNode | undefined;
  /** The text shown after the icon, in the look's label. */
  label?: ComponentChildren | undefined;
  /** Drawn in place of the icon and the label, as the model selector's and the range's own parts. */
  face?: ComponentChildren | undefined;
  /** After the label: a dot. */
  after?: ComponentChildren | undefined;
  /** A count of settings on, none at 0: after the label in a bar dropdown, on the corner of an icon. */
  count?: number | undefined;
  /** Whether it has the chevron, which menu.css turns up while open; by default all but an icon have it. */
  chevron?: boolean | undefined;
  /** Its `data-action`, which tests and page handlers find it by. */
  action?: string | undefined;
  data?: Record<string, string> | undefined;
  id?: string | undefined;
  disabled?: boolean | undefined;
  buttonRef?: Ref<HTMLButtonElement> | undefined;
  /** What it opens: a menu, or a panel such as the bell's. */
  popup?: 'menu' | 'dialog' | undefined;
  /** Runs as a press opens or closes it. */
  onPress?: () => void | undefined;
  /** The class of the `menu glass` element its rows are drawn in, named `name`; left out, the rows draw their own. */
  menu?: string | undefined;
  /** On a phone it opens a sheet with this title, class and footer in place of the menu, its rows in `menu` without the menu's panel. */
  sheet?: { title: string | undefined; class: string; buttons?: (close: () => void) => ComponentChildren };
  /** The rows, in a sheet while `inSheet`; one that is done with the menu calls `close`, with `refocus` to give the focus back to the button. */
  children(close: (refocus?: boolean) => void, inSheet: boolean): ComponentChildren;
}

/** A menu button's button, drawn by `MenuButton`, or alone by a feature that opens its own sheet, as History's and the server log's Filters on a phone. */
export function PopupButton({ open, onClick, ...props }: Omit<MenuButtonProps, 'children' | 'as' | 'attrs' | 'place' | 'closeOn' | 'rows' | 'openOn' | 'focusOnOpen' | 'openers' | 'anchor' | 'menu' | 'menuName' | 'sheet' | 'onPress'> & { open: boolean; onClick: (event: Event) => void }): VNode {
  const { look, class: own = '', name, title, icon, label, face, after, count = 0, action, data = {}, id, disabled, buttonRef, popup = 'menu' } = props;
  const [base, labelClass] = look === undefined ? ['', ''] : LOOKS[look];
  const chevron = props.chevron ?? (look !== undefined && look !== 'icon');

  return (
    <button
      type="button"
      {...(buttonRef === undefined ? {} : { ref: buttonRef })}
      id={id}
      class={[base, own].filter((one) => one !== '').join(' ')}
      {...(action === undefined ? {} : { 'data-action': action })}
      {...data}
      aria-haspopup={popup}
      aria-expanded={open}
      disabled={disabled}
      data-tip={title}
      aria-label={name}
      onClick={onClick}
    >
      {face ?? [icon === undefined ? null : iconOf(icon), label === undefined ? null : <span class={labelClass}>{label}</span>]}
      {after}
      {count === 0 ? null : (
        <span class={look === 'icon' || look === undefined ? 'menu-button-count' : 'bar-dropdown-count'} aria-hidden="true">
          {count}
        </span>
      )}
      {chevron ? <span class="codicon codicon-chevron-down" aria-hidden="true"></span> : null}
    </button>
  );
}

/** A button and the menu it opens (`Menu`), or on a phone the sheet (`sheet`); the button draws its look, its open state and its chevron. */
export function MenuButton({ as, attrs, place, closeOn, rows, openOn, focusOnOpen, openers, anchor = 'menu-anchor', menu, menuName = '', sheet, children, onPress, ...button }: MenuButtonProps): VNode {
  const [sheetOpen, setSheetOpen] = useState(false);

  if (sheet !== undefined && isPhone()) {
    const shut = (): void => setSheetOpen(false);

    return (
      <>
        <PopupButton {...button} popup="dialog" open={sheetOpen} onClick={() => (onPress?.(), setSheetOpen(true))} />
        {sheetOpen ? (
          <ModalFrame title={sheet.title} titleId={`${button.action ?? anchor}-title`} dismiss={shut} escape={shut} wide={sheet.class} close buttons={sheet.buttons?.(shut)}>
            {menu === undefined ? children(shut, true) : (
              <div class={menu} role="menu" aria-label={menuName || button.name}>
                {children(shut, true)}
              </div>
            )}
          </ModalFrame>
        ) : null}
      </>
    );
  }

  return (
    <Menu as={as} class={anchor} attrs={attrs} place={place} closeOn={closeOn} rows={rows} openOn={openOn} focusOnOpen={focusOnOpen} openers={openers} button={(open, toggle) => <PopupButton {...button} open={open} onClick={(event) => (onPress?.(), toggle(event))} />}>
      {(close) =>
        menu === undefined ? children(close, false) : (
          <div class={`menu glass ${menu}`.trim()} role="menu" aria-label={menuName || button.name}>
            {children(close, false)}
          </div>
        )
      }
    </Menu>
  );
}

/**
 * A bar's Filters dropdown with the feature's own class: the filter icon, `label`, and the count of filters set apart from the default, marked
 * `on`; `name` names it with the count for a screen reader.
 */
export const filtersLook = (own: string, count: number, { label, name }: { label: string; name: string }) => ({
  look: 'bar' as const,
  class: count === 0 ? own : `${own} on`,
  icon: 'filter',
  label,
  count,
  name,
});

/** The unread mark's dot, named for a screen reader and on hover. */
export function UnreadDot({ label = t('common.unread.label') }: { label?: string }) {
  return <span class="unread-dot" role="img" data-tip={label} aria-label={label}></span>;
}

export interface MenuRowProps {
  /** A checked kind: a radio or a check box, its check mark in the gutter while `checked`; left out, a plain row. */
  check?: 'radio' | 'box' | undefined;
  /** `mixed` for a check box that stands for several, some of them checked; its `icon` shows that. */
  checked?: boolean | 'mixed' | undefined;
  /** The gutter's icon, in place of a checked row's check mark. */
  icon?: string | VNode | undefined;
  /** After the gutter, as an environment's or a project's icon. */
  lead?: ComponentChildren | undefined;
  label: ComponentChildren;
  /** The muted text at its right. */
  note?: ComponentChildren | undefined;
  /** Its `data-action`. */
  action?: string | undefined;
  data?: Record<string, string | undefined>;
  class?: string | undefined;
  disabled?: boolean | undefined;
  title?: string | undefined;
  /** A More menu's row: the unread dot after its label, what it opens for a screen reader (`type`), and its tab shown (`selected`). */
  unread?: boolean | undefined;
  type?: string | undefined;
  selected?: boolean | undefined;
  onClick?: (event: MouseEvent) => void | undefined;
  /** After the note, as a submenu row's chevron. */
  children?: ComponentChildren | undefined;
  /** A link it opens in a new window, as a file's Open in new window. */
  href?: string | undefined;
  /** A listbox's option in place of a menu item, as the Compare picker's. */
  option?: boolean | undefined;
}

/** A menu's row (menu.css): the gutter with its icon or check mark, its lead, its label and its note. */
export function MenuRow({ check, checked = false, icon, lead, label, note, action, data = {}, class: own, disabled, title, unread = false, type, selected = false, onClick, children, href, option = false }: MenuRowProps): VNode {
  const gutter = icon !== undefined ? iconOf(icon) : checked ? <span class="codicon codicon-check"></span> : null;
  const named = unread || type !== undefined ? [String(label), ...(unread ? [t('app.menu.unread.label')] : []), ...(type === undefined ? [] : [type]), ...(note === undefined || note === '' ? [] : [String(note)])].join(', ') : undefined;
  const Tag = href === undefined ? 'button' : 'a';

  return (
    <Tag
      {...(href === undefined ? { type: 'button', disabled } : { href, target: '_blank', rel: 'noopener noreferrer' })}
      class={`menu-row${own ? ` ${own}` : ''}${selected ? ' selected' : ''}`}
      role={option ? 'option' : check === 'radio' ? 'menuitemradio' : check === 'box' ? 'menuitemcheckbox' : 'menuitem'}
      aria-selected={option ? false : undefined}
      aria-checked={check === undefined ? undefined : checked}
      aria-current={selected ? 'true' : undefined}
      aria-label={named}
      {...(action === undefined ? {} : { 'data-action': action })}
      {...data}
      data-tip={title}
      onClick={onClick}
    >
      <span class="menu-gutter" aria-hidden="true">
        {gutter}
      </span>
      {lead}
      <span class="title">
        <span class="title-text">{label}</span>
        {unread ? <UnreadDot /> : null}
      </span>
      {note === undefined ? null : <span class="menu-note">{note}</span>}
      {children}
    </Tag>
  );
}
