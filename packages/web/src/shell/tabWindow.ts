// A tab window: a window of its own that shows one tab of a work item, live, with the page's other regions hidden. Its address is the page's
// with `tab-window` in the query, which a reload keeps. It keeps no tabs or route for the device or the server and gives no alerts, so the
// page it was opened from is as it was.

/** What marks a tab window's address, in its query. */
export const TAB_WINDOW = 'tab-window';

/** Whether this page is a tab window. */
export const inTabWindow = (): boolean => new URLSearchParams(location.search).has(TAB_WINDOW);

/** The earlier session of its work item a tab window shows, as its address names it; null for the current one. */
export const tabWindowSession = (): string | null => new URLSearchParams(location.search).get(TAB_WINDOW) || null;

/** The address of a tab window that shows the route `hash` names (`routeHash`), of an earlier session of the work item where `sessionId` names one. */
export const tabWindowUrl = (hash: string, sessionId: string | null): string => `${location.origin}${location.pathname}?${TAB_WINDOW}${sessionId === null ? '' : `=${encodeURIComponent(sessionId)}`}${hash}`;

/**
 * Opens an address in a window of its own; a phone opens a browser tab. The page's own address answers its window, by which the page follows it
 * (tabPlaces.ts), null where the browser opens none; a website gets no opener or referrer and answers null.
 */
export function openWindow(url: string): Window | null {
  const own = new URL(url).origin === location.origin;

  return window.open(url, '_blank', `popup,${own ? '' : 'noopener,noreferrer,'}width=${Math.min(960, screen.availWidth)},height=${Math.min(900, screen.availHeight)}`);
}
