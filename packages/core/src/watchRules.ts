/**
 * Whether a folder watch misses what changes in its first moments: on macOS `fs.watch` starts an FSEvents stream on another thread after it
 * returns, and a stream reports only what changes after it starts. Elsewhere the watch is live once `fs.watch` returns.
 */
export function watchStartsLate(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin';
}

/** How long after a late-starting watch starts its folder is read once, by which time its stream runs. */
export const LATE_WATCH_MS = 500;
