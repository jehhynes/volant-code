import { t } from '@volant/shared/language/serverTexts';
import type { HarnessSessionView } from '@volant/domain/contract/harness';
import type { ReportTool } from '@volant/domain/reports/reports';
import type { Session } from '@volant/domain/model';
import type { TicketHistory } from '../db/store.js';
import type { Registry } from '@volant/shared/registry';
import { TICKET_HISTORY } from '@volant/shared/routes/historyRoutes';
import { isWorktree } from '../git/worktrees.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import { historyCategories, historyView } from './history.js';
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
  /** Whether a worktree's folder is still a git worktree; `isWorktree` without it. */
  isWorktree?(path: string): boolean;
}

/**
 * `page-history {pageKey, ticketId}`: a ticket's History, built by the server (`historyView`), with the filter chips'
 * categories: `{view, categories}`. 409 for a ticket the store does not know. Its head links only the worktrees whose folder is still a git
 * worktree, as the work item's worktree list does; the timeline still records the others (operator decision 2026-12-15).
 */
export function ticketHistoryRoute(deps: TicketHistoryDeps): RouteHandler {
  const harness = (id: string) => deps.harnesses().find((one) => one.id === id);
  const live = deps.isWorktree ?? isWorktree;

  return handleRoute(TICKET_HISTORY, async ({ ticketId }) => {
    const stored = deps.history(ticketId);

    if (stored === null) {
      return { status: 409, body: { error: t('history.unknownTicket.error', { ticket: String(ticketId) }) } };
    }

    const history = { ...stored, worktrees: stored.worktrees.filter((worktree) => live(worktree.path)) };
    const harnesses = { view: (session: Session) => deps.harnessView(session), label: (id: string) => harness(id)?.label ?? id };

    return { status: 200, body: { view: historyView(history, deps.now(), harnesses, deps.keyLabels(), deps.reports), categories: historyCategories() } };
  });
}
