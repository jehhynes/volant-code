import { win32 } from 'node:path';
import { pathFolders } from './opener.js';
import type { Opener } from './opener.js';

/**
 * Windows: `url.dll`'s handler, which takes the URL as one argument and runs no shell (`start` would read `&` in a query), and `Code.exe` beside
 * the `bin\code.cmd` found on PATH, else in the per-user install folder.
 */
export const windowsOpener: Opener = {
  browserCommand: (url) => ({ file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] }),
  codeExecutable(env, exists) {
    const onPath = pathFolders(env, ';').map((folder) => win32.join(folder, 'code.cmd')).find(exists);
    const candidates = [onPath === undefined ? null : win32.resolve(win32.dirname(onPath), '..', 'Code.exe'), env['LOCALAPPDATA'] === undefined ? null : win32.join(env['LOCALAPPDATA'], 'Programs', 'Microsoft VS Code', 'Code.exe')];
    const found = candidates.find((candidate): candidate is string => candidate !== null && exists(candidate));

    if (found === undefined) {
      throw new Error('Code.exe was not found beside code on PATH.');
    }

    return found;
  },
};
