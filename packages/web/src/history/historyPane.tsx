// History's components: the History tab's pane and the States dialog over the page, each drawn as the page
// draws, with its controls' actions.
import type { StateView } from '@volant/shared/routes/conversationRoutes';
import { HistoryActionsContext, renderFiltersSheet, renderHistory, renderStatesDialog } from './history.js';
import type { HistoryActions, HistoryHead, HistoryOpen } from './history.js';

/**
 * What History draws: the History shown, the open work item's head and pinned state, the time, whether the page has the phone's layout and
 * its controls' actions.
 */
export interface HistoryDrawn {
  open: HistoryOpen | null;
  head: HistoryHead;
  state: StateView | null;
  now: number;
  phone: boolean;
  actions: HistoryActions;
}

/** The History tab's pane: the ticket's History while the open work item's row offers one (`offered`), else its head alone. */
export function HistoryPane({ open, head, state, now, phone, actions, offered, local }: HistoryDrawn & { offered: boolean; local: boolean }) {
  return (
    <HistoryActionsContext.Provider value={actions}>
      {renderHistory(offered ? open : null, state, now, head, local, phone)}
    </HistoryActionsContext.Provider>
  );
}

/** The States dialog while the History shown has one open, else the phone's filter sheet while open. */
export function HistoryStates({ open, head, state, now, phone, actions }: HistoryDrawn) {
  const dialog = renderStatesDialog(open, state, now, head) ?? renderFiltersSheet(open, phone);

  return dialog === null ? null : (
    <HistoryActionsContext.Provider value={actions}>
      {dialog}
    </HistoryActionsContext.Provider>
  );
}
