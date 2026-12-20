import { MARK_GLYPHS, MARK_TITLES } from '@volant/shared/list/marks';
import type { BoardTicket } from '@volant/shared/routes/extensionRoutes';
import type { Group } from '@volant/shared/list/marks';
import { BOARD_TICKETS } from '@volant/shared/routes/extensionRoutes';
import { issueKey, itemHref, tableRows } from './board.js';
import type { BoardDecoration } from './board.js';
import { LOCAL_ROUTES, parsedAnswer, withinDeadline } from '../bridge/server.js';
import type { FetchWithSignal, ServerRoutes } from '../bridge/server.js';

export const PILL = 'volant-pill';
const GROUPS: Record<Group, string> = { blocked: 'Blocked on you', review: 'Ready for review', progress: 'In progress', unstarted: 'Not started', done: 'Done' };

/**
 * The server's board tickets (`GET /cards`), or null when the server does not answer by the route's deadline or answers with something else, such
 * as an older server without board cards.
 */
export async function readBoardTickets(fetchUrl: FetchWithSignal, routes: ServerRoutes = LOCAL_ROUTES): Promise<BoardTicket[] | null> {
  try {
    return await withinDeadline(BOARD_TICKETS, async (signal) => {
      const response = await fetchUrl(routes.cards, signal);

      return response.ok ? (parsedAnswer(BOARD_TICKETS, await response.json())?.cards ?? null) : null;
    });
  } catch {
    return null;
  }
}

/** Board tickets by `owner/repo#number`, leaving out URLs that are not GitHub issues. */
export function boardTicketsByIssue(tickets: readonly BoardTicket[]): Map<string, BoardTicket> {
  return new Map(tickets.flatMap((ticket) => {
    const key = issueKey(ticket.url);

    return key === null ? [] : [[key, ticket] as const];
  }));
}

function pill(doc: Document, ticket: BoardTicket): HTMLElement {
  const element = doc.createElement('span');
  const label = ticket.playbook ?? GROUPS[ticket.group];
  const colon = label.indexOf(':');
  const namespace = doc.createElement('span');

  element.className = PILL;
  // A link to the ticket's work item in Volant Code, which open.ts follows on a click or Enter.
  element.tabIndex = 0;
  element.setAttribute('role', 'link');
  element.dataset['volantGroup'] = ticket.snoozed ? 'snoozed' : ticket.group;

  // The list row's stripe color: error, warning or turn.
  if (ticket.stripe != null) {
    element.dataset['volantTone'] = ticket.stripe;
  }

  const group = ticket.snoozed ? 'Snoozed' : GROUPS[ticket.group];
  const mark = ticket.mark == null ? null : MARK_TITLES[ticket.mark];

  // The group and the mark, each once and only where the pill does not show it already, as its label.
  const said = [...new Set([group, mark])].filter((one) => one !== null && one !== label).join(' · ');

  element.title = `Volant Code${said === '' ? '' : `: ${said}`}. Click to open in Volant Code.`;
  // Screen readers often skip the title, so the name says the group and the mark too.
  element.setAttribute('aria-label', [...new Set([label, group, ...(mark === null ? [] : [mark])]), 'open in Volant Code'].join(', '));
  namespace.className = 'volant-namespace';
  namespace.textContent = label.slice(0, colon + 1);

  if (ticket.mark != null) {
    const mark = doc.createElement('span');

    mark.className = 'volant-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.dataset['volantMark'] = ticket.mark;
    mark.textContent = MARK_GLYPHS[ticket.mark];
    element.append(mark);
  }

  element.append(namespace, label.slice(colon + 1));

  return element;
}

/** Gives `element` the attributes of `wanted`, changing only those that differ. */
function syncAttributes(element: Element, wanted: Element): void {
  for (const { name } of [...element.attributes]) {
    if (!wanted.hasAttribute(name)) {
      element.removeAttribute(name);
    }
  }

  for (const { name, value } of wanted.attributes) {
    if (element.getAttribute(name) !== value) {
      element.setAttribute(name, value);
    }
  }
}

/**
 * Makes `pill` match `wanted` in place: its mark, namespace and label are matched by kind and only what differs changes, so a
 * focused pill keeps its focus and a selection in an unchanged part stays.
 */
function update(pill: Element, wanted: Element): void {
  const kind = (node: Node): string => (node.nodeType === Node.TEXT_NODE ? '#text' : (node as Element).className);
  const old = [...pill.childNodes];
  const pairs = [...wanted.childNodes].map((node) => {
    const at = old.findIndex((child) => kind(child) === kind(node));

    return { node, match: at < 0 ? null : old.splice(at, 1)[0]! };
  });

  syncAttributes(pill, wanted);

  // Removed first, so the parts that stay are not moved past them, which would clear a selection in them.
  for (const child of old) {
    child.remove();
  }

  pairs.forEach(({ node, match }, index) => {
    if (match === null) {
      pill.insertBefore(node, pill.childNodes[index] ?? null);
      return;
    }

    if (match.nodeType === Node.TEXT_NODE) {
      if (match.nodeValue !== node.nodeValue) {
        match.nodeValue = node.nodeValue;
      }
    } else {
      syncAttributes(match as Element, node as Element);

      if (match.textContent !== node.textContent) {
        match.textContent = node.textContent;
      }
    }

    if (pill.childNodes[index] !== match) {
      pill.insertBefore(match, pill.childNodes[index] ?? null);
    }
  });
}

/**
 * Puts a pill after the issue reference in each loaded card's header and each table row's title, with the list row's mark and
 * the playbook Volant Code chose, colored as the list row's stripe. A pill that matches its ticket is left alone, so a
 * pass that changes nothing makes no mutation, and one whose ticket changed is updated in place.
 */
export function applyPills(root: ParentNode, tickets: ReadonlyMap<string, BoardTicket>): void {
  const items = [
    ...[...root.querySelectorAll('[data-board-column] [data-board-card-id]')].map((element) => ({
      element,
      header: element.querySelector('[id^="board-card-header-title-"]'),
    })),
    ...tableRows(root).map(({ row, title }) => {
      const link = title.querySelector('a[href]');
      // The issue number follows the title link.
      const next = link?.nextElementSibling;

      return { element: row, header: next == null || next.classList.contains(PILL) ? (link ?? null) : next };
    }),
  ];

  for (const { element, header } of items) {
    const href = itemHref(element);
    const existing = element.querySelector(`.${PILL}`);
    const key = href === undefined ? null : issueKey(href);
    const ticket = key === null ? undefined : tickets.get(key);

    if (ticket === undefined || header === null) {
      existing?.remove();
      continue;
    }

    const wanted = pill(element.ownerDocument, ticket);

    if (existing !== null && existing.previousElementSibling === header) {
      if (!existing.isEqualNode(wanted)) {
        update(existing, wanted);
      }
    } else {
      existing?.remove();
      header.after(wanted);
    }
  }
}

/**
 * Keeps the pills on a GitHub project's cards and table rows; `tickets` is the latest read accepted, by issue (`issueKey`), which the card menu
 * uses too. A failed read removes every pill.
 */
export function ticketPills(doc: Document, read: () => Promise<BoardTicket[] | null>): BoardDecoration & { tickets(): ReadonlyMap<string, BoardTicket> } {
  let tickets = new Map<string, BoardTicket>();
  const apply = (): void => applyPills(doc, tickets);

  return {
    read: (current) => {
      void read().then((result) => {
        if (current()) {
          tickets = boardTicketsByIssue(result ?? []);
          apply();
        }
      });
    },
    apply,
    tickets: () => tickets,
  };
}
