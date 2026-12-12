// Lists once, as announced, the artifacts each work item's artifact folder listed before artifacts were announced, and renames what named them.
import { lstatSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { legacyArtifactsDir } from '@volant/core/folders/paths';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Store } from '../db/store.js';
import { realInsideSync, realPathSync } from '../files/realPath.js';
import { artifactName, FOLDER_NAME, inGit } from './artifacts.js';

export interface FolderArtifactsDeps {
  conversations: Pick<Store['conversations'], 'folderMoves' | 'folderMoved' | 'importArtifact'>;
  sessions: Pick<Store['sessions'], 'sessionsFor'>;
  work: Pick<Store['work'], 'draftedApprovals' | 'setApproval' | 'workItem' | 'ticket' | 'worktreesFor'>;
  pageState: Pick<Store['pageState'], 'pageTabs' | 'setPageTabs'>;
  /** Runs one work item's move in one write transaction (`Store.transaction`). */
  transaction<T>(fn: () => T): T;
  log(line: string, level?: LogLevel): void;
}

/** Whether a read failed because the folder is not there, which leaves nothing to list, rather than one that may pass at the next start. */
const absent = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

/**
 * The `<owner>/<file>` names of a folder's artifacts with their real paths, a name where its file is before a link to it, so the file keeps its
 * own name; none for a folder that is not there; null when a folder could not be read, so the move waits for the next start.
 */
function folderFiles(dir: string): Array<{ name: string; real: string; at: number }> | null {
  const top = realPathSync(dir);
  const found: Array<{ name: string; real: string; at: number; own: boolean }> = [];
  let owners: string[] = [];

  try {
    owners = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    return absent(error) ? [] : null;
  }

  if (top === null) {
    return null;
  }

  for (const owner of owners) {
    let files: string[] = [];

    try {
      files = readdirSync(join(dir, owner));
    } catch (error) {
      if (absent(error)) continue;
      return null;
    }

    for (const file of files) {
      const name = `${owner}/${file}`;

      if (!FOLDER_NAME.test(name)) {
        continue;
      }

      // A name that cannot be looked up, rather than one gone since its folder was read, leaves the scan incomplete.
      try {
        lstatSync(join(dir, owner, file));
      } catch (error) {
        if (absent(error)) continue;
        return null;
      }

      const real = realInsideSync(dir, name);
      let stat;

      try {
        stat = real === null || inGit(real) ? null : statSync(real);
      } catch (error) {
        if (absent(error)) continue;
        return null;
      }

      if (stat?.isFile() === true) {
        found.push({ name, real: real!, at: stat.mtimeMs, own: join(top, owner, file) === real });
      }
    }
  }

  return found.sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name));
}

/**
 * For each work item the store has not moved yet (`artifactFolderMoves`), in one transaction: each `<owner>/<file>` the artifact folder held that
 * the page listed before, the one in its latest session's folder, else in its checkout (its ticket's newest worktree, else its repository root), becomes an artifact
 * announced at the file's time, keeping that name as its former name (`legacyName`); then its approval's draft and its tabs, the chosen one and the closed ones, move from that name to the artifact's
 * `@<id>/<file>`, and a draft whose file is gone becomes the file's absolute path, which Open report opens in a file tab. Artifacts of earlier
 * sessions' folders, which the page did not list, stay unlisted. A folder that cannot be read is tried again at the next start. Whether it renamed
 * any approval's draft.
 */
export function announceFolderArtifacts({ conversations, sessions, work, pageState, transaction, log }: FolderArtifactsDeps): boolean {
  let drafts = false;

  for (const workItemId of conversations.folderMoves()) {
    const item = work.workItem(workItemId);
    const ticket = item === null ? null : work.ticket(item.ticketId);
    const checkout = ticket === null ? null : (work.worktreesFor(ticket.id)[0]?.path ?? (ticket.repoRoot || null));
    const cwd = sessions.sessionsFor(workItemId).at(-1)?.cwd || checkout;
    const dir = cwd === null ? null : legacyArtifactsDir(cwd, workItemId);
    const files = dir === null ? [] : folderFiles(dir);

    if (files === null) {
      log(`work item ${workItemId}: the artifact folder ${dir} could not be read; its artifacts are listed at a later start`, 'warn');
      continue;
    }

    transaction(() => {
      const names = new Map<string, string>();

      for (const file of files) {
        names.set(file.name, artifactName(conversations.importArtifact(workItemId, file.real, file.name, file.at)));
      }

      const renamed = (name: string): string => names.get(name) ?? name;

      for (const approval of work.draftedApprovals().filter((one) => one.workItemId === workItemId && FOLDER_NAME.test(one.draft!))) {
        const draft = names.get(approval.draft!) ?? join(dir ?? '', ...approval.draft!.split('/'));

        if (dir !== null || names.has(approval.draft!)) {
          work.setApproval({ ...approval, draft });
          drafts = true;
        }
      }

      const tabs = pageState.pageTabs(workItemId);

      if (tabs !== null && names.size > 0) {
        const tab = tabs.tab?.startsWith('artifact:') === true ? `artifact:${renamed(tabs.tab.slice('artifact:'.length))}` : tabs.tab;

        pageState.setPageTabs(workItemId, { tab, closed: tabs.closed.map((one) => ({ ...one, path: renamed(one.path) })) });
      }

      conversations.folderMoved(workItemId);
    });

    if (files.length > 0) {
      log(`work item ${workItemId}: ${files.length} artifact${files.length === 1 ? '' : 's'} of ${dir} listed as announced`, 'info');
    }
  }

  return drafts;
}
