// The item a conversation's kept place names (conversationPane.tsx): the first item in view when the place is kept, and the item to bring
// back there. A turn's fold holds its chapters' rows inside its own item, and they are drawn only while it is open.

/** Each top-level item, and each row of a turn's chapters. */
const ITEMS = '.timeline > li[data-id], .turn-chapters > li[data-id]';

/** The closed fold an item is in, which keeps it from being drawn; null when it is drawn. */
const closedFold = (item: HTMLElement): Element | null => item.parentElement?.closest('details:not([open])') ?? null;

/** The first drawn item that ends below `top`; an open turn fold gives its rows rather than itself, so the place is one of them. */
export function firstInView(panel: HTMLElement, top: number): HTMLElement | undefined {
  return [...panel.querySelectorAll<HTMLElement>(ITEMS)].find((item) => closedFold(item) === null && item.querySelector(':scope > details.turn-fold[open]') === null && item.getBoundingClientRect().bottom > top);
}

/** The item a kept ID names, as drawn now: the item itself, or, for a row now in a closed turn fold, the fold. Null when the item is gone. */
export function anchorFor(panel: HTMLElement, id: string): HTMLElement | null {
  const found = [...panel.querySelectorAll<HTMLElement>(ITEMS)].find((item) => item.dataset['id'] === id);

  return found === undefined ? null : (closedFold(found)?.closest<HTMLElement>('li[data-id]') ?? found);
}

/**
 * How far below the pane's top a kept item starts again: its kept `offset`, unless the item is now too short to reach the pane from there, as
 * a fold now closed is, when it starts at the pane's top.
 */
export function keptOffset(offset: number, box: Pick<DOMRect, 'top' | 'bottom'>): number {
  return -offset >= box.bottom - box.top ? 0 : offset;
}
