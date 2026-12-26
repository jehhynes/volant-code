// The list header's dialogs, drawn as the page's other dialogs: the one the `headerDialog` slice shows.
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { HeaderDialog } from './headerDialog.js';
import { RestartHolderDialog } from './holderRestart.js';
import type { RestartHolder } from './holderRestart.js';
import { UpdateDialogView } from './updateDialog.js';
import type { UpdateDialog } from './updateDialog.js';
import { SetupDialogView } from '../setup/setupDialog.js';
import type { SetupDialog } from '../setup/setupDialog.js';
import { EnvironmentsDialogView } from './environmentsDialog.js';
import type { EnvironmentsDialog } from './environmentsDialog.js';
import type { PageEnvironments } from '../connection/environments.js';
import type { NewSession } from './newSession.js';
import { FolderBrowser } from './folderBrowser.js';

export interface HeaderDialogsProps {
  dialogs: HeaderDialog;
  newSession: NewSession;
  restart: RestartHolder;
  update: UpdateDialog;
  setup: SetupDialog;
  /** The server's latest list header, for the holder's question. */
  header: PageHeader | null;
  /** Whether the page is this computer's. */
  local: boolean;
  environmentsDialog: EnvironmentsDialog;
  environments: PageEnvironments;
  /** Whether New session's draft starts in this computer's environment, whose folder browser lists every folder. */
  newLocal?: boolean | undefined;
}

/** The dialog that shows: New session's folder browser, Restart held sessions, Update, Environments, or Connect your process. */
export function HeaderDialogs({ dialogs, newSession, restart, update, setup, header, local, environmentsDialog, environments, newLocal }: HeaderDialogsProps) {
  // Keyed by kind, so each dialog opens with its own focus.
  switch (dialogs.shown()) {
    case 'new': {
      const form = newSession.get();

      return form?.browser == null ? null : <FolderBrowser key="new" browser={form.browser} places={form.places} local={newLocal ?? local} session={newSession} dismiss={newSession.closeBrowser} />;
    }
    case 'holder':
      return <RestartHolderDialog key="holder" restart={restart} header={header} />;
    case 'update':
      return <UpdateDialogView key="update" update={update} />;
    case 'environments':
      return <EnvironmentsDialogView key="environments" dialog={environmentsDialog} environments={environments} />;
    case 'setup':
      return <SetupDialogView key="setup" dialog={setup} />;
    case null:
      return null;
  }
}
