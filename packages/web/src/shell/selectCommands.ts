// Opening a work item, or one session of the shown work item, from the page. Each command starts sending the comments
// still waiting and takes its steps in the same task, while the page still shows what it leaves, its places and tabs kept before the
// selection slice (selection.ts) takes the choice, and draws.
import type { WorkItemTabs } from './workItemTabs.js';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { HeldSessions } from '../console/heldSessions.js';
import type { NewSessionCover } from '../list/newSession.js';
import type { CardLinks } from '../conversation/cardLinks.js';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import type { CardDictation } from '../conversation/cardDictation.js';
import type { Interactions } from '../conversation/interactions.js';
import type { List } from '../list/listFeature.js';
import type { RowControlSlice } from '../list/rowControl.js';
import type { Links } from '../tabs/linksFeature.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { PageLayoutSlice } from './pageLayout.js';
import { CONVERSATION_ENTRY, conversationEntry, LIST_HASH, viewEntry, workHash, worktreesEntry } from './route.js';
import { itemRowKey } from '../list/listState.js';
import type { SelectionSlice } from './selection.js';
import type { Toast } from './toast.js';

/** The page parts the commands use that are built after them, since they take the commands. */
export interface SelectingParts {
  list: Pick<List, 'focusRow' | 'waitsForFocus' | 'closeRowMenus' | 'cancelDialog'> & { drawer: Pick<List['drawer'], 'close'> };
  links: Pick<Links, 'selected'> & { pool: Pick<Links['pool'], 'end'> };
  composer: Pick<ComposerFeature, 'leave' | 'mayLeave'>;
  interactions: Pick<Interactions, 'leave'>;
  /** The question cards' mic, whose words go into its card's comment before the page leaves the conversation. */
  cardMic: Pick<CardDictation, 'finish'>;
  cards: Pick<CardLinks, 'drop'>;
  /** Keeps the shown work item's tabs (workItemTabs.ts). */
  workTabs: Pick<WorkItemTabs, 'remember'>;
  /** Server, closed when opening a work item. */
  held?: Pick<HeldSessions, 'close'>;
  /** The subagent shown in its session's place, which goes once the page leaves for another work item or session. */
  subagents?: { navigated(): void };
}

/** What the commands are given from outside the page's state: the browser's history, whose entries a phone's conversation adds, and the toast. */
export interface SelectingPorts {
  readonly history: Pick<History, 'state' | 'replaceState' | 'pushState'>;
  readonly toast: Pick<Toast, 'clear'>;
  /** The ID an environment's routes and row keys name it by: null for the page's own (environments.ts `routeId`). */
  routeId(address: string | null): string | null;
}

/**
 * The owners the commands read and command: the selection; the scope shown; the row control waiting for its work item; the tab choice; the
 * layout, whose phone list stays or gives way to the conversation; and the parts built after the commands.
 */
export interface SelectingOwners {
  readonly selection: Pick<SelectionSlice, 'asking' | 'choose' | 'chooseSession' | 'settle' | 'wantedEnvironment'>;
  readonly session: { scope(): ScopeView | null };
  readonly rowControl: Pick<RowControlSlice, 'drop'>;
  readonly tabs: Pick<TabCommands, 'fold' | 'clearChoices'>;
  readonly layout: Pick<PageLayoutSlice, 'listing' | 'chooseList' | 'wide' | 'maximize'>;
  /** The list header's New session draft in the conversation's place, which a work item chosen ends, the draft kept. */
  readonly cover?: Pick<NewSessionCover, 'end'>;
  readonly parts: () => SelectingParts;
}

