// What the page does with a select's answer: a refusal says why, under the work item's
// placeholder or in the toast, and a failed open's Try again and Back.
import type { List } from '../list/listFeature.js';
import type { RowControlSlice } from '../list/rowControl.js';
import type { Links } from '../tabs/linksFeature.js';
import { isPhone } from './layout.js';
import type { OpeningActions } from './opening.js';
import type { PageLayoutSlice } from './pageLayout.js';
import { itemRowKey } from '../list/listState.js';
import { LIST_HASH, workHash } from './route.js';
import type { Answered, SelectionSlice, Target } from './selection.js';
import type { Toast } from './toast.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';

/** The owners a select's answer and a failed open's controls change. */
export interface SelectAnswerOwners {
  readonly selection: Pick<SelectionSlice, 'wanted' | 'wantedEnvironment' | 'retry' | 'leave'>;
  readonly links: Pick<Links, 'refused'>;
  readonly rowControl: Pick<RowControlSlice, 'drop' | 'waitsFor'>;
  readonly list: Pick<List, 'focusRow' | 'closeRowMenus'>;
  readonly layout: Pick<PageLayoutSlice, 'listChosen'>;
  readonly toast: Pick<Toast, 'refuse'>;
  readonly session: Pick<SessionSlice, 'clear'>;
  /** Back to the list on a phone (browserHistory.ts). */
  back(): void;
  /** The work item shown was deleted (browserHistory.ts). */
  deleted(workItemId: number, environmentId: string | null): void;
  /** The ID an environment's routes and row keys name it by: null for the page's own (environments.ts `routeId`). */
  routeId(address: string | null): string | null;
}

export interface SelectAnswers {
  /** After a select's answer has changed the selection. */
  answered(asked: Target, outcome: Answered, error: string): void;
  /** The work item shown was deleted, on this device or another: the page shows none, and a phone goes back to the list. */
  gone(workItemId: number): void;
  /** A failed open's controls: Try again asks for the open once more; Back leaves it. */
  readonly opening: OpeningActions;
}

export function selectAnswers(owners: SelectAnswerOwners): SelectAnswers {
  const { selection, links, rowControl, list, layout, toast } = owners;
  /** The row key and the address of the shown work item, in the shown environment; null and `#` with none. */
  const shownPlace = (): { row: string | null; hash: string } => {
    const shown = selection.wanted();
    const id = owners.routeId(selection.wantedEnvironment());

    return shown === null ? { row: null, hash: '#' } : { row: itemRowKey(shown, id), hash: workHash(shown, id) };
  };
  /** Back to the list from an open that failed: the work item the server still shows is the page's again, and a phone shows the list. */
  const leaveOpening = (): void => {
    const shown = selection.leave();
    const place = shownPlace();

    // The list's keyboard place follows back to the work item shown, as after a refused select of the shown one's dropdown.
    list.focusRow(place.row);
    rowControl.drop();
    history.replaceState(history.state, '', place.hash);

    if (isPhone() || shown === null) {
      owners.back();
    }
  };

  return {
    answered: (asked, outcome, error) => {
      const askedRow = itemRowKey(asked.workItemId, owners.routeId(asked.environment ?? null));

      if (outcome !== 'taken') links.refused(asked.workItemId);
      if (outcome !== 'taken' && rowControl.waitsFor(askedRow)) rowControl.drop();
      // The conversation kept through the reconnect is not the server's: the failed open shows in its place, and Back finds none.
      if (outcome === 'lost') owners.session.clear();

      if (outcome === 'refused') {
        // Another conversation or session of the shown work item's dropdown: the shown one stays, with why above its box.
        const place = shownPlace();

        list.focusRow(place.row);
        rowControl.drop();
        list.closeRowMenus(askedRow);
        // A phone's list keeps its own address.
        history.replaceState(history.state, '', isPhone() && layout.listChosen() ? LIST_HASH : place.hash);
        toast.refuse(error);
      }
    },
    gone: (workItemId) => {
      // The deleted work item's environment, before the page leaves it.
      const environmentId = owners.routeId(selection.wantedEnvironment());

      selection.leave();
      list.focusRow(null);
      rowControl.drop();

      // The list shows nothing selected, and the address names no work item, as at the start; a phone's list keeps its own address.
      if (!isPhone()) {
        history.replaceState(history.state, '', '#');
      }

      owners.deleted(workItemId, environmentId);
    },
    opening: {
      retry: () => {
        selection.retry();
      },
      back: () => leaveOpening(),
    },
  };
}
