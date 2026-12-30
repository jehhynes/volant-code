import { readdirSync, statSync } from 'node:fs';

/**
 * Whether the harness deleted the transcript at `path`: no file is there, while `root`, the folder the harness keeps them all under, can be
 * read. A folder that cannot be read, as one on a drive that is not connected, says nothing of its files.
 */
export function transcriptGone(path: string, root: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false }) === undefined && Array.isArray(readdirSync(root));
  } catch {
    return false;
  }
}
