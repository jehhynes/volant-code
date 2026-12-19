/**
 * Where a menu opens, for the web page: under the element that holds it, their left
 * edges lined up, so it extends right and down as a desktop menu does; lined up with that element's right edge instead only when it would pass
 * the viewport's right edge and has more room that way, and above it only when it would pass the bottom and has more room above. A menu whose
 * button's text changes width while it stays open (`aligns-right`, as the Model and harness field's) lines up right edges unless it would pass the
 * viewport's left edge and has more room the other way, so it stays put beside a right-aligned button. A menu that opens up (`opens-up`, as the
 * composer's model chip's) also lines up right edges, and opens above its element unless it would pass the viewport's top and has more room below.
 */

/** The least room a menu leaves to the viewport's edge, and its narrowest and widest unless it sets its own. */
const MARGIN = 8;
const MIN_WIDTH = 160;
export const MENU_MAX_WIDTH = 360;

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface MenuPlace {
  /** Lined up with the anchor's right edge, extending left (`flip-x`). */
  flipX: boolean;
  /** Above the anchor, extending up (`flip-y`). */
  flipY: boolean;
  /** The widest it may be on the side it extends to. */
  maxWidth: number;
  /** The tallest it may be on the side it extends to, so a menu that fits on neither side scrolls rather than pass the viewport. */
  maxHeight: number;
}

/**
 * Where a menu opens from `anchor` in a viewport of `view`, given `menu` as drawn in its default place: its offset from the anchor's left edge
 * and from its bottom (the gap, or a menu's own inset) is kept on the side it flips to. `widest` is the most it may take, as its CSS allows;
 * `up` makes above the side it opens to, and `end` the left, while they have the room.
 */
export function menuPlace(anchor: Box, menu: Box & { width: number; height: number }, view: { width: number; height: number }, widest = MENU_MAX_WIDTH, up = false, end = up): MenuPlace {
  const inset = menu.left - anchor.left;
  const gap = menu.top - anchor.bottom;
  const right = view.width - menu.left - MARGIN;
  const left = anchor.right - inset - MARGIN;
  const below = view.height - menu.top - MARGIN;
  const above = anchor.top - gap - MARGIN;
  const flipX = end ? !(menu.width > left && right > left) : menu.width > right && left > right;
  const flipY = up ? !(menu.height > above && below > above) : menu.height > below && above > below;

  return {
    flipX,
    flipY,
    maxWidth: Math.max(MIN_WIDTH, Math.min(widest, Math.floor(flipX ? left : right))),
    // All the room on its side, so no row is hidden while there is room to show it; no least height: in a view too short for a few rows, the
    // menu scrolls within the room rather than pass the edge.
    maxHeight: Math.max(0, Math.floor(flipY ? above : below)),
  };
}

/** What `placeMenus` reads and sets on a menu: the DOM element's own members, named here so this module needs no DOM types. */
export interface MenuElement {
  parentElement: { getBoundingClientRect(): Box } | null;
  getBoundingClientRect(): Box & { width: number; height: number };
  classList: { contains(name: string): boolean; remove(...names: string[]): void; toggle(name: string, on: boolean): boolean };
  style: { maxWidth: string; maxHeight: string; top: string; bottom: string };
  /** An open `opens-up` menu keeps the top it was first placed at, from its anchor's top (`data-top`). */
  dataset: { top?: string | undefined };
  scrollTop: number;
}

/**
 * Places each open `.menu` under `root` (`menuPlace`), measured from its default place under its parent, the element it opens from; nothing
 * before the viewport has a size, as in a test's DOM. Run after each draw, a resize and a scroll, which moves a menu's anchor. `widest` reads a
 * menu's own widest, as its CSS `max-width` sets it, once its size from the last draw is cleared. A menu that a box clips places itself in that
 * box (`placed-in-box`), as a tree's search options do, and is left alone here. An `opens-up` menu that opened above keeps its top edge while
 * it stays open, so rows do not move under the pointer as it grows; it grows downward, then upward once the view's bottom stops it, and
 * scrolls only once it is taller than the view.
 */
export function placeMenus(root: { querySelectorAll(selector: string): Iterable<MenuElement> }, view: { width: number; height: number }, widest: (menu: MenuElement) => number = () => MENU_MAX_WIDTH): void {
  if (view.width === 0 || view.height === 0) {
    return;
  }

  for (const menu of root.querySelectorAll('.menu:not(.placed-in-box)')) {
    // Measuring it unsized can clamp its scroll to a shorter range, so where it was scrolled to is put back once it is sized again.
    const scrolled = menu.scrollTop;

    menu.classList.remove('flip-x', 'flip-y');
    menu.style.maxWidth = '';
    menu.style.maxHeight = '';
    menu.style.top = '';
    menu.style.bottom = '';

    const anchor = (menu.parentElement ?? menu).getBoundingClientRect();
    const up = menu.classList.contains('opens-up');
    const measured = menu.getBoundingClientRect();
    const place = menuPlace(anchor, measured, view, widest(menu), up, up || menu.classList.contains('aligns-right'));
    const kept = up ? menu.dataset.top : undefined;

    menu.classList.toggle('flip-x', place.flipX);
    menu.style.maxWidth = `${place.maxWidth}px`;

    if (kept !== undefined) {
      // As tall as its rows: it grows downward to the view's bottom margin, then moves up, and scrolls only past the view's top margin.
      const top = Math.max(MARGIN - anchor.top, Math.min(Number(kept), view.height - MARGIN - anchor.top - measured.height));

      menu.style.top = `${top}px`;
      menu.style.bottom = 'auto';
      menu.style.maxHeight = `${Math.max(0, Math.floor(view.height - anchor.top - top - MARGIN))}px`;
    } else {
      menu.classList.toggle('flip-y', place.flipY);
      menu.style.maxHeight = `${place.maxHeight}px`;
      if (up && place.flipY) menu.dataset.top = String(Math.round(menu.getBoundingClientRect().top - anchor.top));
    }
    menu.scrollTop = scrolled;
  }
}

/** The gap between a tooltip and its control. */
const TIP_GAP = 6;

/**
 * Where a tooltip of `size` shows for `anchor` in a viewport of `view`: centered under it, or above when below has no room and above has more,
 * moved sideways to stay `MARGIN` inside the viewport.
 */
export function tipPlace(anchor: Box, size: { width: number; height: number }, view: { width: number; height: number }): { left: number; top: number; above: boolean } {
  const below = view.height - anchor.bottom - TIP_GAP - MARGIN;
  const room = anchor.top - TIP_GAP - MARGIN;
  const above = size.height > below && room > below;
  const centered = (anchor.left + anchor.right - size.width) / 2;

  return {
    left: Math.round(Math.max(MARGIN, Math.min(centered, view.width - MARGIN - size.width))),
    top: Math.round(above ? anchor.top - TIP_GAP - size.height : anchor.bottom + TIP_GAP),
    above,
  };
}
