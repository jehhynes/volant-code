/**
 * Whether a folder watch misses what changes in its first moments: on macOS `fs.watch` starts an FSEvents stream on another thread after it
 * returns, and a stream reports only what changes after it starts. Elsewhere the watch is live once `fs.watch` returns.
 */
export function watchStartsLate(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin';
}

/** How long after a late-starting watch starts its folder is read once, by which time its stream runs. */
export const LATE_WATCH_MS = 500;

/**
 * Whether a folder watch's event that names the folder itself means the folder was removed, as on Linux. macOS also names the folder for a
 * change of the folder's own entry, such as its time when a file in it is written, so there only a look at the folder tells.
 */
export function folderEventMeansRemoved(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'darwin';
}
