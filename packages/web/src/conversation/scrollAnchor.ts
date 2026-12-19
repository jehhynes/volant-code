// The item a conversation's kept place names (conversationPane.tsx): the first item in view when the place is kept, and the item to bring
// back there. A group of progress replies holds its replies inside its own item, and they are drawn only while it is open.

/** Each top-level item, and each progress reply of a group. */
const ITEMS = '.timeline > li[data-id], .updates-items > li[data-id]';

/** The closed fold an item is in, which keeps it from being drawn; null when it is drawn. */
const closedFold = (item: HTMLElement): Element | null => item.parentElement?.closest('details:not([open])') ?? null;

/** The first drawn item that ends below `top`; an open group gives its replies rather than itself, so the place is one of them. */
export function firstInView(panel: HTMLElement, top: number): HTMLElement | undefined {
  return [...panel.querySelectorAll<HTMLElement>(ITEMS)].find((item) => closedFold(item) === null && item.querySelector(':scope > details.updates-fold[open]') === null && item.getBoundingClientRect().bottom > top);
}

/**
 * The item a kept ID names, as drawn now: the item itself; for a reply now in a closed group, the group; for a group whose first reply
 * changed, as when an earlier page came, the reply it was named by, or that reply's closed group. Null when the item is gone.
 */
export function anchorFor(panel: HTMLElement, id: string): HTMLElement | null {
  const items = [...panel.querySelectorAll<HTMLElement>(ITEMS)];
  const found = items.find((item) => item.dataset['id'] === id) ?? (id.startsWith('updates:') ? items.find((item) => item.dataset['id'] === id.slice('updates:'.length)) : undefined);

  return found === undefined ? null : (closedFold(found)?.closest<HTMLElement>('li[data-id]') ?? found);
}

/**
 * How far below the pane's top a kept item starts again: its kept `offset`, unless the item is now too short to reach the pane from there, as
 * a group now closed is, when it starts at the pane's top.
 */
export function keptOffset(offset: number, box: Pick<DOMRect, 'top' | 'bottom'>): number {
  return -offset >= box.bottom - box.top ? 0 : offset;
}
