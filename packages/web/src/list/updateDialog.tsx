// Updating Volant Code, from the bell's Update… or Settings': the `updateDialog` slice, which holds the version asked about, whether its install
// is on its way and why it failed, and the dialog. Only this module writes the slice.
import { UPDATE_INSTALL } from '@volant/shared/routes/updateRoutes';
import { t } from '../language/pageTexts.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import { useReadDelay, WORKING_MS } from '../shell/readDelay.js';
import type { Store } from '../shell/store.js';
import type { HeaderDialog } from './headerDialog.js';
import { ListDialogFrame as Frame } from './listDialogFrame.js';

interface Update {
  /** The address of the environment to update. */
  readonly address: string | null;
  readonly version: string;
  readonly busy: boolean;
  readonly error: string | null;
}

/** Adds the updateDialog slice to the store; `post` gives the commands of the environment at an address, and `dialogs` shows the dialog. */
export function updateDialog(store: Store, post: (address: string | null) => Post, dialogs: HeaderDialog) {
  const slice = store.own<'updateDialog', Update>('updateDialog', { address: null, version: '', busy: false, error: null });
  let installed: () => void = () => {};

  return {
    get: (): Update => slice.get(),
    subscribe: slice.subscribe,
    /** Asks whether to update the environment at `address`, null for the page's own, to `version`; `done` runs once it is installed. */
    open: (address: string | null, version: string, done: () => void = () => {}): void => {
      // An install on its way keeps its dialog.
      if (!slice.get().busy) {
        slice.set({ address, version, busy: false, error: null });
        installed = done;
      }

      dialogs.open('update');
    },
    /** Closes the dialog; an install on its way goes on, and the bell says when it is done. */
    close: (): void => dialogs.close(),
    go: async (): Promise<void> => {
      const { address, version, busy } = slice.get();

      if (busy) return;
      slice.set({ ...slice.get(), busy: true, error: null });

      const answer = await call(post(address), UPDATE_INSTALL, { version });

      slice.set({ ...slice.get(), busy: false, error: 'value' in answer ? null : String(answer.failed.body['error'] ?? t('common.serverNoAnswer.error')) });

      if ('value' in answer) {
        installed();
        if (dialogs.shown() === 'update') dialogs.close();
      }
    },
  };
}

export type UpdateDialog = ReturnType<typeof updateDialog>;

export function UpdateDialogView({ update }: { update: UpdateDialog }) {
  const { version, busy, error } = update.get();
  // From the install rather than the press, as the dialog can be closed and opened again while it runs.
  const working = useReadDelay(busy, null, WORKING_MS);

  return (
    <Frame
      title={t('list.update.question', { version })}
      dismiss={update.close}
      focus=".dialog-button"
      buttons={
        <>
          <button type="button" class="dialog-button" data-action="list-dialog-cancel" data-dismiss onClick={update.close}>
            {t('common.close.label')}
          </button>
          <button type="button" class="dialog-button primary" data-action="list-dialog-go" disabled={busy} aria-busy={working ? 'true' : undefined} onClick={() => void update.go()}>
            {t('list.update.install.label')}
          </button>
        </>
      }
    >
      <p class="dialog-detail">{t('list.update.install.help')}</p>
      {error === null ? null : <p class="dialog-error" role="alert">{error}</p>}
    </Frame>
  );
}
