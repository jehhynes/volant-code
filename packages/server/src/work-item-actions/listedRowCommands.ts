import { t } from '@volant/shared/language/serverTexts';
import type { FlowEvent } from '../flow/flow.js';
import type { LogLevel } from '@volant/domain/contract/log';
import { isNotNow } from '@volant/domain/transitions/domain';
import { REFUSAL } from '@volant/shared/routes/route';
import { windowOf } from '../access/workspaces.js';
import type { Launcher, WorkspaceNotWritten } from '../launch.js';
import { actionRowOf, listedRow } from '../read-model/readModel.js';
import type { ReadModel } from '../read-model/readModel.js';
import type { RowTarget } from '../read-model/rowTarget.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { parseAction } from './operatorEvents.js';
import { rowOpenUrl } from './pageOpens.js';
import { RowCommands } from './rowCommands.js';
import { runAction } from './workActions.js';
import type { SentControl, WorkActions } from './workActions.js';

interface ListedRowCommandsDeps {
  /** The list as it is now, with the row of `target` when the page can show one. */
  views(target: RowTarget): { model: Pick<ReadModel, 'groups'>; snapshot: Pick<Snapshot, 'workItems' | 'pool' | 'repoKeys'> };
  workActions: WorkActions;
  send(event: FlowEvent): string | null;
  launch: Pick<Launcher, 'openCode' | 'openUrl'>;
  windows: string;
  log(line: string, level?: LogLevel): void;
}

/** The page's row commands, checked against the current list and the older Done rows. */
export function listedRowCommands({ views, workActions, send, launch, windows, log }: ListedRowCommandsDeps): RowCommands {
  /** Runs the action on the current row. Uses `gone` if the row is missing and `cannot` if parsing rejects the event before dispatch. */
  const runListed = (target: RowTarget, id: string, sent: SentControl, gone: string, cannot: string) => {
    const { model, snapshot } = views(target);
    const row = actionRowOf(model, snapshot, target);

    return row === null ? { error: gone, code: REFUSAL.notOffered } : runAction(workActions, row, id, sent, { send: (event) => {
      const parsed = parseAction(event);
      const why = parsed === null ? cannot : send(parsed);

      // A refusal that says only "not now" carries its code, so the page shows it as a plain card.
      return why !== null && isNotNow(why) ? { error: why, code: REFUSAL.notNow } : why;
    } });
  };
  // The list rows' commands from the page.
  return new RowCommands({
    // The page's row actions run the registered work item actions, rechecked against the row as it is now.
    rowAction: (workItemId, name, extra) => runListed({ workItemId }, name.id, extra, t('row.goneItem.error'), t('row.notOffered.error')),
    // A pool ticket's actions, which the page runs from its row's menu, rechecked against the row as it is now.
    poolAction: (ticketId, name, extra) => runListed({ ticketId }, name.id, extra, t('row.goneTicket.error'), t('row.notOfferedTicket.error')),
    // The page's Open in VS Code, which starts VS Code on the row's workspace file or folder.
    async rowCommand(workItemId) {
      const { model, snapshot } = views({ workItemId });
      const item = listedRow(model, { workItemId }) === null ? undefined : snapshot.workItems.find((one) => one.id === workItemId);
      const window = item === undefined ? null : windowOf(item, windows, snapshot.repoKeys.labels);

      if (item === undefined || window?.file == null) {
        return item === undefined ? t('row.goneItem.error') : t('row.notOffered.error');
      }

      let failure: void | WorkspaceNotWritten;

      try {
        failure = await launch.openCode(window);
      } catch (error) {
        return t('row.codeNotStarted.error', { why: (error as Error).message });
      }

      if (failure !== undefined) {
        log(`workspace file ${window.file} not written: ${String(failure.cause)}`, 'warn');
        return failure.message;
      }

      log(`page: Open in VS Code for work item ${workItemId} in ${window.file}`);
      return null;
    },
    // The installed page's link, opened in the default browser only when its row holds it now.
    rowOpen: (listed, url) => {
      const row = listedRow(views(listed).model, listed);
      const target = row === null ? null : rowOpenUrl(row, url);

      if (target === null) {
        return row === null ? t('row.goneItem.error') : t('row.linkGone.error');
      }

      try {
        launch.openUrl(target);
        return null;
      } catch (error) {
        return t('row.browserNotOpened.error', { url, why: (error as Error).message });
      }
    },
  });
}