/** The selection's commands. */
export function selectCommands({ history, toast, routeId }: SelectingPorts, { selection, session, rowControl, tabs, layout, cover, parts }: SelectingOwners) {
  /** Starts sending each comment still waiting to its conversation, while the page still shows it; the select waits for the answers (selection.ts). */
  const leaveCards = (): void => {
    parts().cardMic.finish();
    void parts().interactions.leave();
    parts().cards.drop();
  };

  const commands = {
    /**
     * Opens a work item. `sessionId` names an earlier session of it to show read-only; null shows its current session. `behind` selects it for a
     * row menu's control that acts in place: a phone's list and a drawer stay shown, and a refusal shows in the toast. `environment` is the
     * address of the environment that holds it, null for the page's own; left out, the shown one's. False when
     * the composer asks first whether to discard a message, which chooses nothing yet.
     */
    select(workItemId: number, sessionId: string | null = null, behind = false, environment?: string | null): boolean {
      const at = environment === undefined ? selection.wantedEnvironment() : environment;
      // The work item shown is this one, in this environment.
      const same = session.scope()?.workItemId === workItemId && at === selection.wantedEnvironment();
      const hash = workHash(workItemId, routeId(at));

      // A message in a New session draft, the list header's or in this work item…, is discarded only once the operator says so, which chooses again. A row's control
      // waiting for this choice is dropped meanwhile, so a later opening of its work item never runs it unasked.
      if (!parts().composer.mayLeave(() => void commands.select(workItemId, sessionId, behind, environment))) {
        rowControl.drop();
        return false;
      }

      leaveCards();

      const { list, links, composer } = parts();

      parts().subagents?.navigated();
      links.selected(workItemId);
      // Whether the phone's list shows in the conversation's place, before this choice.
      const listing = layout.listing();
      // The phone's list stays in the conversation's place.
      const stay = behind && listing;

      list.focusRow(itemRowKey(workItemId, routeId(at)));
      if (!list.waitsForFocus()) rowControl.drop();
      list.closeRowMenus();

      // The work item left keeps its tabs, for when it is opened again; each of its panes keeps its own place as it ends.
      parts().workTabs.remember();
      // A work item chosen shows in a pool ticket's place, and in New session's draft's.
      links.pool.end();
      cover?.end();

      // Choosing a work item closes Server and hides the drawer, unless the control acts in place.
      if (!behind) {
        parts().held?.close();
        list.drawer.close();
      }
      // Another work item shows its own head and a placeholder at once, not the one shown before (opening.tsx).
      // A session of the shown work item opens under the same head.
      // Behind a phone's list or a drawer it opens as under the shown head, so a refusal shows in the toast rather than in the conversation the
      // list hides.
      // So does the shown one while the server was last asked for another, which may show first.
      const asking = selection.asking();
      const placeholder = !behind && (!same || (asking !== null && asking !== workItemId));

      selection.choose({ workItemId, sessionId, ...(at === null ? {} : { environment: at }) }, placeholder);
      // The maximized column restores for the placeholder, so the opening, or why it failed, shows.
      if (placeholder) layout.maximize(false);
      toast.clear('danger');

      layout.chooseList(stay);
      composer.leave();
      tabs.clearChoices();
      // On a phone, a conversation opened from the list is a history entry of its own, which the browser's back, as Android's back button, leaves.
      // Behind the phone's list the address stays the list's (keepRoute). If Server was open over the list, or the worktree browser over
      // the list or a conversation, or Settings, as a work item started from it opens, replace its entry.
      if (!stay && ((listing && viewEntry(history.state) === 'task-manager') || viewEntry(history.state) === 'settings' || worktreesEntry(history.state) !== null)) {
        history.replaceState({ [CONVERSATION_ENTRY]: true }, '', hash);
      } else if (!stay && listing && !conversationEntry(history.state)) {
        history.replaceState(history.state, '', LIST_HASH);
        history.pushState({ [CONVERSATION_ENTRY]: true }, '', hash);
      } else if (!stay) {
        history.replaceState(history.state, '', hash);
      }

      // Where the column folds into the conversation's tabs, the work item already open shows its Agent tab again; another opens on it
      // with its hello (`openTabs`), so a refused select leaves the open work item's tab as it was.
      if (same && !layout.wide()) {
        tabs.fold();
      }

      selection.settle();
      // The row control's form closes last, since closing an open one draws the page.
      list.cancelDialog();
      return true;
    },
    /**
     * Shows one session of the shown work item from its dropdown or the earlier session's note: an earlier one, or with null its current
     * one, through the same requests as `select`, keeping the tab, the artifact and the places shown. A session of another work item opens as
     * that work item does.
     */
    openSession(workItemId: number, sessionId: string | null, chosen?: () => void): void {
      const scope = session.scope();

      if (scope?.workItemId !== workItemId) {
        commands.select(workItemId, sessionId);
        return;
      }

      if (!parts().composer.mayLeave(() => void commands.openSession(workItemId, sessionId, chosen))) {
        return;
      }

      leaveCards();

      const { list, links, composer } = parts();

      list.closeRowMenus();
      parts().held?.close();
      links.pool.end();
      cover?.end();
      composer.leave();
      toast.clear('danger');
      parts().subagents?.navigated();
      // A subagent chosen of this session shows once its scope comes (subagents.ts).
      chosen?.();
      const environment = selection.wantedEnvironment();

      selection.chooseSession({ workItemId, sessionId: sessionId === scope.workItem?.sessionId ? null : sessionId, ...(environment === null ? {} : { environment }) });
      selection.settle();
    },
  };

  return commands;
}

export type SelectCommands = ReturnType<typeof selectCommands>;
