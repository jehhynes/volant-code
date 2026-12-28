// What a link tab is: a web link the website frame may load, named and drawn by the link kinds, a row's
// link tabs, and a work item's link tabs as the operator left them.
import { rowKey } from '../list/listState.js';
import type { PageRow, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import { frameUrl as sharedFrameUrl } from '@volant/shared/routes/embedding';
import { knownLinkView, type LinkKinds } from '@volant/domain/links/linkKinds';
import type { LinkContext, LinkState } from '@volant/domain/contract/linkKind';

/** Whether a website frame may load `url` beside this page ({@link sharedFrameUrl}). */
export function frameUrl(url: string): boolean {
  return sharedFrameUrl(url, location.href);
}

/**
 * The web address typed in the address bar: with no scheme HTTPS, or HTTP for this computer, whose development servers seldom have a certificate;
 * null for text that is no web address.
 */
export function typedAddress(text: string): string | null {
  const typed = text.trim();
  // A host and port, as in `localhost:3000`, is no scheme.
  const scheme = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(typed);
  const local = /^(localhost|127(\.\d+){3}|\[::1\])(?=[:/?#]|$)/i.test(typed);

  if (typed === '' || /\s/.test(typed)) return null;

  try {
    const url = new URL(scheme ? typed : `${local ? 'http' : 'https'}://${typed}`);
    // One word is a search rather than a host.
    const host = scheme || local || url.port !== '' || url.hostname.includes('.');

    return host && (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * A link tab: its URL; its label, which names the item rather than its kind; its full name, for its tooltip; and what its icon shows (`LinkIcon`
 * in header.tsx): its link kind's glyph in its color, the ticket's source's mark (`source`), else (null) the globe for any other web page.
 */
export interface FrameLink {
  readonly url: string;
  readonly label: string;
  readonly name: string;
  readonly icon:
    | { readonly svg: SourceIcon; readonly color: { readonly dark: string; readonly light: string } | null }
    | { readonly glyph: string; readonly color: { readonly dark: string; readonly light: string } | null }
    | { readonly source: string }
    | null;
}

/** A tab reads only its link view's label, glyph and color, which no row's repository key changes. */
const tabContext = (label: string, state?: LinkState): LinkContext => ({ label, repoKey: (repo, number) => ({ key: `${repo}#${number}`, defaultRepository: false }), ...(state === undefined ? {} : { state }) });

/**
 * A link's tab from its URL and its own name, the site's host without one: a link of one of `kinds` is labeled as its view says, such as
 * `#<n>` for a GitHub issue or pull request; a ticket of another `source` its key without the source's prefix, `4521` for `zoho 4521`; any
 * other link its name. state, a pull request's or issue's state as its row last read it, colors its icon.
 */
export function frameLink(kinds: LinkKinds, url: string, name: string, source?: { kind: string; ticket: string }, state?: LinkState): FrameLink {
  let named = name.trim();

  if (named === '' || named === url) {
    try {
      named = new URL(url).host;
    } catch {
      named = url;
    }
  }

  // Matched in the URL's parsed form, so a host's case or a default port does not hide its kind.
  let parsed = url;
  try {
    parsed = new URL(url).href;
  } catch {
    // An unparsable URL matches as written.
  }
  const view = knownLinkView(kinds, parsed, tabContext(named, state));

  if (view !== null) {
    return {
      url,
      label: view.tabLabel,
      name: named,
      // A ticket's tab shows its source's mark, as its row does on line 1.
      icon: source !== undefined ? { source: source.kind } : view.icon !== undefined ? { svg: view.icon, color: view.color } : { glyph: view.glyph, color: view.color },
    };
  }

  return source === undefined ? { url, label: named, name: named, icon: null } : { url, label: source.ticket.replace(/^\S+ (?=\S)/, ''), name: named, icon: { source: source.kind } };
}

/** The work item's link tabs: its ticket's, then each attached web link's, once each, named by `kinds`. */
export function frameLinks(kinds: LinkKinds, row: PageRow | null): FrameLink[] {
  if (row === null) return [];
  const links = [frameLink(kinds, row.url, row.ticket, { kind: row.sourceKind, ticket: row.ticket }), ...row.links.map((link) => frameLink(kinds, link.url, link.label, undefined, link.state))];
  return links.filter((link, i) => frameUrl(link.url) && links.findIndex((one) => one.url === link.url) === i);
}

/**
 * Whose link tabs a row's are: its work item's ID, or for a pool ticket, which has no work item, its row's key, which names its environment
 * too, so no two share tabs; null for no row.
 */
export function frameItem(row: PageRow | null): LinkOwner | null {
  return row === null ? null : (row.workItemId ?? (row.ticketId === null ? null : rowKey(row)));
}

/** A work item's ID, or a pool ticket's row key. */
export type LinkOwner = number | string;

/**
 * A work item's link tabs as the operator left them: those open, with the name each was opened by, the closed ones and the one selected, so
 * another work item and back, a reload (`TabSet` in tabSets.ts) or the host's reconnect brings them back.
 */
export interface LinkSet {
  readonly open: ReadonlyArray<{ readonly url: string; readonly name: string }>;
  readonly closed: readonly string[];
  readonly selected: string;
}
/** Whether a kept value is a {@link LinkSet}. */
export function isLinkSet(value: unknown): value is LinkSet {
  const links = value as LinkSet;
  const text = (one: unknown): one is string => typeof one === 'string';

  return (
    links !== null &&
    typeof links === 'object' &&
    Array.isArray(links.open) &&
    links.open.every((one) => one !== null && typeof one === 'object' && text(one.url) && text(one.name)) &&
    Array.isArray(links.closed) &&
    links.closed.every(text) &&
    text(links.selected)
  );
}

/** A link as the page opens it: an http or https URL, normalized by the URL parser; null for any other URL, so a row's link never runs a script or opens a file. */
export function tabUrl(url: string): string | null {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  return parsed.href;
}
