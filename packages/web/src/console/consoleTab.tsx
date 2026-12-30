// The Console's kind of tab: last in the strip while the session has a console (console.ts) and its tab is not closed, with a close mark.
import { t } from '../language/pageTexts.js';
import { closableTab } from '../tabs/strip.js';
import { MenuRow } from '../shell/menu.js';
import { FIT_REST } from '../tabs/tabs.js';
import type { StripKind, TabKind, TabPane } from '../tabs/tabs.js';

/** What the Console's strip reads: whether the session has a console, whether its tab is closed, closing it, and choosing it again. */
export interface ConsoleStripInput {
  available(): boolean;
  closed(): boolean;
  /** Closes the tab, giving the focus to the tab shown next when it had it (`focused`). */
  close(focused: boolean): void;
  /** Opens the tab again as the operator's choice, from More's row, and gives it the focus. */
  reopen(): void;
}

/** Console, last, while the session has one and its tab is open; while closed, a row in More that opens it again. */
export function consoleStrip(input: ConsoleStripInput): StripKind {
  return {
    tabs: (context) => (input.available() && !input.closed() ? [closableTab('console', t('common.tab.console.label'), 'terminal', context, FIT_REST, input.close)] : []),
    more: () => (input.available() && input.closed() ? [{ unread: false, leads: true as const, tab: 'console', row: () => <MenuRow note="" action="open-console" icon="terminal" label={t('common.tab.console.label')} onClick={input.reopen} /> }] : []),
  };
}

/** What the Console's kind does beyond its tab: drawing it, choosing its tab, closing it, and the kind shown once it is gone. */
export interface ConsoleTabInput {
  /** Whether the session has a console. */
  available(): boolean;
  closed(): boolean;
  Pane: TabPane['Pane'];
  /** Closes the tab for the work item and session shown, which keeps it closed on this device. */
  hide(): void;
  /** Chooses the tab, opening it again if closed. */
  choose(): void;
  reopen(): void;
  /** Closes the tab by its close mark, through the page's tab closing. */
  closeTab(focused: boolean): void;
  /** The kind the conversation's pane shows in place of a Console gone, while that kind has something to show. */
  fallback(): TabKind;
}

/** The Console's kind: kept for the work item while chosen. */
export function consoleKind(input: ConsoleTabInput): TabKind {
  return {
    ...consoleStrip({ available: input.available, closed: input.closed, close: input.closeTab, reopen: input.reopen }),
    id: 'console',
    // Not while closed, so no layout keeps it chosen.
    shows: () => input.available() && !input.closed(),
    pane: { Pane: input.Pane, classes: () => ['console-pane'] },
    open: (route) => {
      if (route.t !== 'console') return false;

      if (input.available()) {
        input.choose();
      }

      return true;
    },
    route: () => ({ t: 'console' }),
    // No `show`: a closed tab's neighbor is never the Console, which the operator opens, but as the last tab left it shows.
    showLast: input.choose,
    close: input.hide,
    // Kept for the work item, and shown again while the session still has one and its tab is not closed.
    saved: { reopen: (t) => t === 'console' && input.available() && !input.closed() },
    fallback: input.fallback,
  };
}
