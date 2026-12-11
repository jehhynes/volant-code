import type { CodeWindow } from '../access/workspaces.js';
import { isArtifactName } from '../conversation/artifacts.js';

/** What a row opens from the page: Open in VS Code, run with `row-command`, and Open report, which the page opens in its artifact's tab. */
export interface PageOpen {
  label: string;
  icon: string;
  /** Open report's draft, the name of the work item's artifact. */
  artifact?: string;
  /** Open report's draft stored as a file path, whose file was gone when the server started, which the page opens in a file tab. */
  file?: string;
}

/** The words of the row's open that starts VS Code on its window. */
export const OPEN_IN_VSCODE = 'Open in VS Code';

/** The words of the row's open that shows an awaiting-approval row's draft. */
export const OPEN_REPORT = 'Open report';

/**
 * What the row opens from the page: Open in VS Code when it has a window with a workspace file, then Open report when it has a draft, `draft`,
 * with or without a window. The page shows History itself, and its Changes and Console tabs show the changes and the terminal.
 */
export function pageOpens(window: CodeWindow | null, draft: string | null): PageOpen[] {
  const report = draft === null || draft === '' ? [] : [{ label: OPEN_REPORT, icon: 'symbol-file', ...(isArtifactName(draft) ? { artifact: draft } : { file: draft }) }];

  return [...(window?.file == null ? [] : [{ label: OPEN_IN_VSCODE, icon: 'vscode' }]), ...report];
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
