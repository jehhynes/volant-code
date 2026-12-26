import { realpathSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { realPathWithin, sameSpelling } from './pathRules.js';

/** The real path of `path`, with every link and junction on the way resolved; null when it does not exist. */
export function realPath(path: string): Promise<string | null> {
  return realpath(path).catch(() => null);
}

/** {@link realPath}, synchronously. */
export function realPathSync(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** Whether two paths name one file or folder, by device and file ID; false when either cannot be read. */
function sameFile(one: string, other: string): boolean {
  try {
    const [a, b] = [statSync(one, { bigint: true }), statSync(other, { bigint: true })];

    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

/**
 * Whether `real` is `root` or lies under it, both real paths, name by name (`realPathWithin`); where the names match only in a case the volume
 * may ignore, only when that folder of `real` is `root` itself.
 */
export function under(root: string, real: string): boolean {
  const within = realPathWithin(root, real);

  return within === 'exact' || (within !== null && sameFile(within.folded, root));
}

/** Whether two real paths name one file or folder (`under`). */
export function sameReal(one: string, other: string): boolean {
  return under(one, other) && under(other, one);
}

/** Whether `real` lies under `root` and is not `root` itself, both real paths. */
export function strictlyUnder(root: string, real: string): boolean {
  return relative(root, real) !== '' && under(root, real);
}

/**
 * Whether `real` is or lies in the Volant Code folder `top`, both real paths, where the server's keys and sign-ins are, but for its work items'
 * artifact folders, `artifacts/w<ID>`, matched as spelled. A link in one, or in place of one, that leads elsewhere gives a real path outside it.
 */
export function inVolantFolder(top: string, real: string): boolean {
  const [folder, workItem] = relative(top, real).split(sep);

  return under(top, real) && !(folder === 'artifacts' && /^w\d+$/.test(workItem ?? ''));
}

/** What {@link realInside} takes besides its paths. */
export interface InsideOptions {
  /** Whether a link or junction on the way that stays inside `root` is followed; false refuses any link or junction on the way. True by default. */
  links?: boolean;
}

/**
 * The real path of `rel`, a relative path with forward slashes, under `root`'s real path; null when either does not exist, `rel` names
 * `root` itself, or `..` or a link or junction takes it out of `root`.
 */
export async function realInside(root: string, rel: string, options: InsideOptions = {}): Promise<string | null> {
  const top = await realPath(root);
  const lexical = top === null ? null : join(top, ...rel.split('/'));
  const real = lexical === null ? null : await realPath(lexical);

  return top !== null && lexical !== null && real !== null && contained(top, lexical, real, options) ? real : null;
}

/** {@link realInside}, synchronously. */
export function realInsideSync(root: string, rel: string, options: InsideOptions = {}): string | null {
  const top = realPathSync(root);
  const lexical = top === null ? null : join(top, ...rel.split('/'));
  const real = lexical === null ? null : realPathSync(lexical);

  return top !== null && lexical !== null && real !== null && contained(top, lexical, real, options) ? real : null;
}

function contained(top: string, lexical: string, real: string, options: InsideOptions): boolean {
  // Without links, the real path is the path as written, but for the case Windows ignores.
  const direct = sameSpelling(real, lexical);

  return strictlyUnder(top, real) && (options.links !== false || direct);
}
