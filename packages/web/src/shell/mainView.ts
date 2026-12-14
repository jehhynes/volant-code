// The main view: what takes the page beside the icon strip in place of the work items, one at a time, which the icon strip, the phone's
// bottom bar, the page's regions and the history entries read as one value.
import type { HeldSessions } from '../console/heldSessions.js';
import type { Settings } from '../settings/settings.js';
import type { WorktreeBrowser } from '../worktrees/worktreeBrowser.js';

export const MAIN_VIEWS = ['settings', 'task-manager', 'worktrees'] as const;

export type MainView = (typeof MAIN_VIEWS)[number];

/** The views' own features, each of which loads and closes its view. */
export interface MainViewOwners {
  readonly settings: Pick<Settings, 'isOpen' | 'open' | 'requestClose'>;
  readonly held: Pick<HeldSessions, 'isOpen' | 'open' | 'close'>;
  readonly worktrees: Pick<WorktreeBrowser, 'isOpen' | 'open' | 'close'>;
}

export interface MainViews {
  /** The view shown; null for the work items. */
  shown(): MainView | null;
  /** Shows `view`, or with null the work items, closing the one shown; Settings asks first over unsaved changes, and `then` runs once it closed. */
  show(view: MainView | null, then?: () => void): void;
  /** Shows `view`, or closes it while it shows, the focus going back to its button. */
  toggle(view: MainView): void;
}

export function mainViews({ settings, held, worktrees }: MainViewOwners): MainViews {
  const shown = (): MainView | null => (settings.isOpen() ? 'settings' : held.isOpen() ? 'task-manager' : worktrees.isOpen() ? 'worktrees' : null);
  const show = (view: MainView | null, then?: () => void): void => {
    // A view shown again leaves what lies under it, as the worktree browser under Settings' Add repository….
    if (view !== null && shown() === view) {
      then?.();
      return;
    }

    if (settings.isOpen() && view !== 'settings') {
      settings.requestClose(() => show(view, then));
      return;
    }

    if (view !== 'task-manager') held.close();
    if (view !== 'worktrees') worktrees.close();
    if (view !== null) ({ settings, 'task-manager': held, worktrees })[view].open();
    then?.();
  };

  return {
    shown,
    show,
    toggle: (view) => {
      if (shown() !== view) show(view);
      else if (view === 'settings') settings.requestClose();
      else if (view === 'task-manager') held.close(true);
      else worktrees.close();
    },
  };
}
