// Which of the list header's dialogs shows over the page: the `headerDialog` slice. Only this module writes it; each
// dialog keeps its own state in its own slice.
import type { Store } from '../shell/store.js';

/** A dialog of the header: New session's folder browser, Restart held sessions, Update, Environments, Connect your process or Build a plugin…. */
export type HeaderDialogKind = 'new' | 'holder' | 'update' | 'environments' | 'setup' | 'plugin-build';

export function headerDialog(store: Store) {
  const slice = store.own<'headerDialog', HeaderDialogKind | null>('headerDialog', null);

  return {
    /** The dialog that shows; null with none. */
    shown: (): HeaderDialogKind | null => slice.get(),
    subscribe: slice.subscribe,
    /** Shows `kind` in place of any other. */
    open: (kind: HeaderDialogKind): void => slice.set(kind),
    /** Closes the dialog that shows; the page gives the focus back to the control that opened it (layers.ts). */
    close: (): void => slice.set(null),
  };
}

export type HeaderDialog = ReturnType<typeof headerDialog>;
