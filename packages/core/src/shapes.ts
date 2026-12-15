import type { Log } from './log.js';

/**
 * The shape audit each reader of a harness's output keeps beside it: the shapes it reads, the shapes it ignores with why, and one log line per
 * process for a shape in neither, so a CLI upgrade that adds one shows up in the log once.
 */

/** Shapes a reader deliberately does not read, each with a one-line reason. */
export type Ignored = Readonly<Record<string, string>>;

/** Each harness's CLI version as detection last found it, by harness ID. */
const versions = new Map<string, string>();
/** The unknown shapes logged by this process, by harness ID and shape. */
const logged = new Set<string>();

/** Records the version of a harness's CLI that detection found, which an unknown shape's log line names. */
export function cliVersion(harness: string, version: string | null): void {
  if (version === null) versions.delete(harness);
  else versions.set(harness, version);
}

/** The version of a harness's CLI that detection last found; null before it found one. */
export function detectedVersion(harness: string): string | null {
  return versions.get(harness) ?? null;
}

/**
 * Logs a shape that is neither in `read` nor in `ignored`, once per process, with the CLI's version: `version` when the shape's own line
 * names it, else the detected one. Never the payload, which may hold conversation text.
 */
export function auditShape(log: Log, harness: string, shape: string, read: ReadonlySet<string>, ignored: Ignored, version?: string | null): void {
  const key = `${harness} ${shape}`;

  if (read.has(shape) || Object.hasOwn(ignored, shape) || logged.has(key)) {
    return;
  }

  logged.add(key);
  log(`${harness} ${version ?? versions.get(harness) ?? '(version unknown)'} sent ${shape}, which Volant Code neither reads nor ignores`, 'info');
}
