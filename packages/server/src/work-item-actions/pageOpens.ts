import { join } from 'node:path';
import { artifactsDir } from '@volant/core/folders/paths';
import type { CodeWindow } from '../access/workspaces.js';
import { ARTIFACT_NAME, EXTERNAL_NAME, isArtifactName } from '../conversation/artifacts.js';

/** What a row opens from the page: Open in VS Code, run with `row-command`, and Open report, which the page opens in its artifact's tab. */
export interface PageOpen {
  label: string;
  icon: string;
  /** Open report's draft, the name of the work item's artifact. */
  artifact?: string;
  /**
   * Open report's draft stored as a file path, whose file was gone when the server started, or the file of the draft's artifact: the page opens
   * it in a file tab, which says the file is gone, when the work item no longer lists the artifact.
   */
  file?: string;
}

/** The words of the row's open that starts VS Code on its window. */
export const OPEN_IN_VSCODE = 'Open in VS Code';

/** The words of the row's open that shows an awaiting-approval row's draft. */
export const OPEN_REPORT = 'Open report';

/**
 * What the row opens from the page: Open in VS Code when it has a window with a workspace file, then Open report when it has a draft, `draft`,
 * with or without a window, and the file of a draft that names an artifact, `file` (`draftFile`). The page shows History itself, and its
 * Changes and Console tabs show the changes and the terminal.
 */
export function pageOpens(window: CodeWindow | null, draft: string | null, file: string | null = null): PageOpen[] {
  const opened = draft === null || draft === '' ? null : isArtifactName(draft) ? { artifact: draft, ...(file === null ? {} : { file }) } : { file: draft };
  const report = opened === null ? [] : [{ label: OPEN_REPORT, icon: 'symbol-file', ...opened }];

  return [...(window?.file == null ? [] : [{ label: OPEN_IN_VSCODE, icon: 'vscode' }]), ...report];
}

/**
 * The file of an approval's draft that names the work item's artifact: an external artifact's kept path, by its ID among `external`, or its
 * place in the artifact folder of `cwd`, the folder of the work item's latest session; null for a draft that names no artifact or is not found.
 */
export function draftFile(draft: string, workItemId: number, cwd: string | null, external: ReadonlyArray<{ id: number; path: string }>): string | null {
  const id = EXTERNAL_NAME.exec(draft)?.[1];

  if (id !== undefined) {
    return external.find((entry) => entry.id === Number(id))?.path ?? null;
  }

  return cwd !== null && ARTIFACT_NAME.test(draft) ? join(artifactsDir(cwd, workItemId), ...draft.split('/')) : null;
}

/** A link as the server opens it for the page: an http or https URL, normalised by the URL parser; null for any other URL. */
export function tabUrl(url: string): string | null {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  return parsed.href;
}

/** The URL `row-open` opens for a row: `url` normalised, only when it is the row's ticket URL or one of its links now and http or https; else null. */
export function rowOpenUrl(row: { url: string; links: ReadonlyArray<{ url: string }> }, url: string): string | null {
  return url !== '' && (row.url === url || row.links.some((link) => link.url === url)) ? tabUrl(url) : null;
}
