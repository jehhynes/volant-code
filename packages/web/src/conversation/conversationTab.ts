// The conversation's kind of tab: Agent, first in the conversation's strip, whose pane is the timeline.
import { t } from '../language/pageTexts.js';
import { fixedTab } from '../tabs/strip.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { StripKind, TabKind, TabPane } from '../tabs/tabs.js';

/** Agent, first in the conversation's strip; the column's strip has none, as the conversation keeps its own pane beside it. */
export const conversationStrip: StripKind = {
  tabs: (context) => (context.layout === 'narrow' ? [fixedTab('conversation', t('common.tab.agent.label'), 'vc-agent', context, 0)] : []),
};

/** The conversation's kind: always something to show, named by an address with no tab, which the tab choice chooses; `Pane` shows the timeline. */
export function conversationKind(tabs: Pick<TabCommands, 'choose'>, Pane: TabPane['Pane']): TabKind {
  const kind: TabKind = {
    ...conversationStrip,
    id: 'conversation',
    shows: () => true,
    pane: { Pane, classes: () => ['conversation-pane'] },
    open: (route) => {
      if (route.t !== null) return false;
      tabs.choose(kind);
      return true;
    },
    route: () => ({ t: null }),
  };

  return kind;
}
