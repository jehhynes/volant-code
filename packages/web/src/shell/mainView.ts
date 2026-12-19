// The main view: what takes the page beside the icon strip in place of the work items, one at a time, which the icon strip, the phone's
// bottom bar, the page's regions and the history entries read as one value.
import type { HeldSessions } from '../console/heldSessions.js';
import type { PluginApps } from '../plugins/pluginApps.js';
import type { Settings } from '../settings/settings.js';
import type { WorktreeBrowser } from '../worktrees/worktreeBrowser.js';

export const MAIN_VIEWS = ['settings', 'task-manager', 'worktrees'] as const;

/** A built-in view, or a plugin's app by its plugin's ID. */
export type MainView = (typeof MAIN_VIEWS)[number] | `app:${string}`;

/** The plugin ID of an app's view; null for any other view. */
export const appOf = (view: MainView | null): string | null => (view?.startsWith('app:') === true ? view.slice('app:'.length) : null);

/** The views' own features, each of which loads and closes its view. */
export interface MainViewOwners {
  readonly settings: Pick<Settings, 'isOpen' | 'open' | 'requestClose'>;
  readonly held: Pick<HeldSessions, 'isOpen' | 'open' | 'close'>;
  readonly worktrees: Pick<WorktreeBrowser, 'isOpen' | 'open' | 'close'>;
  readonly apps: Pick<PluginApps, 'shown' | 'open' | 'close'>;
}

export interface MainViews {
  /** The view shown; null for the work items. */
  shown(): MainView | null;
  /**
   * Shows `view`, or with null the work items, closing the one shown; Settings asks first over unsaved changes, and `then` runs once it closed.
   * `open`, in place of the view's own opening, opens it also while it shows.
   */
  show(view: MainView | null, then?: () => void, open?: () => void): void;
  /** Shows `view`, or closes it while it shows, the focus going back to its button. */
  toggle(view: MainView): void;
}

export function mainViews({ settings, held, worktrees, apps }: MainViewOwners): MainViews {
  const shown = (): MainView | null => (settings.isOpen() ? 'settings' : held.isOpen() ? 'task-manager' : worktrees.isOpen() ? 'worktrees' : apps.shown() !== null ? `app:${apps.shown()}` : null);
  const show = (view: MainView | null, then?: () => void, open?: () => void): void => {
    // A view shown again leaves what lies under it, as the worktree browser under Settings' Add repository….
    if (view !== null && shown() === view) {
      open?.();
      then?.();
      return;
    }

    if (settings.isOpen() && view !== 'settings') {
      settings.requestClose(() => show(view, then, open));
      return;
    }

    if (view !== 'task-manager') held.close();
    if (view !== 'worktrees') worktrees.close();
    if (appOf(view) === null) apps.close();
    if (appOf(view) !== null) apps.open(appOf(view)!);
    else if (open !== undefined) open();
    else if (view !== null) ({ settings, 'task-manager': held, worktrees })[view as (typeof MAIN_VIEWS)[number]].open();
    then?.();
  };

  return {
    shown,
    show,
    toggle: (view) => {
      if (shown() !== view) show(view);
      else if (view === 'settings') settings.requestClose();
      else if (view === 'task-manager') held.close(true);
      else if (view === 'worktrees') worktrees.close();
      else apps.close();
    },
  };
}
