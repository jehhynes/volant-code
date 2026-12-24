// The folder browser of New session's Folder chip (newSession.ts), as a dialog: the starting places, or a folder's subfolders, from `page-folders`.
import type { FolderPlaces } from '@volant/shared/routes/newSessionRoutes';
import { ListDialogFrame as Frame } from './listDialogFrame.js';
import { showWorking } from '../shell/working.js';
import type { FolderBrowser as Browser, NewSession } from './newSession.js';

/** A folder path's parts, as the folder browser's breadcrumb shows them. */
export function pathParts(path: string): string[] {
  return path.split(/[\\/]+/).filter((part) => part !== '');
}

/** The browser: Back returns to the draft, Use this folder sets its folder. `local`: whether the page is this computer's, which lists every folder. */
export function FolderBrowser({ browser, places, local, session, dismiss }: { browser: Browser; places: Readonly<FolderPlaces> | null; local: boolean; session: Pick<NewSession, 'browse' | 'escape' | 'closeBrowser' | 'useBrowsed'>; dismiss: () => void }) {
  const row = (path: string, label: string, icon = 'folder') => (
    <li key={path} role="none">
      <button type="button" class="folder-row" role="option" data-action="list-browse-open" data-path={path} data-tip={path} onClick={(event) => showWorking(event.currentTarget, () => session.browse(path))}>
        <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
        <span class="folder-name">{label}</span>
      </button>
    </li>
  );
  const groups =
    browser.path === null
      ? [
          { label: 'Recent', folders: places?.recent ?? [] },
          { label: 'Repositories', folders: (places?.repos ?? []).map((entry) => entry.folder) },
          { label: 'Worktrees', folders: places?.worktrees ?? [] },
          { label: 'This computer', folders: places?.computer ?? [] },
        ].filter((group) => group.folders.length > 0)
      : [];

  return (
    <Frame
      title="Choose a folder"
      dismiss={dismiss}
      escape={() => session.escape()}
      focus=".dialog-foot [data-dismiss]"
      buttons={
        <>
          <button type="button" class="dialog-button" data-action="list-browse-back" data-dismiss onClick={() => session.closeBrowser()}>
            Back
          </button>
          <button type="button" class="dialog-button primary" data-action="list-browse-use" disabled={browser.path === null || browser.busy} onClick={() => session.useBrowsed()}>
            Use this folder
          </button>
        </>
      }
    >
      {browser.path === null ? null : (
        <p class="folder-crumbs" data-tip={browser.path}>
          <button type="button" class="icon folder-places" data-action="list-browse-places" data-tip="Folder shortcuts" aria-label="Folder shortcuts" onClick={(event) => showWorking(event.currentTarget, () => session.browse(null))}>
            <span class="codicon codicon-home" aria-hidden="true"></span>
          </button>
          {pathParts(browser.path).map((part, index) => (
            <>
              {index === 0 ? null : <span class="folder-crumb-gap" aria-hidden="true">›</span>}
              <span class="folder-crumb">{part}</span>
            </>
          ))}
        </p>
      )}
      <ul class="folder-browser" role="listbox" aria-label="Folders" data-key="folder-browser">
        {browser.path === null
          ? groups.map((group) => (
              <>
                <li class="folder-group" role="presentation">
                  {group.label}
                </li>
                {group.folders.map((one) => row(one, one))}
              </>
            ))
          : [
              browser.parent === null ? null : row(browser.parent, '..', 'arrow-up'),
              ...browser.folders.map((one) => row(one.path, one.name)),
              browser.folders.length === 0 && !browser.busy ? (
                <li class="folder-empty" role="presentation">
                  No folders here. Use this folder, or go up a level.
                </li>
              ) : null,
            ]}
      </ul>
      {browser.more ? <p class="dialog-detail">First folders only; type a path for others.</p> : null}
      {local ? null : <p class="dialog-detail">A paired device lists only recent folders, repositories and worktrees.</p>}
      {browser.error === null ? null : (
        <p class="dialog-error" role="alert">
          {browser.error}
        </p>
      )}
    </Frame>
  );
}
