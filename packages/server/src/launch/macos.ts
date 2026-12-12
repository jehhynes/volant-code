import { posix } from 'node:path';
import { pathFolders } from './opener.js';
import type { Opener } from './opener.js';

/** Where VS Code's app keeps its `code` command, which a server started at login finds when launchd's PATH lacks it. */
const APP_CODE = 'Visual Studio Code.app/Contents/Resources/app/bin/code';

/** macOS: `open`, and `code` on PATH, else the app's own `code` in /Applications or ~/Applications. */
export const macOpener: Opener = {
  browserCommand: (url) => ({ file: 'open', args: [url] }),
  codeExecutable(env, exists) {
    const apps = ['/Applications', ...(env['HOME'] ? [posix.join(env['HOME'], 'Applications')] : [])].map((folder) => posix.join(folder, APP_CODE));
    const found = [...pathFolders(env, ':').map((folder) => posix.join(folder, 'code')), ...apps].find(exists);

    if (found === undefined) {
      throw new Error('code was not found on PATH or in Visual Studio Code.app.');
    }

    return found;
  },
};
