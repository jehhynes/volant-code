// The Changes kind of tab, whose pane the Changes tab's component draws (changesPane.tsx).
import { t } from '../language/pageTexts.js';
import { changesTab, changesUnviewed } from './changes.js';
import type { ChangesView } from './changes.js';
import { useLayoutEffect } from 'preact/hooks';
import { ChangesPane } from './changesPane.js';
import type { ChangesSlice } from './changesSlice.js';
import type { IntentsSlice } from './intents.js';
import type { ViewedTicks } from './viewedTicks.js';
import type { PanePorts } from '../files/repositoryPane.js';
import type { StripKind, TabKind } from '../tabs/tabs.js';
import { MenuRow } from '../shell/menu.js';
import { rangeStart } from '../files/repositoryModel.js';
import { routeWith } from '../shell/route.js';
import type { Route } from '../shell/route.js';
import { inTabWindow } from '../shell/tabWindow.js';
import { ownerOfKey } from '../files/repoTarget.js';

/** Changes: drawn by changes.tsx from its view, with the unread dot while a changed file is not ticked viewed. */
export function changesStrip(view: () => ChangesView, open: () => void): StripKind {
  return {
    tabs: (context) => {
      const shown = view();
      const selected = context.shown === 'diff';
      const unread = changesUnviewed(shown);

      return [
        {
          id: 'changes',
          fit: 1,
          selected,
          unread,
          closable: false,
          subject: '',
          label: t('common.tab.changes.label'),
          choose: open,
          tab: () => changesTab(shown, selected, open),
          row: () => <MenuRow note="" action="diff-tab" onClick={open} icon="diff-multiple" label={t('common.tab.changes.label')} unread={unread} />,
        },
      ];
    },
  };
}

/**
 * The Changes kind, whose tab shows only while there is a worktree to read: its file in the address (`f`); `follow` runs before it opens or
 * answers whether it shows, so both are of the work item the page shows. Its pane is drawn anew for each conversation.
 */
export function changesKind(changes: ChangesSlice, ticks: ViewedTicks, follow: () => void, openAsFallback: () => void, ports: PanePorts, intents?: IntentsSlice): TabKind {
  const strip = changesStrip(() => changes.tabView(), () => changes.openChanges(null));
  const hasWorktree = (): boolean => changes.repository.get().wt !== null;

  /** The tab's address; a tab window's names where its range to the working tree starts too (`r`), but for All changes. */
  const address = (ranged: boolean): Pick<Route, 't' | 'with'> => ({ t: 'changes', with: routeWith({ f: changes.get().focusPath, r: ranged ? rangeStart(changes.repository.get().range) : null }) });

  return {
    tabs: (context) => (hasWorktree() ? strip.tabs(context) : []),
    id: 'diff',
    shows: () => {
      follow();
      return hasWorktree() && changes.get().open;
    },
    pane: {
      Pane: () => {
        const open = changes.get().open;
        const worktree = hasWorktree();

        // Drawn while not open, it is the column's fallback with nothing to show yet, as while History is closed: it opens, as no choice of the
        // operator's, and reads its list.
        useLayoutEffect(() => {
          if (!open && worktree) openAsFallback();
        }, [open, worktree]);

        if (!worktree) {
          return (
            <div class="diff-view">
              <div class="diff-host">
                <p class="empty">{t('changes.noWorktree.empty')}</p>
              </div>
            </div>
          );
        }

        return <ChangesPane key={ownerOfKey(changes.repository.get().for) ?? ''} changes={changes} ticks={ticks} ports={ports} intents={intents} />;
      },
      classes: () => ['diff-pane'],
    },
    // The column's fallback, read the first time it shows.
    openAsFallback,
    open: (route) => {
      if (route.t !== 'changes') return false;
      follow();

      const from = route.with?.['r'];

      if (from !== undefined) changes.setRange({ from, to: 'worktree' });
      changes.openChanges(route.with?.['f'] ?? null);
      return true;
    },
    route: () => address(inTabWindow()),
    routeOf: () => address(true),
  };
}
