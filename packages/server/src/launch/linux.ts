import { posix } from 'node:path';
import { pathFolders } from './opener.js';
import type { Opener } from './opener.js';

/** Linux: `xdg-open`, and `code` on PATH. */
export const linuxOpener: Opener = {
  browserCommand: (url) => ({ file: 'xdg-open', args: [url] }),
  codeExecutable(env, exists) {
    const found = pathFolders(env, ':').map((folder) => posix.join(folder, 'code')).find(exists);

    if (found === undefined) {
      throw new Error('code was not found on PATH.');
    }

    return found;
  },
};
