// A row's controls: the form of the control the operator chose, what is entered in it, and whether a control
// runs on the server, which makes the others wait. Only this module writes the slice.
import type { PageAction, RowControl } from '@volant/shared/routes/workItemActionRoutes';
import type { Route as Declared } from '@volant/shared/routes/route';
import { REFUSAL } from '@volant/shared/routes/route';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND } from '@volant/shared/routes/workItemActionRoutes';
import { t } from '../language/pageTexts.js';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import { formDialog } from '../dialogs/dialogModel.js';
import type { FormDialog } from '../dialogs/dialogModel.js';
import type { Store } from '../shell/store.js';
import type { Toast, ToastWork } from '../shell/toast.js';
import type { ListRow } from './listState.js';
import type { ListSlice } from './listSlice.js';

export interface RowAction {
  /** The dialog over the page that asks before a control or picks a snooze, with what is entered in it; null with none. */
  readonly dialog: FormDialog | null;
  /** A control runs, so the row's controls wait. */
  readonly acting: boolean;
}

/**
 * What the controls call on the server: a declared route with the page key, a new operation ID, and the
 * clock for a snooze's days.
 */
export interface RowActionPorts {
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  newOp(): string;
  now(): number;
  /** The commands of the environment at `address` (null for the page's own), which a row's own controls go to; the shown one's when left out. */
  clientOf?(address: string | null): Pick<RowActionPorts, 'callRoute' | 'newOp'>;
}

/**
 * Adds the slice to the store and gives its selectors and commands. `list` gives the rows and the selected work item's, `session` the scope a
 * control names, and `toast` shows why a control failed.
 */
