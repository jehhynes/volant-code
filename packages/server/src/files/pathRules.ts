import { stat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { caseKey, foldsPathCase } from '@volant/domain/git/pathCase';
import { pathKey } from '@volant/domain/git/repo';

// The server's path rules: pure functions of a platform, which is this computer's unless a caller, such as a test, names another
// (docs/architecture.md § Platforms).

/**
 * How two worktree paths are compared: on Windows git names a worktree C:/..., which a stored path may spell with backslashes or another case
 * (`pathKey`); elsewhere paths differ by case and a backslash is a file name character, so only a trailing separator is ignored. macOS
 * counts case too, though its volumes usually ignore it: a case-sensitive volume holds both spellings, and these keys decide what a paired device may open.
 */
export function pathKeyOn(platform: NodeJS.Platform = process.platform): (path: string) => string {
  return platform === 'win32' ? pathKey : (one: string) => one.replace(/\/+$/, '');
}

/** A path as this computer's volumes compare names: lower case on Windows and macOS (`foldsPathCase`), as given elsewhere. */
export function volumeCaseKey(path: string, platform: NodeJS.Platform = process.platform): string {
  return caseKey(path, platform);
}

/** A real path's names, root first, as the platform separates them: at either slash on Windows, only at `/` elsewhere. */
function realNames(path: string, platform: NodeJS.Platform): string[] {
  const rules = platform === 'win32' ? win32 : posix;
  const names = rules.normalize(path).split(rules.sep);

  while (names.length > 1 && names.at(-1) === '') {
    names.pop();
  }

  return names;
}

/**
 * How `path` lies in `root`, both real paths as `realpath` gives them, compared name by name: `exact` when it is `root` or under it with every
 * name of `root` spelled the same; `{ folded }` when the names differ only in case on a platform whose volumes usually ignore it (Windows and
 * macOS), with `folded` the folder of `path` that matches `root`, which the caller must confirm is `root` by its identity, since a case-sensitive
 * folder or volume can hold both; null when it lies outside. A backslash is a file name character off Windows. No folded or display key decides it.
 */
export function realPathWithin(root: string, path: string, platform: NodeJS.Platform = process.platform): 'exact' | { folded: string } | null {
  const outer = realNames(root, platform);
  const inner = realNames(path, platform);

  if (inner.length < outer.length) {
    return null;
  }

  const head = inner.slice(0, outer.length);

  if (head.every((name, index) => name === outer[index])) {
    return 'exact';
  }

  if (!foldsPathCase(platform) || !head.every((name, index) => name.toLowerCase() === outer[index]!.toLowerCase())) {
    return null;
  }

  const rules = platform === 'win32' ? win32 : posix;

  return { folded: head.length === 1 ? `${head[0]}${rules.sep}` : head.join(rules.sep) };
}

/**
 * Whether a real path is spelled as the path it was reached by, so no link or junction was followed on the way: in any case on Windows, whose
 * names ignore it, and exactly elsewhere, since a case-sensitive macOS volume can hold a link whose name differs from its target's only in case.
 */
export function sameSpelling(real: string, lexical: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' ? real.toLowerCase() === lexical.toLowerCase() : real === lexical;
}

/** What separates a path's folders: either slash on Windows, only `/` elsewhere, where a backslash is a file name character. */
export function pathSeparators(platform: NodeJS.Platform = process.platform): RegExp {
  return platform === 'win32' ? /[\\/]+/ : /\/+/;
}

/**
 * The user whose files the attached-file folder holds, outside Windows, whose temporary folder is the user's own: elsewhere the temporary
 * folder is shared by every user.
 */
export function sharedTempOwner(platform: NodeJS.Platform = process.platform, uid: number | undefined = process.getuid?.()): number | undefined {
  return platform === 'win32' ? undefined : uid;
}

/** The places New session offers for this computer besides the home folder: the drives that answer, C: to Z:, on Windows; the file system's root elsewhere, and on macOS /Volumes, which holds each mounted volume. */
export async function computerPlaces(platform: NodeJS.Platform = process.platform): Promise<string[]> {
  if (platform === 'darwin') {
    return ['/', ...((await stat('/Volumes').then((info) => info.isDirectory(), () => false)) ? ['/Volumes'] : [])];
  }

  if (platform !== 'win32') {
    return ['/'];
  }

  const letters = [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => `${letter}:\\`);
  const found = await Promise.all(letters.map((drive) => stat(drive).then((info) => info.isDirectory(), () => false)));

  return letters.filter((_, index) => found[index]);
}
