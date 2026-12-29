import { existsSync } from 'node:fs';

/**
 * The path of the running Node.js that stays valid when Homebrew upgrades Node.js. `process.execPath` has its symlinks resolved, so it names
 * `<prefix>/Cellar/<formula>/<version>`, a folder that `brew upgrade` deletes; `<prefix>/opt/<formula>` always links to the installed version.
 * Any other Node.js keeps its path.
 */
export function stableNode(execPath: string, exists: (path: string) => boolean = existsSync): string {
  const [, prefix, formula] = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/.exec(execPath) ?? [];
  const stable = `${prefix}/opt/${formula}/bin/node`;

  return formula !== undefined && exists(stable) ? stable : execPath;
}