export function rowActions(store: Store, ports: RowActionPorts, list: Pick<ListSlice, 'row' | 'rowByKey'>, session: Pick<SessionSlice, 'scope'>, toast: Pick<Toast, 'show' | 'clear' | 'working'>, listing: () => boolean) {
  const slice = store.own<'rowAction', RowAction>('rowAction', { dialog: null, acting: false });
  /** The commands of the environment that holds a row: a row menu's control goes there, the selected work item's once it shows. */
  const clientOf = (row: ListRow): Pick<RowActionPorts, 'callRoute' | 'newOp'> => ports.clientOf?.(row.environment ?? null) ?? ports;
  /**
   * Shows how a control ended: its card, if it has one, turns into a check or says why it was refused, a refusal that says only "not now" as a plain
   * card. One that worked closes the failures shown.
   */
  const ended = (error: string | null, body: Record<string, unknown> | undefined, card: ToastWork | null): void => {
    const tone = body?.['code'] === REFUSAL.notNow ? 'default' : 'danger';

    if (error === null) {
      toast.clear('danger');
      card?.done();
    } else if (card !== null) card.failed(error, tone);
    else toast.show(error, tone);
  };
  /**
   * Shows in the toast that a control of `row` runs, for one that changes nothing the page shows (operator decision 2026-12-25). The row's main
   * control and those of its work, as Start, Retry and Stop session, show in the conversation and its header, so they give null but while a phone's
   * list covers those (`listing`).
   */
  const cardOf = (row: ListRow, { label, group }: Pick<PageAction, 'label' | 'group'>): ToastWork | null =>
    (group === 'main' || group === 'work') && !listing() ? null : toast.working(`${label.replace(/…$/, '')} · ${row.title}`);
  /** Sets the dialog's entries, while it is open. */
  const entered = (change: (dialog: FormDialog) => FormDialog): void => {
    const { dialog } = slice.get();
    const next = dialog === null ? null : change(dialog);

    if (next !== dialog) {
      slice.set({ ...slice.get(), dialog: next });
    }
  };
  /**
   * Runs a row's control, named by its ID: `row-action` on the selected work item, or `pool-action` on a pool ticket; the server checks again that
   * its row still offers it. `card` shows that it runs; a dialog's control has its dialog for that, and its card comes with the answer.
   */
  const run = async (key: string, action: Pick<PageAction, 'id' | 'label' | 'group'>, extra: RowControl, card: ToastWork | null = null): Promise<void> => {
    const { id, label } = action;
    const row = list.rowByKey(key);

    slice.set({ ...slice.get(), acting: true });

    const answer =
      row === null
        ? { failed: { status: 409, body: { error: t('list.row.gone.error') } } }
        : row.workItemId !== null
          ? await clientOf(row).callRoute(ROW_ACTION, { scopeGen: session.scope()?.scopeGen ?? -1, opId: ports.newOp(), workItemId: row.workItemId, id, ...extra })
          : await clientOf(row).callRoute(POOL_ACTION, { opId: ports.newOp(), ticketId: row.ticketId ?? -1, id, ...extra });

    slice.set({ dialog: null, acting: false });
    if ('failed' in answer) ended(String(answer.failed.body['error'] ?? t('list.row.actionFailed.error', { action: label.replace(/…$/, ''), status: String(answer.failed.status) })), answer.failed.body, card);
    else ended(null, undefined, card ?? cardOf(row!, action));
  };
  const commandText = (row: ListRow): string => `${t('common.openInCode.label')} · ${row.title}`;

  return {
    // ---- Selectors ----
    dialog: (): FormDialog | null => slice.get().dialog,
    acting: (): boolean => slice.get().acting,
    subscribe: slice.subscribe,

    // ---- Commands ----
    /** The card of a control that runs at the press, shown before its work item is selected; null for one with a form or without a card. */
    card: (key: string, id: string): ToastWork | null => {
      const row = list.rowByKey(key);
      const action = row?.actions.find((one) => one.id === id);

      return row === null || action === undefined || action.form !== null || slice.get().acting ? null : cardOf(row, action);
    },
    /**
     * A control of a row's menu, the header's for the open work item or a pool ticket's in the list: one with a form opens it, any other runs at
     * once, `card` showing it. A work item's controls run only on the open one, as the server checks.
     */
    choose: (key: string, id: string, card: ToastWork | null = null): Promise<void> | void => {
      const row = list.rowByKey(key);
      const action = row?.actions.find((one) => one.id === id);

      if (row === null || action === undefined || slice.get().acting || (row.workItemId !== null && row.workItemId !== list.row()?.workItemId)) {
        return card?.close();
      }

      if (action.form === null) return run(key, action, {}, card);
      slice.set({ ...slice.get(), dialog: formDialog(key, action, action.form, ports.now()) });
    },
    /** A row's VS Code control on the selected work item: the server opens its window in VS Code, or says why not. */
    runCommand: async (shown: ToastWork | null = null): Promise<void> => {
      const row = list.row();

      // The selected row is always a work item's.
      if (row === null || row.workItemId === null || slice.get().acting) {
        return shown?.close();
      }

      const card = shown ?? toast.working(commandText(row));

      slice.set({ ...slice.get(), acting: true });

      const answer = await ports.callRoute(ROW_COMMAND, { scopeGen: session.scope()?.scopeGen ?? -1, opId: ports.newOp(), workItemId: row.workItemId });

      slice.set({ ...slice.get(), acting: false });
      if ('value' in answer) ended(null, undefined, card);
      else ended(String(answer.failed.body['error'] ?? t('list.row.actionFailed.error', { action: t('common.openInCode.label'), status: String(answer.failed.status) })), undefined, card);
    },
    /** The card of a row's VS Code control, shown before its work item is selected. */
    commandCard: (key: string): ToastWork | null => {
      const row = list.rowByKey(key);

      return row === null || slice.get().acting ? null : toast.working(commandText(row));
    },
    /** Runs the dialog's control with what its form sends. */
    go: (sent: RowControl): Promise<void> | void => {
      const { dialog, acting } = slice.get();

      if (dialog !== null && !acting) return run(dialog.row, dialog.action, sent);
    },
    /** Closes the dialog. */
    cancel: (): void => {
      if (slice.get().dialog !== null) slice.set({ ...slice.get(), dialog: null });
    },
    /** The dialog's field at `index` holds `value`. */
    enter: (index: number, value: string): void => entered((dialog) => (index in dialog.values ? { ...dialog, values: dialog.values.map((one, at) => (at === index ? value : one)) } : dialog)),
    /** A wake field's date picked, which chooses On, or cleared. */
    pick: (index: number, day: string): void => entered((dialog) => ({ ...dialog, day, values: day === '' ? dialog.values : dialog.values.map((one, at) => (at === index ? 'date' : one)) })),
  };
}

export type RowActions = ReturnType<typeof rowActions>;
