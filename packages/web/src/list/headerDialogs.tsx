// The list header's dialogs, drawn as the page's other dialogs: the one the `headerDialog` slice shows.
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { HeaderDialog } from './headerDialog.js';
import { RestartHolderDialog } from './holderRestart.js';
import type { RestartHolder } from './holderRestart.js';
import { EnvironmentsDialogView } from './environmentsDialog.js';
import type { EnvironmentsDialog } from './environmentsDialog.js';
import type { PageEnvironments } from '../connection/environments.js';
import type { NewSession } from './newSession.js';
import { NewSessionForm } from './newSessionForm.js';

export interface HeaderDialogsProps {
  dialogs: HeaderDialog;
  newSession: NewSession;
  restart: RestartHolder;
  /** The server's latest list header, for the New session form's schedules and the holder's question. */
  header: PageHeader | null;
  /** Whether the page is this computer's. */
  local: boolean;
  environmentsDialog: EnvironmentsDialog;
  environments: PageEnvironments;
}

/** The dialog that shows: New session and its folder browser, Restart held sessions, or Environments. */
export function HeaderDialogs({ dialogs, newSession, restart, header, local, environmentsDialog, environments }: HeaderDialogsProps) {
  // Keyed by kind, so each dialog opens with its own focus.
  switch (dialogs.shown()) {
    case 'new':
      return <NewSessionForm key="new" session={newSession} header={header} local={local} />;
    case 'holder':
      return <RestartHolderDialog key="holder" restart={restart} header={header} />;
    case 'environments':
      return <EnvironmentsDialogView key="environments" dialog={environmentsDialog} environments={environments} />;
    case null:
      return null;
  }
}
