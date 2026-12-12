import type { HarnessSessionView } from '@volant/domain/contract/harness';
import type { ReportTool } from '@volant/domain/reports/reports';
import type { Session } from '@volant/domain/model';
import type { TicketHistory } from '../db/store.js';
import type { Registry } from '@volant/shared/registry';
import { TICKET_HISTORY } from '@volant/shared/routes/historyRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import { CATEGORIES, historyView } from './history.js';
import type { KeyLabels } from './rows.js';

export interface TicketHistoryDeps {
  /** The ticket's stored History, or null for a ticket the store does not know. */
  history(ticketId: number): TicketHistory | null;
  now(): number;
  /** A session as its harness shows it, which names its short ID and limit in History. */
  harnessView(session: Session): HarnessSessionView;
  /** The registered harnesses, whose labels History shows. */
  harnesses(): ReadonlyArray<{ id: string; label: string }>;
  /** The registered source kinds' key labels, which name sources in History's keys (`keyLabelsOf`). */
  keyLabels(): KeyLabels;
  /** The report tools, whose History lines a ticket's History shows; the built-ins without it. */
  reports?: Registry<ReportTool>;
}

/**
 * `page-history {pageKey, ticketId}`: a ticket's History, built by the server (`historyView`), with the filter chips'
 * categories: `{view, categories}`. 409 for a ticket the store does not know.
 */
export function ticketHistoryRoute(deps: TicketHistoryDeps): RouteHandler {
  const harness = (id: string) => deps.harnesses().find((one) => one.id === id);

  return handleRoute(TICKET_HISTORY, async ({ ticketId }) => {
    const history = deps.history(ticketId);

    if (history === null) {
      return { status: 409, body: { error: `Unknown ticket ${String(ticketId)}.` } };
    }

    const harnesses = { view: (session: Session) => deps.harnessView(session), label: (id: string) => harness(id)?.label ?? id };

    return { status: 200, body: { view: historyView(history, deps.now(), harnesses, deps.keyLabels(), deps.reports), categories: [...CATEGORIES] } };
  });
}
