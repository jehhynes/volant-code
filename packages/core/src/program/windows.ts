import { constants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import type { ProgramFiles, ProgramResolver } from './resolver.js';

const SHIMS = ['.cmd', '.bat'];
const NATIVE = ['.exe', '.com'];

/** Any file. */
export const windowsFiles: ProgramFiles = {
  runnable: async (path) => {
    try {
      await access(path, constants.F_OK);
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  },
  read: (path) => readFile(path, 'utf8'),
};

function isShim(file: string): boolean {
  return SHIMS.some((extension) => file.toLowerCase().endsWith(extension));
}

/** Whether `file`, a normalized path, is within `dir`. */
function inside(dir: string, file: string): boolean {
  const relative = win32.relative(dir, file);

  return relative !== '' && !win32.isAbsolute(relative) && relative.split(/[\\/]/)[0] !== '..';
}

/**
 * The script an npm command shim (cmd-shim) runs with Node.js, relative to the shim's folder: its last line runs `"%_prog%"` with
 * `"%dp0%\<script>.js" %*`, where `_prog` is the folder's node.exe or `node`. Null for any other command script.
 */
export function shimScript(text: string): string | null {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const prog = lines.some((line) => /^SET "_prog=%dp0%\\node\.exe"$/i.test(line)) && lines.some((line) => /^SET "_prog=node"$/i.test(line));
  const run = /^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%" +"%dp0%\\([^"%&|<>^]+\.(?:c|m)?js)" %\*$/i.exec(lines.at(-1) ?? '');

  return prog && run !== null && !run[1]!.split(/[\\/]/).includes('..') ? run[1]! : null;
}

/**
 * Windows: a drive or UNC path, as `\tools\x.exe` and `C:x.exe` depend on the current drive or folder; a bare name stands for its `PATHEXT`
 * extensions among `.exe`, `.com`, `.cmd` and `.bat`, and a native file anywhere on PATH wins over a command script. An npm shim runs as
 * Node.js and the script it wraps; any other command script cannot run without a shell.
 */
export function windowsResolver(files: ProgramFiles = windowsFiles): ProgramResolver {
  return {
    platform: 'win32',
    path: win32,
    qualified: (file) => /^[A-Za-z]:[\\/]/.test(file) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(file),
    named: (full, env) => {
      if (/\.[A-Za-z0-9]+$/.test(win32.basename(full))) return [full];

      const extensions = (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').map((one) => one.toLowerCase());

      return [...extensions.filter((one) => NATIVE.includes(one)), ...extensions.filter((one) => SHIMS.includes(one))].map((extension) => full + extension);
    },
    order: (found) => [...found.filter((one) => !isShim(one)), ...found.filter(isShim)],
    runnable: (path) => files.runnable(path),
    launch: async (found, command, onPath) => {
      if (!isShim(found)) return { launch: { file: found, args: [], program: found } };

      const dir = win32.dirname(found);
      const relative = shimScript(await files.read(found).catch(() => ''));
      const script = relative === null ? null : win32.join(dir, relative);

      if (script === null || !inside(dir, script) || !(await files.runnable(script))) {
        return { error: `${command}'s command script cannot be run without a shell. Set the path of its .exe instead.` };
      }

      const beside = win32.join(dir, 'node.exe');
      const node = (await files.runnable(beside)) ? beside : await onPath('node');

      return node === null || isShim(node) ? { error: `${command}'s command script runs Node.js, which is not on Volant Code's PATH.` } : { launch: { file: node, args: [script], program: found } };
    },
  };
}
