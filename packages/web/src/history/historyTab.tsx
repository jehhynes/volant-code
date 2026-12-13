// The History kind of tab: open only once asked for (historyFeature.ts), with a close mark.
import { closableTab, MenuRow } from '../tabs/strip.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { StripKind, TabKind, TabPane } from '../tabs/tabs.js';

/** What the History tab reads: whether it is open, whether the state it shows is unread, whether a work item is open to show it for, and how More's row opens it. */
export interface HistoryStripInput {
  open(): boolean;
  unread(): boolean;
  available(): boolean;
  ask(): void;
}

/**
 * History while open, and while closed a row in More that opens it for the open work item; the unread dot while the state it shows is unread and
 * another tab shows. Its close mark closes the tab, giving the focus to the tab shown next when it had it (`focused`).
 */
export function historyStrip(input: HistoryStripInput, closeTab: (focused: boolean) => void): StripKind {
  return {
    tabs: (context) => {
      if (!input.open()) {
        return [];
      }

      const unread = input.unread() && context.shown !== 'history';

      return [closableTab('history', 'History', 'history', context, 2, unread, closeTab)];
    },
    more: () => (input.open() || !input.available() ? [] : [{ unread: false, leads: true as const, tab: 'history', row: () => <MenuRow attrs={{ 'data-action': 'open-history' }} icon={<span class="codicon codicon-history" />} label="History" unread={false} onClick={input.ask} /> }]),
  };
}

/**
 * The History kind: its tab while History is open (`open`), its pane, an address that opens it for its work item (`openFor`), and its close
 * mark, which keeps it closed for the work item on this device until History is asked for again (`openFor(null)`).
 */
export function historyKind(strip: HistoryStripInput, pane: TabPane, openFor: (workItemId: number | null) => void, tabs: Pick<TabCommands, 'choose' | 'closeTab'>): TabKind {
  const kind: TabKind = {
    ...historyStrip(strip, (focused) => tabs.closeTab(kind.id, focused)),
    id: 'history',
    shows: () => strip.open(),
    pane,
    open: (route) => {
      if (route.t !== 'history') return false;
      openFor(route.w);
      tabs.choose(kind);
      return true;
    },
    route: () => ({ t: 'history' }),
    show: () => tabs.choose(kind),
    close: () => openFor(null),
    saved: 'clears',
  };

  return kind;
}
